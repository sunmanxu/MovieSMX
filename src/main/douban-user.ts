import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { DoubanInterest, DoubanInterestPage } from '@shared/types'
import { dataDir } from './store'

/**
 * 豆瓣「看过 / 想看」：网页版 /people/{uid}/collect、/wish 有滑块验证码，抓不动；
 * 移动端 rexxar 接口带登录 Cookie 是能通的，返回干净的 JSON。
 *
 * 注意：这个接口的 status 参数是摆设——传 wish 也照样把整份片单返回给你，
 * 所以只能拉全量，再按每条自己的 status 字段分栏（done=看过，mark=想看）。
 * 不分栏的话「看过」和「想看」两页会长得一模一样。
 */

const UA_PC =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

const TTL = 30 * 60_000
/** 服务端一次最多回 50 条，多的一页页接着要 */
const PAGE = 50
/** 上限 2000 部，够用又不至于把人家的接口敲穿 */
const MAX_PAGES = 40

interface Cached {
  /** 豆瓣那条标记的状态：done / mark / doing */
  st: string
  it: DoubanInterest
}

interface Cache {
  at: number
  uid: string
  total: number
  all: Cached[]
}

let cache: Cache | null = null

function file(): string {
  return join(dataDir(), 'douban-user.json')
}

function load(): Cache {
  if (cache) return cache
  try {
    if (existsSync(file())) {
      const o = JSON.parse(readFileSync(file(), 'utf8')) as Partial<Cache>
      // 老版本存的是按栏分开的两个桶，格式不对就丢掉重拉
      if (Array.isArray(o.all)) cache = o as Cache
    }
  } catch {
    cache = null
  }
  if (!cache) cache = { at: 0, uid: '', total: 0, all: [] }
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
  status?: string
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

function parse(json: unknown): { total: number; rows: Cached[] } {
  const o = json as { total?: number; interests?: RawInterest[] }
  const arr = Array.isArray(o?.interests) ? o.interests : []
  const rows: Cached[] = []
  for (const it of arr) {
    const s = it.subject
    if (!s?.title) continue
    rows.push({
      st: String(it.status ?? 'done'),
      it: {
        id: String(s.id ?? ''),
        title: s.title,
        year: String(s.year ?? ''),
        pic: s.pic?.large || s.pic?.normal || '',
        rating: Number(s.rating?.value ?? 0) || 0,
        myRating: Number(it.rating?.value ?? 0) || 0,
        url: s.url || (s.id ? `https://movie.douban.com/subject/${s.id}/` : ''),
        createTime: it.create_time
      }
    })
  }
  return { total: Number(o?.total ?? rows.length) || rows.length, rows }
}

async function fetchPage(c: string, uid: string, start: number): Promise<{ total: number; rows: Cached[] }> {
  const url =
    `https://m.douban.com/rexxar/api/v2/user/${uid}/interests` +
    `?type=movie&count=${PAGE}&start=${start}&ck=&for_mobile=1`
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
      return { total: 0, rows: [] }
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    return parse(await res.json())
  } finally {
    clearTimeout(timer)
  }
}

/** 整个片单一次拉齐（含看过和想看），拿够 total 就停 */
async function fetchAll(c: string, uid: string): Promise<{ total: number; rows: Cached[] }> {
  const first = await fetchPage(c, uid, 0)
  const rows = [...first.rows]
  let total = first.total
  let page = 1
  while (rows.length < total && first.rows.length >= PAGE && page < MAX_PAGES) {
    const next = await fetchPage(c, uid, page * PAGE)
    if (!next.rows.length) break
    rows.push(...next.rows)
    total = next.total || total
    page++
  }
  return { total: Math.max(total, rows.length), rows }
}

export async function doubanInterests(
  status: 'done' | 'wish',
  force = false
): Promise<DoubanInterestPage> {
  const c = cookie()
  if (!c) return { ok: false, total: 0, items: [], error: '还没登录豆瓣' }
  const uid = uidOf(c)
  if (!uid) return { ok: false, total: 0, items: [], error: 'Cookie 里没有账号信息，重新登录一次' }

  const bucket = (rows: Cached[], st: 'done' | 'wish'): DoubanInterest[] => {
    const pick = (x: Cached): boolean => (st === 'done' ? x.st === 'done' : x.st === 'mark' || x.st === 'wish')
    return rows.filter(pick).map((x) => x.it)
  }

  const db = load()
  const fresh = db.uid === uid && Date.now() - db.at < TTL && db.all.length >= db.total
  if (!force && fresh) {
    const items = bucket(db.all, status)
    return { ok: true, total: items.length, items }
  }
  try {
    const r = await fetchAll(c, uid)
    if (!r.rows.length && !db.all.length) {
      return { ok: false, total: 0, items: [], error: '豆瓣没返回内容，可能登录过期了' }
    }
    cache = { at: Date.now(), uid, total: r.total, all: r.rows }
    save()
    const items = bucket(r.rows, status)
    return { ok: true, total: items.length, items }
  } catch (e) {
    // 拉不动就退回旧缓存，总比空页面强
    if (db.all.length && db.uid === uid) {
      const items = bucket(db.all, status)
      return { ok: true, total: items.length, items }
    }
    return { ok: false, total: 0, items: [], error: e instanceof Error ? e.message : '请求失败' }
  }
}

export function resetDoubanUserCache(): void {
  cache = { at: 0, uid: '', total: 0, all: [] }
  try {
    writeFileSync(file(), JSON.stringify(cache), 'utf8')
  } catch {
    /* 忽略 */
  }
}
