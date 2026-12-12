import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { DoubanInterest, DoubanInterestPage } from '@shared/types'
import { dataDir } from './store'

/**
 * 豆瓣「看过 / 想看」：网页版 /people/{uid}/collect、/wish 有滑块验证码，抓不动；
 * 移动端 rexxar 接口带登录 Cookie 是能通的，返回干净的 JSON，一次能拿 100 条。
 * 结果落盘缓存半小时，别每次进页面都去敲豆瓣的门。
 */

const UA_PC =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

const TTL = 30 * 60_000
/** 服务端一次最多回 50 条，多的一页页接着要 */
const PAGE = 50
const MAX_PAGES = 6

interface CacheItem {
  at: number
  total: number
  items: DoubanInterest[]
}
type Cache = Partial<Record<'done' | 'wish', CacheItem>>

let cache: Cache | null = null

function file(): string {
  return join(dataDir(), 'douban-user.json')
}

function load(): Cache {
  if (cache) return cache
  try {
    if (existsSync(file())) cache = JSON.parse(readFileSync(file(), 'utf8')) as Cache
  } catch {
    cache = null
  }
  if (!cache) cache = {}
  return cache
}

function save(): void {
  try {
    writeFileSync(file(), JSON.stringify(load()), 'utf8')
  } catch {
    /* 写不进去就下次再说 */
  }
}

/** 设置里的 Cookie（用户点「登录豆瓣」自动存进来的那串） */
function cookie(): string {
  try {
    const raw = readFileSync(join(dataDir(), 'settings.json'), 'utf8')
    return String((JSON.parse(raw) as { doubanCookie?: string }).doubanCookie ?? '').trim()
  } catch {
    return ''
  }
}

/** dbcl2="133196290:Q08UoAHkP94" 里就是 uid */
function uidOf(c: string): string {
  const m = /dbcl2="?(\d+):/.exec(c) ?? /dbcl2=(\d+):/.exec(c)
  return m ? m[1] : ''
}

interface RawInterest {
  create_time?: string
  rating?: { value?: number } | null
  subject?: {
    id?: string | number
    title?: string
    year?: string
    pic?: { normal?: string; large?: string }
    rating?: { value?: number } | null
    url?: string
  }
}

function parse(json: unknown): { total: number; items: DoubanInterest[] } {
  const o = json as { total?: number; interests?: RawInterest[]; msg?: string }
  const arr = Array.isArray(o?.interests) ? o.interests : []
  const items: DoubanInterest[] = []
  for (const it of arr) {
    const s = it.subject
    if (!s?.title) continue
    items.push({
      id: String(s.id ?? ''),
      title: s.title,
      year: String(s.year ?? ''),
      pic: s.pic?.large || s.pic?.normal || '',
      rating: Number(s.rating?.value ?? 0) || 0,
      myRating: Number(it.rating?.value ?? 0) || 0,
      url: s.url || (s.id ? `https://movie.douban.com/subject/${s.id}/` : ''),
      createTime: it.create_time
    })
  }
  return { total: Number(o?.total ?? items.length) || items.length, items }
}

async function fetchPage(
  c: string,
  uid: string,
  status: 'done' | 'wish',
  start: number
): Promise<{ total: number; items: DoubanInterest[] }> {
  const url =
    `https://m.douban.com/rexxar/api/v2/user/${uid}/interests` +
    `?type=movie&status=${status}&count=${PAGE}&start=${start}&ck=&for_mobile=1`
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), 15000)
  try {
    const res = await fetch(url, {
      headers: {
        'user-agent': UA_PC,
        referer: `https://m.douban.com/people/${uid}/`,
        accept: 'application/json, text/plain, */*',
        'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8',
        cookie: c
      },
      signal: ctl.signal
    })
    if (res.status === 403 || res.status === 401) {
      return { total: 0, items: [] }
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    return parse(await res.json())
  } finally {
    clearTimeout(timer)
  }
}

/** 一页 50 条，看过 78 部就是两次请求；拿够 total 就停 */
async function fetchAll(
  c: string,
  uid: string,
  status: 'done' | 'wish'
): Promise<{ total: number; items: DoubanInterest[] }> {
  const first = await fetchPage(c, uid, status, 0)
  const items = [...first.items]
  let total = first.total
  let page = 1
  while (items.length < total && first.items.length >= PAGE && page < MAX_PAGES) {
    const next = await fetchPage(c, uid, status, page * PAGE)
    if (!next.items.length) break
    items.push(...next.items)
    total = next.total || total
    page++
  }
  return { total: Math.max(total, items.length), items }
}

export async function doubanInterests(
  status: 'done' | 'wish',
  force = false
): Promise<DoubanInterestPage> {
  const c = cookie()
  if (!c) return { ok: false, total: 0, items: [], error: '还没登录豆瓣' }
  const uid = uidOf(c)
  if (!uid) return { ok: false, total: 0, items: [], error: 'Cookie 里没有账号信息，重新登录一次' }

  const db = load()
  const hit = db[status]
  // 缓存条数跟 total 对得上才算完整（早期只存了第一页的话自动补拉）
  if (!force && hit && Date.now() - hit.at < TTL && hit.items.length >= hit.total) {
    return { ok: true, total: hit.total, items: hit.items }
  }
  try {
    const r = await fetchAll(c, uid, status)
    if (!r.items.length && !hit) {
      return { ok: false, total: 0, items: [], error: '豆瓣没返回内容，可能登录过期了' }
    }
    db[status] = { at: Date.now(), total: r.total, items: r.items }
    save()
    return { ok: true, total: r.total, items: r.items }
  } catch (e) {
    // 拉不动就退回旧缓存，总比空页面强
    if (hit) return { ok: true, total: hit.total, items: hit.items }
    return { ok: false, total: 0, items: [], error: e instanceof Error ? e.message : '请求失败' }
  }
}

export function resetDoubanUserCache(): void {
  cache = {}
  try {
    writeFileSync(file(), '{}', 'utf8')
  } catch {
    /* 忽略 */
  }
}
