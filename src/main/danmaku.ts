/**
 * 弹幕：对接本机的弹幕聚合服务（默认 127.0.0.1:9321，兼容 DanDanPlay 那套 v2 接口）。
 * 主进程里抓，渲染进程只负责画，省得踩跨域。
 */

import type { DanmakuItem, DanmakuResult } from '@shared/types'

export type { DanmakuItem, DanmakuResult }

const BASE = process.env['SMX_DANMAKU_BASE'] ?? 'http://127.0.0.1:9321'
const TIMEOUT = 20000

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
}

interface EpisodeHit {
  episodeId: number
  episodeTitle: string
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

const cache = new Map<string, { at: number; result: DanmakuResult }>()

export async function fetchDanmaku(name: string, epLabel: string, epIndex: number): Promise<DanmakuResult> {
  const title = name.trim()
  if (!title) return { ok: false, count: 0, comments: [], error: '没有片名，找不到弹幕' }
  const epNo = Number(/(\d+)/.exec(epLabel)?.[1] ?? epIndex + 1) || epIndex + 1
  const key = `${normalTitle(title)}|${epNo}`
  const hit = cache.get(key)
  if (hit && Date.now() - hit.at < 20 * 60_000) return hit.result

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
    const episode = (eps.animes ?? []).flatMap((a) => a.episodes ?? [])[0]
    if (!episode) return { ok: false, count: 0, comments: [], error: `没找到第 ${epNo} 集的弹幕` }

    const data = await getJson<{ comments?: CommentRaw[]; count?: number }>(
      `/api/v2/comment/${episode.episodeId}?withRelated=true&chConvert=1`
    )
    const comments = (data.comments ?? [])
      .map(toItem)
      .filter((c): c is DanmakuItem => Boolean(c))
      .sort((a, b) => a.time - b.time)

    const result: DanmakuResult = {
      ok: true,
      count: comments.length,
      comments,
      episodeTitle: episode.episodeTitle,
      animeTitle: best.animeTitle
    }
    cache.set(key, { at: Date.now(), result })
    return result
  } catch (err) {
    return { ok: false, count: 0, comments: [], error: `弹幕服务没响应：${(err as Error).message}` }
  }
}
