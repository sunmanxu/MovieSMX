import { app, BrowserWindow, Menu, Tray, nativeImage, shell } from 'electron'
import { copyFileSync, existsSync, mkdirSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { IPC } from '@shared/types'
import { registerIpc } from './ipc'
import { ensureDanmakuService } from './danmakuService'
import { migrateOnce, repairLocalSubs, seedPreset } from './service'
import { JsonFile } from './store'

let win: BrowserWindow | null = null
let tray: Tray | null = null

/**
 * 缓存和单实例锁都放进自己的 data\profile，
 * 这样和旧版 SMX 影厅装在一起也不会互相抢窗口、抢缓存。
 */
function bindProfile(): void {
  try {
    const base = app.isPackaged ? join(dirname(app.getPath('exe')), 'data') : join(app.getAppPath(), 'data')
    const profile = join(base, 'profile')
    mkdirSync(profile, { recursive: true })
    app.setPath('userData', profile)
    app.setPath('sessionData', profile)
  } catch {
    /* 目录写不了就用系统默认 */
  }
}
bindProfile()

interface WinState {
  x?: number
  y?: number
  width: number
  height: number
  maximized: boolean
}

let winStore: JsonFile<WinState> | null = null
function winState(): JsonFile<WinState> {
  if (!winStore) winStore = new JsonFile<WinState>('window.json', { width: 1280, height: 800, maximized: false })
  return winStore
}

function saveBounds(): void {
  if (!win || win.isDestroyed() || win.isFullScreen()) return
  const b = win.getNormalBounds()
  winState().set({
    x: b.x,
    y: b.y,
    width: b.width,
    height: b.height,
    maximized: win.isMaximized()
  })
}

/** 托盘：点一下把窗口叫回来，右键能退出 */
function showWindow(): void {
  if (!win || win.isDestroyed()) {
    createWindow()
    return
  }
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
}

function taskbarShortcut(): string {
  return join(
    app.getPath('appData'),
    'Microsoft',
    'Internet Explorer',
    'Quick Launch',
    'User Pinned',
    'TaskBar',
    'MovieSMX.lnk'
  )
}

function isPinnedToTaskbar(): boolean {
  try {
    return existsSync(taskbarShortcut())
  } catch {
    return false
  }
}

/** 钉/取消钉到任务栏：往系统的「任务栏固定项」目录里放一个快捷方式就行 */
function toggleTaskbarPin(): boolean {
  const lnk = taskbarShortcut()
  try {
    if (existsSync(lnk)) {
      rmSync(lnk, { force: true })
      return false
    }
    const tmp = join(app.getPath('temp'), 'MovieSMX-pin.lnk')
    rmSync(tmp, { force: true })
    const ok = shell.writeShortcutLink(tmp, 'create', {
      target: process.execPath,
      cwd: dirname(process.execPath),
      icon: process.execPath,
      iconIndex: 0,
      description: 'MovieSMX',
      appUserModelId: 'com.smx.moviesmx'
    })
    if (!ok) return false
    mkdirSync(dirname(lnk), { recursive: true })
    copyFileSync(tmp, lnk)
    rmSync(tmp, { force: true })
    return true
  } catch {
    return false
  }
}

function createTray(): void {
  if (tray) return
  const iconPath = app.isPackaged
    ? join(process.resourcesPath, 'tray.png')
    : join(app.getAppPath(), 'build', 'tray.png')
  const img = nativeImage.createFromPath(iconPath)
  tray = new Tray(img.isEmpty() ? nativeImage.createEmpty() : img)
  tray.setToolTip('MovieSMX')
  const refreshMenu = (): void => {
    if (!tray) return
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: '显示 MovieSMX', click: () => showWindow() },
        { type: 'separator' },
        {
          label: isPinnedToTaskbar() ? '取消固定到任务栏' : '固定到任务栏',
          click: () => {
            toggleTaskbarPin()
            refreshMenu()
          }
        },
        {
          label: '打开程序所在目录',
          click: () => {
            void shell.openPath(dirname(process.execPath))
          }
        },
        { type: 'separator' },
        { label: '退出', click: () => app.quit() }
      ])
    )
  }
  refreshMenu()
  tray.on('click', () => showWindow())
  tray.on('double-click', () => showWindow())
  console.log('[tray] ready', iconPath)
}

function createWindow(): void {
  // 上次的位置和大小；屏幕拔掉/分辨率变了就退回默认，别开到屏幕外
  const saved = winState().get()
  const onScreen =
    typeof saved.x === 'number' &&
    typeof saved.y === 'number' &&
    saved.x > -1000 &&
    saved.y > -1000 &&
    saved.x < 20000 &&
    saved.y < 20000
  win = new BrowserWindow({
    width: Math.max(960, saved.width || 1280),
    height: Math.max(620, saved.height || 800),
    ...(onScreen ? { x: saved.x, y: saved.y } : {}),
    minWidth: 960,
    minHeight: 620,
    show: false,
    frame: false,
    backgroundColor: '#0b0d10',
    title: 'MovieSMX',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      webSecurity: true
    }
  })

  win.once('ready-to-show', () => {
    if (win && saved.maximized) win.maximize()
    win?.show()
    if (win) win.webContents.send(IPC.winStateChanged, {
      maximized: win.isMaximized(),
      fullScreen: win.isFullScreen()
    })
  })

  let boundsTimer: NodeJS.Timeout | null = null
  const laterSave = (): void => {
    if (boundsTimer) clearTimeout(boundsTimer)
    boundsTimer = setTimeout(saveBounds, 400)
  }
  win.on('resize', laterSave)
  win.on('move', laterSave)
  win.on('close', () => {
    saveBounds()
    winState().flush()
  })

  const pushState = (): void => {
    if (!win) return
    win.webContents.send(IPC.winStateChanged, {
      maximized: win.isMaximized(),
      fullScreen: win.isFullScreen()
    })
  }
  win.on('maximize', pushState)
  win.on('unmaximize', pushState)
  win.on('enter-full-screen', pushState)
  win.on('leave-full-screen', pushState)

  // 站外链接一律丢给系统浏览器，别在播放器里开网页
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })

  if (process.env['ELECTRON_RENDERER_URL']) {
    void win.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    void win.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  // 再点一次图标就把已有窗口叫到前面，而不是开第二个（两个实例会抢同一个数据文件）
  app.on('second-instance', () => {
    if (!win) return
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
  })

  app.whenReady().then(() => {
    app.setAppUserModelId('com.smx.moviesmx')
    migrateOnce()
    repairLocalSubs()
    seedPreset()
    createWindow()
    createTray()
    registerIpc(win!)
    // 弹幕服务不在线就顺手拉起来，界面不用等它
    void ensureDanmakuService()
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow()
    })
  })
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
