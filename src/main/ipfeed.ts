import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Vod } from '@shared/types'
import { ipKeywords, ipTagOf } from '@shared/ipdb'
import { searchSite } from './cms'
import { activeSites } from './service'
import { dataDir } from './store'

/**
 * 漫威 / DC 分类的片池。
 *
 * 采集站没有「漫威」「DC」这种分类，只能拿系列名去各站搜索接口搜一遍，
 * 再用内置规则表核对片名，认准了才收。
 *
 * 扫描切成小份：每次前端来问，就顺手多扫几个关键词（最多 8 个），
 * 扫完一份立刻返回。这样主进程里不会挂一个跑几分钟的长任务，
 * 进度也不会回退，界面还能边扫边出片。
 */

type Owner = 'marvel' | 'dc'

interface Pool {
  at: number
  items: Vod[]
}

interface Store {
  [owner: string]: Pool
}

const TTL = 12 * 3600_000
/**
 * 扫几个站：关键词请求量按站数线性涨，但只扫三个站会漏不少冷门片
 * （同一个词，A 站只有前 10 条，B 站有另一批），五个站刚好覆盖到能用的站。
 */
const SCAN_SITES = 4
/** 一次调用扫几个关键词（4 站 × 6 词 = 24 个并发请求，站点扛得住，单轮也不会太久） */
const BATCH = 6

let db: Store | null = null
let saveTimer: NodeJS.Timeout | undefined

function file(): string {
  return join(dataDir(), 'ip-cache.json')
}

function load(): Store {
  if (db) return db
  try {
    if (existsSync(file())) db = JSON.parse(readFileSync(file(), 'utf8')) as Store
  } catch {
    db = null
  }
  if (!db) db = {}
  return db
}

function persist(): void {
  if (saveTimer) return
  saveTimer = setTimeout(() => {
    saveTimer = undefined
    try {
      mkdirSync(dataDir(), { recursive: true })
      writeFileSync(file(), JSON.stringify(load()))
    } catch {
      /* ignore */
    }
  }, 1200)
}

/** 同一部片在多个站都有：优先留有封面的；不同年份的同名续集不能互相吞 */
function dedupe(list: Vod[]): Vod[] {
  const merged = new Map<string, Vod>()
  for (const v of list) {
    const k = `${v.ip?.owner}|${v.ip?.series}|${v.ip?.no}|${v.year ?? ''}`
    const had = merged.get(k)
    if (!had || (!had.pic && v.pic)) merged.set(k, v)
  }
  return [...merged.values()]
}

/** 单次请求硬超时：慢站挂住也不能拖住整批。返回 null 表示这个站这次没响应 */
function withTimeout<T>(p: Promise<T>, ms: number, fallback: T | null): Promise<T | null> {
  return Promise.race([
    p.catch(() => fallback),
    new Promise<T | null>((r) => setTimeout(() => r(null), ms))
  ])
}

/** 这一轮没响应的站：后面几轮就别再浪费并发在它身上 */
const deadSites = new Set<string>()

function pickSites(): { id: string; name: string; api: string }[] {
  const all = activeSites()
  const alive = all.filter((s) => !deadSites.has(s.id))
  // 活着的不够就退回全量，别把自己饿死
  return (alive.length >= 2 ? alive : all).slice(0, SCAN_SITES)
}

interface ScanState {
  owner: Owner
  cursor: number
  keywords: string[]
  items: Vod[]
  seen: Set<string>
  busy: boolean
}

const scans = new Map<Owner, ScanState>()

function stateOf(owner: Owner): ScanState {
  const had = scans.get(owner)
  const keywords = ipKeywords(owner)
  if (had && had.cursor < had.keywords.length && had.keywords.length === keywords.length) return had
  const st: ScanState = {
    owner,
    cursor: 0,
    keywords,
    items: [],
    seen: new Set(),
    busy: false
  }
  scans.set(owner, st)
  return st
}

/** 扫一小批关键词（每个关键词并行问几个站），扫完把新认出来的片塞进 state */
async function bite(st: ScanState): Promise<void> {
  if (st.busy) return
  st.busy = true
  const slice = st.keywords.slice(st.cursor, st.cursor + BATCH)
  st.cursor += slice.length
  const sites = pickSites()
  try {
    await Promise.all(
      slice.flatMap((kw) =>
        sites.map(async (site) => {
          const got = await withTimeout(searchSite(site, kw, 5000), 7000, [] as Vod[])
          // 整站没响应（null）记一笔，下一轮不再占并发
          if (got === null) deadSites.add(site.id)
          for (const v of got ?? []) {
            if (v.ip) continue
            const tag = ipTagOf(v.name, v.year, v.typeName)
            if (!tag || tag.owner !== st.owner) continue
            const key = `${v.siteId}-${v.vodId}`
            if (st.seen.has(key)) continue
            st.seen.add(key)
            st.items.push({ ...v, ip: tag })
          }
        })
      )
    )
  } catch {
    /* 单站单关键词失败不影响整批 */
  } finally {
    st.busy = false
  }

  if (st.cursor >= st.keywords.length) {
    const all = load()
    all[st.owner] = { at: Date.now(), items: dedupe(st.items) }
    persist()
    scans.delete(st.owner)
  }
}

export interface IpFeedResult {
  items: Vod[]
  running: boolean
  done: number
  total: number
  /** 缓存时间戳，0 表示还没扫过 */
  at: number
}

/**
 * 前端轮询入口：有新鲜缓存就直接给，没有就顺手扫一小批再给。
 * 每调用一次推进一点，直到 done === total。
 */
export async function ipFeed(owner: Owner, force = false): Promise<IpFeedResult> {
  const pool = load()[owner]
  if (!force && pool && Date.now() - pool.at < TTL) {
    return { items: pool.items, running: false, done: 0, total: 0, at: pool.at }
  }

  if (force) {
    scans.delete(owner)
    const all = load()
    delete all[owner]
  }

  const st = stateOf(owner)
  await bite(st)

  const fresh = load()[owner]
  if (!scans.has(owner) && fresh) {
    return { items: fresh.items, running: false, done: st.keywords.length, total: st.keywords.length, at: fresh.at }
  }
  return {
    items: dedupe(st.items),
    running: true,
    done: Math.min(st.cursor, st.keywords.length),
    total: st.keywords.length,
    at: 0
  }
}
