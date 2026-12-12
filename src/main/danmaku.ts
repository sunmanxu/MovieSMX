/**
 * 弹幕：对接本机的弹幕聚合服务（默认 127.0.0.1:9321，兼容 DanDanPlay 那套 v2 接口）。
 * 主进程里抓，渲染进程只负责画，省得踩跨域。
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { DanmakuHit, DanmakuItem, DanmakuResult } from '@shared/types'
import { dataDir } from './store'

export type { DanmakuItem, DanmakuResult }

const BASE = process.env['SMX_DANMAKU_BASE'] ?? 'http://127.0.0.1:9321'
const TIMEOUT = 35000

async function getJson<T>(path: string): Promise<T> {
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), TIMEOUT)
  try {
    const res = await fetch(`${BASE}${path}`, {
      signal: ctl.signal,
      headers: { Accept: 'application/json' }
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    return (await res.json()) as T
  } finally {
    clearTimeout(timer)
  }
}

/** 「迷宫饭(2023)【日番】from bilibili」→「迷宫饭」 */
function normalTitle(raw: string): string {
  return raw
    .replace(/from\s+\S+$/i, '')
    .replace(/[（(][^)）]*[)）]/g, '')
    .replace(/【[^】]*】/g, '')
    .replace(/[\s·:：\-—_,，.。!！?？'"“”‘’]/g, '')
    .toLowerCase()
    .trim()
}

interface AnimeHit {
  animeId: number
  animeTitle: string
  typeDescription?: string
  episodeCount?: number
  source?: string
}

interface EpisodeHit {
  episodeId: number
  episodeTitle?: string
  episodeNumber?: string
}

interface CommentRaw {
  p?: string
  m?: string
  t?: number
}

function toHex(color: string | undefined): string {
  const n = Number(color ?? 16777215)
  if (!Number.isFinite(n) || n === 16777215) return ''
  return `#${n.toString(16).padStart(6, '0')}`
}

/** 把 p 字段（time,mode,color,[source]）拆开 */
function toItem(raw: CommentRaw): DanmakuItem | null {
  const text = (raw.m ?? '').trim()
  if (!text) return null
  const parts = (raw.p ?? '').split(',')
  const time = Number(raw.t ?? parts[0] ?? 0)
  if (!Number.isFinite(time) || time < 0) return null
  const mode = Number(parts[1] ?? 1) || 1
  return { time, text, color: toHex(parts[2]), mode }
}

/** 一部片第几集：优先从「第3集 / HD中字 / 正片」这种标签里抠数字，抠不到就按索引 */
function episodeNo(epLabel: string, epIndex: number): number {
  return Number(/(\d+)/.exec(epLabel)?.[1] ?? epIndex + 1) || epIndex + 1
}

/** 拉某一集的弹幕并按时间排好 */
async function loadComments(episodeId: number): Promise<DanmakuItem[]> {
  const data = await getJson<{ comments?: CommentRaw[] }>(
    `/api/v2/comment/${episodeId}?withRelated=true&chConvert=1`
  )
  return (data.comments ?? [])
    .map(toItem)
    .filter((c): c is DanmakuItem => Boolean(c))
    .sort((a, b) => a.time - b.time)
}

/* ------------------------------------------------------------ 手动指定 */

const cache = new Map<string, { at: number; result: DanmakuResult }>()

/**
 * 用户自己挑过的条目：片名 → 弹幕库的 animeId。
 * 片名有错别字、或者国配/港译对不上时，自动匹配基本没救，
 * 让他自己搜一次、选一次，之后这部片就一直用这个条目，不用每次再点。
 */
interface Pick {
  animeId: number
  animeTitle: string
  at: number
}

const pickCache = new Map<string, Pick>()
let pickLoaded = false

function pickFile(): string {
  return join(dataDir(), 'danmaku-pick.json')
}

function loadPicks(): void {
  if (pickLoaded) return
  pickLoaded = true
  try {
    const raw = readFileSync(pickFile(), 'utf8')
    const obj = JSON.parse(raw) as Record<string, Pick>
    for (const [k, v] of Object.entries(obj ?? {})) {
      if (v && typeof v.animeId === 'number') pickCache.set(k, v)
    }
  } catch {
    /* 还没挑过就没有这个文件 */
  }
}

function savePick(key: string, animeId: number, animeTitle: string): void {
  pickCache.set(key, { animeId, animeTitle, at: Date.now() })
  try {
    mkdirSync(dataDir(), { recursive: true })
    const obj: Record<string, Pick> = {}
    for (const [k, v] of pickCache) obj[k] = v
    writeFileSync(pickFile(), JSON.stringify(obj, null, 1), 'utf8')
  } catch {
    /* 写不进去也不影响这次播放 */
  }
}

/** 撤销手动指定：这部片回到自动匹配 */
export function forgetPick(name: string): boolean {
  loadPicks()
  const key = normalTitle(name)
  const had = pickCache.delete(key)
  if (!had) return false
  try {
    const obj: Record<string, Pick> = {}
    for (const [k, v] of pickCache) obj[k] = v
    writeFileSync(pickFile(), JSON.stringify(obj, null, 1), 'utf8')
  } catch {
    /* 删不掉文件也不要紧，内存里已经放掉了 */
  }
  // 顺手把这部片的缓存结果清掉，下次重新按片名自动匹配
  for (const k of [...cache.keys()]) {
    if (k.startsWith(`${key}|`)) cache.delete(k)
  }
  return true
}

/** 手动搜索：把候选列表原样交给界面挑 */
export async function searchDanmaku(keyword: string): Promise<DanmakuHit[]> {
  const kw = keyword.trim()
  if (!kw) return []
  const r = await getJson<{ animes?: AnimeHit[] }>(
    `/api/v2/search/anime?keyword=${encodeURIComponent(kw)}`
  )
  return (r.animes ?? []).map((a) => ({
    animeId: a.animeId,
    animeTitle: a.animeTitle,
    typeDescription: a.typeDescription,
    episodeCount: a.episodeCount,
    source: a.source
  }))
}

/** 从指定条目取某一集的弹幕（手动挑完、以及之后自动复用都走这里） */
export async function fetchDanmakuFrom(
  animeId: number,
  epLabel: string,
  epIndex: number,
  remember?: { name: string; animeTitle: string }
): Promise<DanmakuResult> {
  const epNo = episodeNo(epLabel, epIndex)
  try {
    const detail = await getJson<{ bangumi?: { animeTitle?: string; episodes?: EpisodeHit[] } }>(
      `/api/v2/bangumi/${animeId}`
    )
    const eps = detail.bangumi?.episodes ?? []
    if (!eps.length) return { ok: false, count: 0, comments: [], error: '这个条目下面没有剧集' }

    // 先按集号对上，对不上就按顺序取，最后兜第一集
    const ep =
      eps.find((e) => Number(e.episodeNumber) === epNo) ??
      eps[Math.min(epIndex, eps.length - 1)] ??
      (eps[0] as EpisodeHit)

    const list = await loadComments(ep.episodeId)
    if (!list.length) {
      return { ok: false, count: 0, comments: [], error: `这个条目的第 ${epNo} 集还没有弹幕` }
    }

    if (remember?.name) {
      savePick(normalTitle(remember.name), animeId, remember.animeTitle)
    }
    const result: DanmakuResult = {
      ok: true,
      count: list.length,
      comments: list,
      episodeTitle: ep.episodeTitle,
      animeTitle: detail.bangumi?.animeTitle ?? remember?.animeTitle,
      ...(remember?.name ? { picked: remember.animeTitle } : {})
    }
    // 同一部片的自动匹配也直接命中，省掉一次搜索
    cache.set(`${normalTitle(remember?.name ?? '')}|${epNo}`, { at: Date.now(), result })
    return result
  } catch (err) {
    return { ok: false, count: 0, comments: [], error: `弹幕服务没响应：${(err as Error).message}` }
  }
}

export async function fetchDanmaku(
  name: string,
  epLabel: string,
  epIndex: number
): Promise<DanmakuResult> {
  const title = name.trim()
  if (!title) return { ok: false, count: 0, comments: [], error: '没有片名，找不到弹幕' }
  const epNo = episodeNo(epLabel, epIndex)
  const key = `${normalTitle(title)}|${epNo}`
  const hit = cache.get(key)
  if (hit && Date.now() - hit.at < 20 * 60_000) return hit.result

  // 用户手动指定过的，直接用他挑的那个条目
  loadPicks()
  const picked = pickCache.get(normalTitle(title))
  if (picked) {
    const fromPick = await fetchDanmakuFrom(picked.animeId, epLabel, epIndex)
    // 告诉界面这条是手动指定的，好让弹窗里能撤销
    if (fromPick.ok) return { ...fromPick, picked: picked.animeTitle }
    /* 挑过的条目这集没弹幕，退回自动匹配再试一次 */
  }

  try {
    const search = await getJson<{ animes?: AnimeHit[] }>(
      `/api/v2/search/anime?keyword=${encodeURIComponent(title)}`
    )
    const target = normalTitle(title)
    const list = search.animes ?? []
    const best =
      list.find((a) => normalTitle(a.animeTitle) === target) ??
      list.find((a) => normalTitle(a.animeTitle).includes(target) || target.includes(normalTitle(a.animeTitle))) ??
      list[0]
    if (!best) return { ok: false, count: 0, comments: [], error: '弹幕库里没有这部' }

    const eps = await getJson<{ animes?: (AnimeHit & { episodes?: EpisodeHit[] })[] }>(
      `/api/v2/search/episodes?anime=${encodeURIComponent(normalTitle(best.animeTitle))}&episode=${epNo}`
    )
    const candidates = (eps.animes ?? []).flatMap((a) => a.episodes ?? [])
    if (!candidates.length) return { ok: false, count: 0, comments: [], error: `没找到第 ${epNo} 集的弹幕` }

    /*
     * 弹幕库里同名条目经常有好几个（真人版/电影版/续集/不同字幕组），
     * 搜索接口给的第一个不一定是这部的这一集 —— 罗小黑战记就被匹到
     * 《罗小黑战记2》。所以几个候选一起问，谁先拿到弹幕就用谁，不再傻等。
     */
    const winner = await new Promise<{ ep: EpisodeHit; list: DanmakuItem[] } | null>((resolve) => {
      const pool = candidates.slice(0, 3)
      let left = pool.length
      let best: { ep: EpisodeHit; list: DanmakuItem[] } | null = null
      let settled = false
      const finish = (): void => {
        if (settled) return
        settled = true
        resolve(best)
      }
      for (const ep of pool) {
        void (async () => {
          try {
            const list = await loadComments(ep.episodeId)
            if (list.length) {
              // 有内容立刻交卷，晚到的候选直接忽略
              if (!settled) {
                settled = true
                resolve({ ep, list })
              }
              return
            }
          } catch {
            /* 这一集问不到就等别的候选 */
          }
          if (!best) best = { ep, list: [] }
          if (--left <= 0) finish()
        })()
      }
    })
    if (!winner || !winner.list.length) {
      return { ok: false, count: 0, comments: [], error: `弹幕库里第 ${epNo} 集还没有人发弹幕` }
    }

    const result: DanmakuResult = {
      ok: true,
      count: winner.list.length,
      comments: winner.list,
      episodeTitle: winner.ep.episodeTitle,
      animeTitle: best.animeTitle
    }
    cache.set(key, { at: Date.now(), result })
    return result
  } catch (err) {
    return { ok: false, count: 0, comments: [], error: `弹幕服务没响应：${(err as Error).message}` }
  }
}
