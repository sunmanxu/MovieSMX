import { net } from 'electron'
import type { DanmakuProbe, Site, SiteProbe, SourceHealthReport } from '@shared/types'
import { listSubs, getSettings } from './service'
import { getStats, probeHit } from './sourceStats'
import { doubanCoolInfo } from './meta'
import { danmakuState } from './danmaku'
import { getAiConfig } from './ai'
import { coverCacheStats } from './covers'
import { getRuntimeProbe, spiderRequest } from './spider'
import { probeHtmlSite } from './htmlRules'

async function timed(url: string, timeoutMs = 6000): Promise<{ ok: boolean; ms: number; error?: string }> {
  const t0 = Date.now()
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), timeoutMs)
  try {
    const res = await net.fetch(url, {
      method: 'GET',
      signal: ctl.signal,
      headers: { Accept: 'application/json,text/plain,*/*' }
    })
    const ms = Date.now() - t0
    if (!res.ok) return { ok: false, ms, error: `HTTP ${res.status}` }
    // 有些采集站返回 200 但正文是一段错误页，轻量校验一下
    const text = await res.text().catch(() => '')
    if (text && !/["{]/.test(text.slice(0, 200)) && !/<\?xml|rss|feed/i.test(text.slice(0, 200))) {
      return { ok: false, ms, error: '返回内容不像接口数据' }
    }
    return { ok: true, ms }
  } catch (e) {
    const ms = Date.now() - t0
    const err = e as Error
    return { ok: false, ms, error: err?.name === 'AbortError' ? '连接超时' : err?.message || '连接失败' }
  } finally {
    clearTimeout(timer)
  }
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length)
  let index = 0
  const worker = async (): Promise<void> => {
    for (;;) {
      const i = index++
      if (i >= items.length) return
      out[i] = await fn(items[i])
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => worker()))
  return out
}

async function probeOne(site: Site): Promise<SiteProbe> {
  const id = site.id
  const name = site.name || site.api
  const kind = site.kind || 'cms'
  if (site.kind === 'bili') {
    const t0 = Date.now()
    return { id, name, kind, ok: true, ms: Date.now() - t0 }
  }
  if (site.kind === 'jar') {
    const t0 = Date.now()
    try {
      await spiderRequest(site, 'home', {})
      return { id, name, kind, ok: true, ms: Date.now() - t0 }
    } catch (e) {
      return { id, name, kind, ok: false, ms: Date.now() - t0, error: (e as Error).message || 'Spider 初始化失败' }
    }
  }
  if (site.kind === 'html') {
    const r = await probeHtmlSite(site, 8000)
    return { id, name, kind, ok: r.ok, ms: r.ms, error: r.error }
  }
  const sep = site.api.includes('?') ? '&' : '?'
  const r = await timed(`${site.api}${sep}ac=videolist&pg=1`)
  return { id, name, kind, ok: r.ok, ms: r.ms, error: r.error }
}

/**
 * 数据源健康检查。
 * 采集站、Java Spider、网页规则站和弹幕节点并发探活；单点超时不会把设置页卡住。
 * 探活结果同时写进 source-stats，换片源时没播过的源也能按连通性/速度先排。
 */
export async function checkSourceHealth(): Promise<SourceHealthReport> {
  const subs = listSubs()
  const sitesRaw = subs
    .filter((s) => s.enabled)
    .flatMap((s) => s.sites.filter((x) => x.enabled && !x.disabledReason))
  const seen = new Set<string>()
  const sites = sitesRaw.filter((x) => {
    if (!x.api || seen.has(x.id)) return false
    seen.add(x.id)
    return true
  })

  const targets = sites.filter(
    (site) => !site.kind || site.kind === 'cms' || site.kind === 'bili' || site.kind === 'jar' || site.kind === 'html'
  )
  const siteProbes: SiteProbe[] = await mapLimit(targets, 8, async (site) => {
    const probe = await probeOne(site)
    probeHit(site.id, probe.ok, probe.ms)
    return probe
  })

  const ds = danmakuState()
  const danmaku: DanmakuProbe[] = await Promise.all(
    ds.bases.map(async (base) => {
      const r = await timed(`${base}/api/v2/search/anime?keyword=test`, 4500)
      return { base, ok: r.ok, ms: r.ms, error: r.error }
    })
  )

  const st = getSettings()
  const ai = getAiConfig()
  return {
    at: Date.now(),
    sites: siteProbes,
    danmaku,
    douban: doubanCoolInfo(),
    tmdb: Boolean((st.tmdbApiKey ?? '').trim()),
    ai: Boolean(ai.hasKey),
    stats: getStats(),
    covers: coverCacheStats(),
    runtime: getRuntimeProbe()
  }
}