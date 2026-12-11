import { BrowserWindow, ipcMain, shell } from 'electron'
import { IPC } from '@shared/types'
import type { AppSettings, CatKey, FavoriteItem, HistoryItem, UpdateInfo } from '@shared/types'
import { resolvePlayUrl } from './resolve'
import { fetchDanmaku } from './danmaku'
import { checkForUpdate, downloadUpdate, installUpdate } from './updater'
import * as meta from './meta'
import * as svc from './service'

function stateOf(win: BrowserWindow): { maximized: boolean; fullScreen: boolean } {
  return { maximized: win.isMaximized(), fullScreen: win.isFullScreen() }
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
  ipcMain.handle(IPC.settingsSet, (_e, patch: Partial<AppSettings>) => svc.setSettings(patch))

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
  ipcMain.handle(IPC.resolve, async (_e, url: string, referer?: string) => {
    const r = await resolvePlayUrl(url, referer)
    return { ok: r.ok, url: r.url, direct: r.direct, error: r.error, parseName: '页面解析' }
  })

  // ---- 豆瓣 / 烂番茄
  ipcMain.handle(IPC.metaDetail, (_e, name: string, year: string) => meta.metaDetail(name, year))
  ipcMain.handle(IPC.metaComments, (_e, name: string, year: string) => meta.cachedComments(name, year))
  ipcMain.handle(IPC.metaHints, (_e, list: { name: string; year: string }[]) => meta.metaHints(list))
  ipcMain.handle(IPC.metaWarm, (_e, list: { name: string; year: string }[]) =>
    meta.metaWarm(list, (hint) => {
      if (!win.isDestroyed()) win.webContents.send(IPC.metaRating, hint)
    })
  )
  ipcMain.handle(IPC.metaTouch, (_e, name: string, year: string) => {
    const cached = meta.metaHint(name, year)
    if (cached) return cached
    meta.metaTouch(name, year, (hint) => {
      if (!win.isDestroyed()) win.webContents.send(IPC.metaRating, hint)
    })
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
