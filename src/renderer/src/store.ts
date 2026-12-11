import { useSyncExternalStore } from 'react'
import type {
  AppInfo,
  AppSettings,
  FavoriteItem,
  HistoryGroup,
  HistoryItem,
  HomeSection,
  Subscription
} from '@shared/types'

interface State {
  ready: boolean
  info: AppInfo | null
  settings: AppSettings
  subs: Subscription[]
  history: HistoryGroup[]
  favorites: FavoriteItem[]
  home: HomeSection[]
  homeLoading: boolean
  homeLoaded: boolean
  syncing: boolean
  toast: string
}

const initial: State = {
  ready: false,
  info: null,
  settings: { accent: '#3b82f6', homeLimit: 18, autoNext: true, danmaku: true, danmakuOpacity: 0.85, danmakuArea: 'half' },
  subs: [],
  history: [],
  favorites: [],
  home: [],
  homeLoading: false,
  homeLoaded: false,
  syncing: false,
  toast: ''
}

let state: State = initial
const listeners = new Set<() => void>()

function set(patch: Partial<State>): void {
  state = { ...state, ...patch }
  for (const fn of listeners) fn()
}

export function subscribe(fn: () => void): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

export function getState(): State {
  return state
}

export function useStore<T>(selector: (s: State) => T): T {
  return useSyncExternalStore(
    subscribe,
    () => selector(state),
    () => selector(initial)
  )
}

/* ------------------------------------------------------------------ 动作 */

let toastTimer: number | undefined

export function toast(text: string): void {
  set({ toast: text })
  window.clearTimeout(toastTimer)
  toastTimer = window.setTimeout(() => set({ toast: '' }), 2600)
}

export async function init(): Promise<void> {
  const [info, settings, subs] = await Promise.all([
    window.api.info(),
    window.api.settings.get(),
    window.api.subs.list()
  ])
  set({ info, settings, subs, ready: true })
  void Promise.all([loadLibrary(), loadHome()])
}

export async function loadSubs(): Promise<void> {
  set({ subs: await window.api.subs.list() })
}

export async function addSub(url: string, name?: string): Promise<void> {
  await window.api.subs.add(url, name)
  await loadSubs()
  toast('订阅已添加，正在同步…')
  await syncAll()
}

export async function removeSub(id: string): Promise<void> {
  set({ subs: await window.api.subs.remove(id) })
}

export async function toggleSub(id: string, enabled: boolean): Promise<void> {
  set({ subs: await window.api.subs.toggle(id, enabled) })
}

export async function syncSub(id: string): Promise<void> {
  set({ syncing: true })
  try {
    await window.api.subs.sync(id)
    await loadSubs()
    toast('同步完成')
    await loadHome(true)
  } catch (err) {
    toast(`同步失败：${(err as Error).message}`)
  } finally {
    set({ syncing: false })
  }
}

export async function syncAll(): Promise<void> {
  set({ syncing: true })
  try {
    await window.api.subs.syncAll()
    await loadSubs()
    toast('全部订阅已刷新')
    await loadHome(true)
  } finally {
    set({ syncing: false })
  }
}

export async function loadHome(force = false): Promise<void> {
  if (state.homeLoading) return
  if (state.homeLoaded && !force) return
  set({ homeLoading: true })
  try {
    const home = await window.api.home()
    // 拿回来是空的（站点全挂了）就别把已经铺好的旧片单清掉
    if (home.length || !state.home.length) set({ home })
    set({ homeLoaded: true })
  } catch (err) {
    toast(`首页加载失败：${(err as Error).message}`)
  } finally {
    set({ homeLoading: false })
  }
}

/** 上次退出前存下的首页片单，只用来先把页面铺满，随后照样刷新 */
export async function loadHomeCached(): Promise<void> {
  if (state.home.length) return
  try {
    const home = await window.api.homeCached()
    if (home.length && !state.home.length) set({ home })
  } catch {
    /* 没有缓存就算了 */
  }
}

export async function loadLibrary(): Promise<void> {
  const [history, favorites] = await Promise.all([
    window.api.library.history(),
    window.api.library.favorites()
  ])
  set({ history, favorites })
}

export async function recordHistory(item: HistoryItem): Promise<void> {
  await window.api.library.record(item)
  const history = await window.api.library.history()
  set({ history })
}

export async function toggleFavorite(item: Omit<FavoriteItem, 'addedAt'>): Promise<void> {
  const exists = state.favorites.some((f) => f.siteId === item.siteId && f.vodId === item.vodId)
  const favorites = exists
    ? await window.api.library.removeFavorite(item.siteId, item.vodId)
    : await window.api.library.addFavorite({ ...item, addedAt: Date.now() })
  set({ favorites })
  toast(exists ? '已取消收藏' : '已收藏')
}

export function isFavorite(siteId: string, vodId: string): boolean {
  return state.favorites.some((f) => f.siteId === siteId && f.vodId === vodId)
}

export function updateSettings(patch: Partial<AppSettings>): void {
  void window.api.settings.set(patch).then((settings) => set({ settings }))
}
