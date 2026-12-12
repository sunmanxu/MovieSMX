import { BrowserWindow, ipcMain, screen, shell } from 'electron'
import { IPC } from '@shared/types'
import type { AppSettings, CatKey, FavoriteItem, HistoryItem, UpdateInfo } from '@shared/types'
import { resolvePlayUrl } from './resolve'
import { fetchDanmaku, fetchDanmakuFrom, forgetPick, searchDanmaku } from './danmaku'
import { checkForUpdate, downloadUpdate, installUpdate } from './updater'
import { doubanLogin } from './douban-login'
import { doubanInterests, resetDoubanUserCache } from './douban-user'
import * as meta from './meta'
import * as svc from './service'
import * as ipfeed from './ipfeed'

function stateOf(win: BrowserWindow): { maximized: boolean; fullScreen: boolean; pinned: boolean } {
  return { maximized: win.isMaximized(), fullScreen: win.isFullScreen(), pinned }
}

/** 小窗模式的原始状态，非空表示现在就在小窗里 */
let miniBackup: { bounds: Electron.Rectangle; maximized: boolean } | null = null

/** 用户点的图钉：单独记，跟小窗的临时置顶分开 */
let pinned = false

/**
 * 图钉：把整个窗口置顶在所有窗口之上（主界面也能用）。
 * 小窗模式下窗口天然置顶，取消图钉不会把小窗的置顶拆掉。
 */
export function togglePin(win: BrowserWindow): boolean {
  if (win.isDestroyed()) return false
  pinned = !pinned
  if (pinned) {
    win.setAlwaysOnTop(true, 'screen-saver')
    win.moveTop()
  } else if (!miniBackup) {
    win.setAlwaysOnTop(false)
  }
  win.webContents.send(IPC.winStateChanged, stateOf(win))
  return pinned
}

const BIG_MIN: [number, number] = [960, 620]

/**
 * 小窗模式：整个窗口缩到 16:9 的小块、贴右下角、永远置顶。
 * 再点一次（或离开播放页）恢复原位置、原大小、取消置顶。
 */
export function toggleMini(win: BrowserWindow): boolean {
  if (win.isDestroyed()) return false

  if (miniBackup) {
    const { bounds, maximized } = miniBackup
    miniBackup = null
    // 退出小窗别顺手把用户点的图钉也拆了
    if (pinned) {
      win.setAlwaysOnTop(true, 'screen-saver')
      win.moveTop()
    } else {
      win.setAlwaysOnTop(false)
    }
    if (maximized) {
      win.setMinimumSize(BIG_MIN[0], BIG_MIN[1])
      win.maximize()
    } else {
      win.setMinimumSize(BIG_MIN[0], BIG_MIN[1])
      win.setBounds(bounds)
    }
    win.webContents.send(IPC.winMiniChanged, false)
    return false
  }

  const cur = win.getBounds()
  miniBackup = { bounds: cur, maximized: win.isMaximized() }
  if (win.isMaximized()) win.unmaximize()

  const area = screen.getDisplayMatching(cur).workArea
  const width = Math.min(760, Math.round(area.width * 0.42))
  const height = Math.round((width * 9) / 16)
  // 先放开最小尺寸限制，否则 setBounds 会被 960×620 顶回去
  win.setResizable(true)
  win.setMinimumSize(360, 200)
  win.setBounds({
    x: area.x + area.width - width - 18,
    y: area.y + area.height - height - 18,
    width,
    height
  })
  // Windows 上默认的 floating 级别不生效，要显式给 screen-saver 才能真正置顶；  // setBounds 之后系统会重排 Z 序，等这一帧过去再挂一次
  win.setAlwaysOnTop(true, 'screen-saver')
  setTimeout(() => {
    if (win.isDestroyed() || !miniBackup) return
    win.setAlwaysOnTop(true, 'screen-saver')
    win.moveTop()
  }, 150)
  win.webContents.send(IPC.winMiniChanged, true)
  return true
}

export function isMini(): boolean {
  return miniBackup !== null
}

export function restoreFromMini(win: BrowserWindow): void {
  if (miniBackup && !win.isDestroyed()) toggleMini(win)
}

export function registerIpc(win: BrowserWindow): void {
  // ---- 窗口
  ipcMain.handle(IPC.winMin, () => win.minimize())
  ipcMain.handle(IPC.winMax, () => {
    if (win.isFullScreen()) {
      win.setFullScreen(false)
      return
    }
    if (win.isMaximized()) win.unmaximize()
    else win.maximize()
  })
  ipcMain.handle(IPC.winClose, () => win.close())
  ipcMain.handle(IPC.winState, () => stateOf(win))
  ipcMain.handle(IPC.winPin, () => togglePin(win))
  ipcMain.handle(IPC.winMini, () => toggleMini(win))

  // ---- 基础
  ipcMain.handle(IPC.info, () => svc.info())
  // 只放 http/https 出去，别让界面把命令行之类的东西丢给系统
  ipcMain.handle(IPC.openExternal, (_e, url: string) => {
    if (/^https?:\/\//i.test(url)) return shell.openExternal(url)
    return undefined
  })
  ipcMain.handle(IPC.updateCheck, () => checkForUpdate())
  ipcMain.handle(IPC.updateDownload, (_e, info: UpdateInfo) => downloadUpdate(win, info))
  ipcMain.handle(IPC.updateInstall, (_e, file: string) => installUpdate(file))
  ipcMain.handle(IPC.settingsGet, () => svc.getSettings())
  ipcMain.handle(IPC.settingsSet, (_e, patch: Partial<AppSettings>) => {
    // 换了豆瓣 Cookie 就立刻解除风控冷却，让它马上生效
    if (Object.prototype.hasOwnProperty.call(patch, 'doubanCookie')) {
      meta.resetDoubanCool()
      resetDoubanUserCache()
    }
    return svc.setSettings(patch)
  })
  // 一键登录豆瓣：登录窗口里登完，自动把 cookie 存进设置
  ipcMain.handle(IPC.doubanLogin, async () => {
    const r = await doubanLogin(win)
    if (r.ok && r.cookie) {
      svc.setSettings({ doubanCookie: r.cookie })
      meta.resetDoubanCool()
      resetDoubanUserCache()
    }
    return r
  })
  // 豆瓣「看过 / 想看」：只读，登录取 Cookie 之后才拉得到
  ipcMain.handle(IPC.doubanInterests, (_e, status: 'done' | 'wish', force?: boolean) =>
    doubanInterests(status, force === true)
  )

  // ---- 订阅
  ipcMain.handle(IPC.subsList, () => svc.listSubs())
  ipcMain.handle(IPC.subsAdd, (_e, url: string, name?: string) => svc.addSub(url, name))
  ipcMain.handle(IPC.subsRemove, (_e, id: string) => svc.removeSub(id))
  ipcMain.handle(IPC.subsToggle, (_e, id: string, enabled: boolean) => svc.toggleSub(id, enabled))
  ipcMain.handle(IPC.subsSync, (_e, id: string) => svc.syncSub(id))
  ipcMain.handle(IPC.subsSyncAll, () => svc.syncAll())

  // ---- 内容
  ipcMain.handle(IPC.home, () => svc.home())
  ipcMain.handle(IPC.homeCached, () => svc.homeCached())
  ipcMain.handle(IPC.categoryFeed, (_e, bucket: CatKey, page: number) => svc.categoryFeed(bucket, page))
  ipcMain.handle(IPC.search, (_e, wd: string, streamId?: string) =>
    svc.search(wd, (bundles) => {
      if (streamId && !win.isDestroyed()) win.webContents.send(IPC.searchChunk, streamId, bundles)
    })
  )
  ipcMain.handle(IPC.detail, (_e, siteId: string, vodId: string) => svc.detail(siteId, vodId))
  ipcMain.handle(IPC.play, (_e, siteId: string, vodId: string) => svc.playPayload(siteId, vodId))
  ipcMain.handle(IPC.others, (_e, siteId: string, vodId: string, name: string) =>
    svc.otherSources(siteId, vodId, name)
  )
  ipcMain.handle(IPC.danmaku, (_e, name: string, epLabel: string, epIndex: number) =>
    fetchDanmaku(name, epLabel, epIndex)
  )
  // 片名对不上时，让用户自己搜一次、挑一个条目
  ipcMain.handle(IPC.danmakuSearch, (_e, keyword: string) => searchDanmaku(keyword))
  ipcMain.handle(
    IPC.danmakuPick,
    (_e, animeId: number, name: string, animeTitle: string, epLabel: string, epIndex: number) =>
      fetchDanmakuFrom(animeId, epLabel, epIndex, { name, animeTitle })
  )
  ipcMain.handle(IPC.danmakuForget, (_e, name: string) => forgetPick(name))
  ipcMain.handle(IPC.resolve, async (_e, url: string, referer?: string) => {
    const r = await resolvePlayUrl(url, referer)
    return { ok: r.ok, url: r.url, direct: r.direct, error: r.error, parseName: '页面解析' }
  })

  // ---- 豆瓣 / 烂番茄
  ipcMain.handle(IPC.metaDetail, (_e, name: string, year: string) => meta.metaDetail(name, year))
  ipcMain.handle(IPC.metaComments, (_e, name: string, year: string) => meta.cachedComments(name, year))
  ipcMain.handle(IPC.ipFeed, (_e, owner: 'marvel' | 'dc', force?: boolean) => ipfeed.ipFeed(owner, force))
  ipcMain.handle(IPC.metaHints, (_e, list: { name: string; year: string }[]) => meta.metaHints(list))
  ipcMain.handle(IPC.metaWarm, (_e, list: { name: string; year: string; sub?: string }[]) =>
    meta.metaWarm(list, (hint) => {
      if (!win.isDestroyed()) win.webContents.send(IPC.metaRating, hint)
    })
  )
  ipcMain.handle(IPC.metaTouch, (_e, name: string, year: string, sub?: string) => {
    const cached = meta.metaHint(name, year)
    if (cached) return cached
    meta.metaTouch(name, year, (hint) => {
      if (!win.isDestroyed()) win.webContents.send(IPC.metaRating, hint)
    }, sub)
    return null
  })

  // ---- 片库
  ipcMain.handle(IPC.historyList, () => svc.historyGroups())
  ipcMain.handle(IPC.historyRecord, (_e, item: HistoryItem) => svc.recordHistory(item))
  ipcMain.handle(IPC.historyRemove, (_e, siteId: string, vodId: string) => svc.removeHistory(siteId, vodId))
  ipcMain.handle(IPC.historyClear, () => svc.clearHistory())
  ipcMain.handle(IPC.favList, () => svc.favorites())
  ipcMain.handle(IPC.favAdd, (_e, item: FavoriteItem) => svc.addFavorite(item))
  ipcMain.handle(IPC.favRemove, (_e, siteId: string, vodId: string) => svc.removeFavorite(siteId, vodId))

  // ---- 直播
  ipcMain.handle(IPC.live, (_e, refresh?: boolean) => svc.live(Boolean(refresh)))
  ipcMain.handle(IPC.liveRefresh, () => svc.live(true))
}
