import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { app } from 'electron'
import type {
  AppInfo,
  AppSettings,
  FavoriteItem,
  HistoryGroup,
  HistoryItem,
  HomeSection,
  LiveGroup,
  PlayPayload,
  Site,
  Subscription,
  Vod,
  VodBundle,
  VodDetail
} from '@shared/types'
import { detailSite, listSite, searchSite, fetchText } from './cms'
import { loadLive } from './live'
import { PRESET_LIVE, PRESET_SITES } from './preset'
import { JsonFile, dataDir } from './store'

/* ------------------------------------------------------------------ 存储 */

export interface Library {
  history: HistoryItem[]
  favorites: FavoriteItem[]
  migratedAt?: number
}

const DEFAULT_SETTINGS: AppSettings = {
  accent: '#3b82f6',
  homeLimit: 18,
  autoNext: true,
  danmaku: true,
  danmakuOpacity: 0.85,
  danmakuArea: 'half'
}

const settingsStore = new JsonFile<AppSettings>('settings.json', DEFAULT_SETTINGS)
const subStore = new JsonFile<Subscription[]>('subs.json', [])
const libStore = new JsonFile<Library>('library.json', { history: [], favorites: [] })

export function getSettings(): AppSettings {
  return settingsStore.get()
}

export function setSettings(patch: Partial<AppSettings>): AppSettings {
  const next = { ...settingsStore.get(), ...patch }
  settingsStore.set(next)
  return next
}

export function info(): AppInfo {
  return { version: app.getVersion(), userData: dataDir(), platform: process.platform }
}

/* -------------------------------------------------------------- 订阅管理 */

interface TvBoxSite {
  key?: string
  name?: string
  api?: string
  type?: number
  enabled?: boolean
}

interface TvBoxConfig {
  sites?: TvBoxSite[]
  lives?: { name?: string; url?: string }[]
}

function newId(prefix: string): string {
  return `${prefix}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
}

function toSites(raw: TvBoxSite[] | undefined, stamp: number): Site[] {
  return (raw ?? [])
    .filter((s) => typeof s.api === 'string' && /^https?:\/\//i.test(s.api.trim()))
    .map((s) => ({
      id: s.key?.trim() || newId('s'),
      name: (s.name ?? '未命名站点').trim(),
      api: (s.api ?? '').trim(),
      enabled: s.enabled !== false,
      syncedAt: stamp
    }))
}

export function listSubs(): Subscription[] {
  return subStore.get()
}

export async function addSub(url: string, name?: string): Promise<Subscription> {
  const clean = url.trim()
  if (!clean) throw new Error('订阅地址不能为空')
  const isFile = !/^https?:\/\//i.test(clean)
  const text = isFile ? readFileSync(clean, 'utf8') : await fetchText(clean)
  const json = JSON.parse(text) as TvBoxConfig
  if (!Array.isArray(json.sites) || json.sites.length === 0) {
    throw new Error('这个配置里没有可用的站点（需要 sites 数组）')
  }
  const stamp = Date.now()
  const sub: Subscription = {
    id: newId('sub'),
    name: name?.trim() || clean.split(/[\\/]/).pop()?.replace(/\.json$/i, '') || '订阅',
    url: clean,
    enabled: true,
    sites: toSites(json.sites, stamp),
    live: (json.lives ?? [])
      .filter((l) => typeof l.url === 'string')
      .map((l) => ({ name: l.name ?? '直播源', url: l.url as string })),
    syncedAt: stamp
  }
  subStore.update((list) => [...list, sub])
  return sub
}

export function removeSub(id: string): Subscription[] {
  return subStore.update((list) => list.filter((s) => s.id !== id))
}

export function toggleSub(id: string, enabled: boolean): Subscription[] {
  return subStore.update((list) => list.map((s) => (s.id === id ? { ...s, enabled } : s)))
}

export async function syncSub(id: string): Promise<Subscription> {
  const sub = subStore.get().find((s) => s.id === id)
  if (!sub) throw new Error('订阅不存在')
  try {
    const text = /^https?:\/\//i.test(sub.url) ? await fetchText(sub.url) : readFileSync(sub.url, 'utf8')
    const json = JSON.parse(text) as TvBoxConfig
    const stamp = Date.now()
    // 站点 id 按 api 复用，历史记录才不会对不上
    const old = new Map(sub.sites.map((s) => [s.api, s]))
    const sites = toSites(json.sites, stamp).map((s) => ({ ...s, id: old.get(s.api)?.id ?? s.id }))
    const next: Subscription = {
      ...sub,
      sites,
      live: (json.lives ?? [])
        .filter((l) => typeof l.url === 'string')
        .map((l) => ({ name: l.name ?? '直播源', url: l.url as string })),
      syncedAt: stamp,
      error: undefined
    }
    subStore.update((list) => list.map((s) => (s.id === id ? next : s)))
    return next
  } catch (err) {
    const msg = (err as Error).message
    subStore.update((list) => list.map((s) => (s.id === id ? { ...s, error: msg } : s)))
    throw err
  }
}

export async function syncAll(): Promise<Subscription[]> {
  const subs = subStore.get()
  await Promise.allSettled(subs.map((s) => syncSub(s.id)))
  return subStore.get()
}

/** 所有启用的站点 */
export function activeSites(): Site[] {
  return subStore
    .get()
    .filter((s) => s.enabled)
    .flatMap((s) => s.sites)
    .filter((s) => s.enabled)
}

/* ------------------------------------------------------------------ 缓存 */

const cache = new Map<string, { at: number; data: unknown }>()

function cached<T>(key: string, ttl: number, load: () => Promise<T>): Promise<T> {
  const hit = cache.get(key)
  if (hit && Date.now() - hit.at < ttl) return Promise.resolve(hit.data as T)
  return load().then((data) => {
    cache.set(key, { at: Date.now(), data })
    return data
  })
}

/* ------------------------------------------------------------------ 首页 */

/** 把各站五花八门的分类名，归成首页那几排（顺序有意义，先具体的后笼统的） */
const HOME_BUCKETS: { title: string; match: RegExp }[] = [
  { title: '动漫', match: /(动漫|动画|番剧|国漫|日漫)/ },
  { title: '综艺', match: /(综艺|真人秀|脱口秀)/ },
  { title: '纪录片', match: /(纪录)/ },
  { title: '电影', match: /(电影|片$)/ },
  { title: '电视剧', match: /(剧|连续)/ }
]

function bucketOf(typeName: string): string | null {
  const name = typeName.trim()
  if (!name) return null
  for (const b of HOME_BUCKETS) if (b.match.test(name)) return b.title
  return null
}

/**
 * 首页推荐：从 3 个能用的站点各抓两页最新，先按「电影 / 电视剧 / 动漫 / 综艺」归堆，
 * 归不进大类的再按站点自己的分类名补几排；最上面永远是「最新上线」。
 */
export async function home(): Promise<HomeSection[]> {
  const sites = activeSites().slice(0, 3)
  const limit = getSettings().homeLimit

  const pages = await Promise.all(
    sites.flatMap((site) =>
      [1, 2].map((pg) =>
        cached(`list:${site.id}:${pg}`, 10 * 60_000, () => listSite(site, pg)).catch(() => [] as Vod[])
      )
    )
  )

  const seen = new Set<string>()
  const all: Vod[] = []
  for (const list of pages) {
    for (const vod of list) {
      const key = `${vod.siteId}-${vod.vodId}`
      if (seen.has(key) || !vod.pic) continue
      seen.add(key)
      all.push(vod)
    }
  }
  if (!all.length) return []

  const buckets = new Map<string, Vod[]>()
  const byType = new Map<string, Vod[]>()
  for (const vod of all) {
    const b = bucketOf(vod.typeName)
    if (b) {
      const arr = buckets.get(b) ?? []
      if (arr.length < limit) arr.push(vod)
      buckets.set(b, arr)
    }
    if (vod.typeName) {
      const arr = byType.get(vod.typeName) ?? []
      arr.push(vod)
      byType.set(vod.typeName, arr)
    }
  }

  const sections: HomeSection[] = [{ key: 'latest', title: '最新上线', items: all.slice(0, limit) }]

  for (const b of HOME_BUCKETS) {
    if (sections.length >= 4) break
    const items = buckets.get(b.title)
    if (items && items.length >= 4) sections.push({ key: `b-${b.title}`, title: b.title, items })
  }

  // 大类凑不满四排时，用站点自己的分类补（挑片子最多的那几个）
  if (sections.length < 4) {
    const extra = [...byType.entries()]
      .filter(([name]) => !HOME_BUCKETS.some((b) => b.title === name))
      .sort((a, b) => b[1].length - a[1].length)
    for (const [name, items] of extra) {
      if (sections.length >= 4) break
      if (items.length < 8) continue
      sections.push({ key: `t-${name}`, title: name, items: items.slice(0, limit) })
    }
  }

  // 存一份到盘上，下次启动先拿旧的把首页铺满，再在后台静默刷新
  if (sections.length) writeHomeCache(sections)

  return sections
}

const HOME_CACHE = 'home-cache.json'

function writeHomeCache(sections: HomeSection[]): void {
  try {
    writeFileSync(join(dataDir(), HOME_CACHE), JSON.stringify({ at: Date.now(), sections }), 'utf8')
  } catch {
    /* 写不进去只是少了预填，不影响功能 */
  }
}

/** 上次的首页片单，超过三天就不要了（片源换得勤） */
export function homeCached(): HomeSection[] {
  try {
    const raw = readFileSync(join(dataDir(), HOME_CACHE), 'utf8')
    const data = JSON.parse(raw) as { at?: number; sections?: HomeSection[] }
    if (!data.at || Date.now() - data.at > 3 * 86400_000) return []
    return Array.isArray(data.sections) ? data.sections.filter((s) => s.items?.length) : []
  } catch {
    return []
  }
}

/* ------------------------------------------------------------------ 搜索 */

function nameKey(name: string): string {
  return name
    .replace(/[\s·:：\-—_,，.。!！?？'"“”‘’()（）[\]【】]/g, '')
    .toLowerCase()
}

function bundleOf(all: Vod[]): VodBundle[] {
  const map = new Map<string, VodBundle>()
  for (const vod of all) {
    const key = nameKey(vod.name)
    if (!key) continue
    const bundle = map.get(key)
    if (!bundle) {
      map.set(key, {
        name: vod.name,
        pic: vod.pic,
        remarks: vod.remarks,
        year: vod.year,
        items: [vod]
      })
    } else {
      if (!bundle.pic) bundle.pic = vod.pic
      bundle.items.push(vod)
    }
  }
  return [...map.values()].sort((a, b) => {
    if (a.items.length !== b.items.length) return b.items.length - a.items.length
    return a.name.localeCompare(b.name, 'zh-CN')
  })
}

/** 搜索所有站点，每有一个站点回来就回调一次，先把结果铺出来 */
export async function search(wd: string, onChunk?: (bundles: VodBundle[]) => void): Promise<VodBundle[]> {
  const keyword = wd.trim()
  if (!keyword) return []
  const sites = activeSites()
  const all: Vod[] = []
  await Promise.all(
    sites.map(async (site) => {
      try {
        const list = await searchSite(site, keyword)
        if (list.length) {
          all.push(...list)
          onChunk?.(bundleOf(all))
        }
      } catch {
        /* 单个站点挂了不影响其他 */
      }
    })
  )
  return bundleOf(all)
}

/* ------------------------------------------------------------ 详情 / 播放 */

export async function detail(siteId: string, vodId: string): Promise<VodDetail | null> {
  const site = activeSites().find((s) => s.id === siteId)
  if (!site) throw new Error('站点不存在或已被禁用')
  return cached(`detail:${siteId}:${vodId}`, 5 * 60_000, () => detailSite(site, vodId))
}

export async function playPayload(siteId: string, vodId: string): Promise<PlayPayload> {
  const site = activeSites().find((s) => s.id === siteId)
  if (!site) return { detail: null, others: [], error: '站点不存在或已被禁用' }
  const vod = await detail(siteId, vodId)
  if (!vod) return { detail: null, others: [], error: '站点没返回这部影片' }
  return { detail: vod, others: [], siteApi: site.api }
}

/** 同名影片在别的站点上的版本（播放中换片源用，慢一点没关系，单独请求） */
export async function otherSources(siteId: string, vodId: string, name: string): Promise<Vod[]> {
  const clean = name.trim()
  if (!clean) return []
  try {
    const bundles = await cached(`search:${nameKey(clean)}`, 5 * 60_000, () => search(clean))
    const bundle = bundles.find((b) => nameKey(b.name) === nameKey(clean))
    return (bundle?.items ?? []).filter((v) => !(v.siteId === siteId && v.vodId === vodId))
  } catch {
    return []
  }
}

/* ------------------------------------------------------------------ 片库 */

export function historyGroups(): HistoryGroup[] {
  const groups = new Map<string, HistoryGroup>()
  for (const item of libStore.get().history) {
    const key = nameKey(item.name)
    const g = groups.get(key)
    if (!g) {
      groups.set(key, { key, name: item.name, pic: item.pic, items: [item] })
    } else if (!g.pic) {
      g.pic = item.pic
      g.items.push(item)
    } else {
      g.items.push(item)
    }
  }
  const list = [...groups.values()]
  for (const g of list) g.items.sort((a, b) => b.updatedAt - a.updatedAt)
  return list.sort((a, b) => (b.items[0]?.updatedAt ?? 0) - (a.items[0]?.updatedAt ?? 0))
}

export function recordHistory(item: HistoryItem): HistoryItem[] {
  const history = libStore.update((lib) => {
    const rest = lib.history.filter(
      (h) => !(h.siteId === item.siteId && h.vodId === item.vodId && h.lineIndex === item.lineIndex && h.epIndex === item.epIndex)
    )
    return { ...lib, history: [{ ...item, updatedAt: Date.now() }, ...rest].slice(0, 300) }
  }).history
  return history
}

export function removeHistory(siteId: string, vodId: string): HistoryItem[] {
  return libStore.update((lib) => ({
    ...lib,
    history: lib.history.filter((h) => !(h.siteId === siteId && h.vodId === vodId))
  })).history
}

export function clearHistory(): void {
  libStore.update((lib) => ({ ...lib, history: [] }))
}

export function favorites(): FavoriteItem[] {
  return [...libStore.get().favorites].sort((a, b) => b.addedAt - a.addedAt)
}

export function addFavorite(item: FavoriteItem): FavoriteItem[] {
  libStore.update((lib) => ({
    ...lib,
    favorites: [
      { ...item, addedAt: Date.now() },
      ...lib.favorites.filter((f) => !(f.siteId === item.siteId && f.vodId === item.vodId))
    ]
  }))
  return favorites()
}

export function removeFavorite(siteId: string, vodId: string): FavoriteItem[] {
  libStore.update((lib) => ({
    ...lib,
    favorites: lib.favorites.filter((f) => !(f.siteId === siteId && f.vodId === vodId))
  }))
  return favorites()
}

/* ------------------------------------------------------------------ 直播 */

export async function live(refresh = false): Promise<LiveGroup[]> {
  const key = 'live:all'
  if (refresh) cache.delete(key)
  return cached(key, 30 * 60_000, async () => {
    const sources = subStore
      .get()
      .filter((s) => s.enabled)
      .flatMap((s) => s.live)
    const groups: LiveGroup[] = []
    for (const src of sources) {
      try {
        const parsed = await loadLive(src.url)
        for (const g of parsed) groups.push({ name: `${src.name}·${g.name}`, channels: g.channels })
      } catch {
        /* 单个直播源挂掉不影响别的 */
      }
    }
    return groups
  })
}

/* -------------------------------------------------------------- 旧数据迁移 */

interface OldSite {
  key?: string
  name?: string
  api?: string
  type?: number | string
  enabled?: boolean
}

interface OldLive {
  name?: string
  url?: string
}

interface OldSource {
  name?: string
  url?: string
  enabled?: boolean
  sites?: OldSite[]
  live?: OldLive[]
  lives?: OldLive[]
  raw?: { name?: string; sites?: OldSite[]; live?: OldLive[]; lives?: OldLive[] }
}

function toOldSites(list: OldSite[] | undefined, stamp: number): Site[] {
  return (list ?? [])
    .filter((s) => typeof s.api === 'string' && /^https?:\/\//i.test(s.api.trim()))
    .map((s) => ({
      id: s.key?.trim() || newId('s'),
      name: (s.name ?? '站点').trim(),
      api: (s.api ?? '').trim(),
      enabled: s.enabled !== false,
      syncedAt: stamp
    }))
}

function toOldLive(list: OldLive[] | undefined): { name: string; url: string }[] {
  return (list ?? [])
    .filter((l) => typeof l.url === 'string' && l.url.trim())
    .map((l) => ({ name: l.name?.trim() || '直播源', url: (l.url as string).trim() }))
}

/** 旧版 sources.json 里站点藏在 raw 里，也可能只是一个本地配置文件路径 */
function readOldSubscription(o: OldSource, stamp: number): { sites: Site[]; live: { name: string; url: string }[] } {
  let sites = toOldSites(o.sites ?? o.raw?.sites, stamp)
  let live = toOldLive(o.live ?? o.lives ?? o.raw?.live ?? o.raw?.lives)
  const localUrl = typeof o.url === 'string' ? o.url : ''
  if ((!sites.length || !live.length) && localUrl && !/^https?:\/\//i.test(localUrl) && existsSync(localUrl)) {
    try {
      const conf = JSON.parse(readFileSync(localUrl, 'utf8')) as {
        sites?: OldSite[]
        lives?: OldLive[]
        live?: OldLive[]
      }
      if (!sites.length) sites = toOldSites(conf.sites, stamp)
      if (!live.length) live = toOldLive(conf.lives ?? conf.live)
    } catch {
      /* 本地配置文件坏了就算了 */
    }
  }
  return { sites, live }
}

/**
 * 第一次启动时，从旧版数据目录把订阅、收藏、观看进度接过来。
 * 找不到或已经迁过就跳过。
 */
export function migrateOnce(): void {
  const lib = libStore.get()
  if (lib.migratedAt) return
  const candidates = [
    join(dataDir(), '..', 'MovieSMX', 'data'),
    join(dataDir(), '..', 'SMX 影厅 v2', 'data'),
    join(dataDir(), '..', 'SMX 影厅', 'data'),
    'E:\\Program Files\\MovieSMX\\data',
    'E:\\Program Files\\SMX 影厅 v2\\data',
    'E:\\Program Files\\SMX 影厅\\data',
    'E:\\Program Files\\tvbox\\data'
  ]
  let imported = 0
  for (const dir of candidates) {
    try {
      if (!existsSync(dir)) continue
      if (subStore.get().length === 0) {
        const raw = readFileSync(join(dir, 'sources.json'), 'utf8')
        const old = JSON.parse(raw) as OldSource[]
        const stamp = Date.now()
        const subs: Subscription[] = (Array.isArray(old) ? old : []).map((o, i) => {
          const { sites, live } = readOldSubscription(o, stamp)
          // 旧订阅如果指向一个本地配置文件，把它复制到我们自己的数据目录，免得旧版一卸载就废了
          let url = typeof o.url === 'string' ? o.url : ''
          if (url && !/^https?:\/\//i.test(url) && existsSync(url)) {
            try {
              const dir2 = join(dataDir(), 'presets')
              mkdirSync(dir2, { recursive: true })
              const target = join(dir2, url.split(/[\\/]/).pop() as string)
              copyFileSync(url, target)
              url = target
            } catch {
              /* 复制失败就留着原路径 */
            }
          }
          return {
            id: newId('sub'),
            name: o.name ?? o.raw?.name ?? `旧订阅${i + 1}`,
            url,
            enabled: o.enabled !== false,
            sites,
            live,
            syncedAt: stamp
          } as Subscription
        })
        if (subs.some((s) => s.sites.length > 0)) {
          subStore.set(subs)
          imported++
        }
      }
      if (libStore.get().history.length === 0) {
        const raw = readFileSync(join(dir, 'history.json'), 'utf8')
        const old = JSON.parse(raw) as {
          siteKey?: string
          siteName?: string
          vodId?: string
          name?: string
          pic?: string
          lineIndex?: number
          epIndex?: number
          epName?: string
          position?: number
          duration?: number
          updatedAt?: number
        }[]
        if (Array.isArray(old) && old.length) {
          const mapped: HistoryItem[] = old
            .filter((h) => h.siteKey && h.vodId && h.name)
            .map((h) => ({
              siteId: h.siteKey as string,
              siteName: h.siteName ?? '',
              vodId: String(h.vodId),
              name: h.name as string,
              pic: h.pic ?? '',
              lineIndex: h.lineIndex ?? 0,
              epIndex: h.epIndex ?? 0,
              epName: h.epName ?? '',
              position: h.position ?? 0,
              duration: h.duration ?? 0,
              updatedAt: h.updatedAt ?? Date.now()
            }))
          libStore.update((cur) => ({ ...cur, history: mapped }))
          imported++
        }
      }
      if (libStore.get().favorites.length === 0) {
        const raw = readFileSync(join(dir, 'favorites.json'), 'utf8')
        const old = JSON.parse(raw) as {
          siteKey?: string
          siteName?: string
          vodId?: string
          name?: string
          pic?: string
          remarks?: string
          score?: string
          addedAt?: number
        }[]
        if (Array.isArray(old) && old.length) {
          const mapped: FavoriteItem[] = old
            .filter((f) => f.siteKey && f.vodId && f.name)
            .map((f) => ({
              siteId: f.siteKey as string,
              siteName: f.siteName ?? '',
              vodId: String(f.vodId),
              name: f.name as string,
              pic: f.pic ?? '',
              remarks: f.remarks ?? '',
              score: f.score ?? '',
              addedAt: f.addedAt ?? Date.now()
            }))
          libStore.update((cur) => ({ ...cur, favorites: mapped }))
          imported++
        }
      }
      break
    } catch {
      /* 换下一个候选目录 */
    }
  }
  libStore.update((cur) => ({ ...cur, migratedAt: imported > 0 ? Date.now() : cur.migratedAt }))
}

/** 订阅如果指向别处（比如旧版本的安装目录）里的本地 json，复制到自己的 data\presets 并改路径 */
export function repairLocalSubs(): void {
  const list = subStore.get()
  if (!list.length) return
  let changed = false
  const next = list.map((sub) => {
    const url = sub.url
    if (!url || /^https?:\/\//i.test(url)) return sub
    const own = join(dataDir(), 'presets')
    if (url.toLowerCase().startsWith(own.toLowerCase())) return sub
    try {
      if (!existsSync(url)) return sub
      mkdirSync(own, { recursive: true })
      const target = join(own, url.split(/[\\/]/).pop() as string)
      if (resolve(url).toLowerCase() !== resolve(target).toLowerCase()) copyFileSync(url, target)
      changed = true
      return { ...sub, url: target }
    } catch {
      return sub
    }
  })
  if (changed) subStore.set(next)
}

/** 没有任何订阅时，落一条内置源，保证第一次打开就有东西可看 */
export function seedPreset(): void {
  if (subStore.get().length > 0) return
  const stamp = Date.now()
  subStore.set([
    {
      id: newId('sub'),
      name: '内置源 · 公开采集站',
      url: '',
      enabled: true,
      sites: PRESET_SITES.map((s) => ({
        id: s.key,
        name: s.name,
        api: s.api,
        enabled: true,
        syncedAt: stamp
      })),
      live: PRESET_LIVE,
      syncedAt: stamp
    }
  ])
}

