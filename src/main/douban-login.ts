import { BrowserWindow } from 'electron'

/**
 * 豆瓣一键登录：开一个小窗口让用户自己登，登完自动把 Cookie 抓回来。
 *
 * 为什么不让人手动复制：豆瓣的登录态在 dbcl2 这个 httponly cookie 里，
 * 让小白去 F12 里翻 Cookie 基本等于劝退。这里借 Electron 自己的会话把
 * 登录后的整条 cookie 取出来，用户只要输账号密码（或扫码）就行。
 * 取到的只是本机这台的登录态，写进本地 settings.json、只发往 douban.com。
 */

/** 豆瓣登录成功的标志 */
const LOGIN_COOKIE = 'dbcl2'

export interface DoubanLoginResult {
  ok: boolean
  cookie?: string
  error?: string
}

export function doubanLogin(parent: BrowserWindow | null): Promise<DoubanLoginResult> {
  return new Promise((resolve) => {
    let settled = false
    let timer: NodeJS.Timeout | undefined

    const w = new BrowserWindow({
      width: 520,
      height: 740,
      parent: parent ?? undefined,
      modal: Boolean(parent),
      show: true,
      autoHideMenuBar: true,
      title: '登录豆瓣（登录成功后会自动关掉）',
      webPreferences: {
        // 独立会话，别把登录态混进主窗口
        partition: 'persist:douban-login',
        nodeIntegration: false,
        contextIsolation: true
      }
    })
    w.setMenuBarVisibility(false)

    const ses = w.webContents.session
    const onChange = (): void => void read()

    const stop = (): void => {
      if (timer) clearInterval(timer)
      timer = undefined
      try {
        ses.cookies.removeListener('changed', onChange)
      } catch {
        /* 会话已经销毁 */
      }
    }

    function done(r: DoubanLoginResult): void {
      if (settled) return
      settled = true
      stop()
      if (!w.isDestroyed()) {
        try {
          w.destroy()
        } catch {
          /* 已经关了 */
        }
      }
      resolve(r)
    }

    async function read(): Promise<void> {
      if (settled) return
      try {
        const list = await ses.cookies.get({ domain: '.douban.com' })
        if (!list.some((c) => c.name === LOGIN_COOKIE)) return
        done({ ok: true, cookie: list.map((c) => `${c.name}=${c.value}`).join('; ') })
      } catch {
        /* 读不到就等下一轮 */
      }
    }

    // cookie 一变就看一眼；再兜一个轮询，防止某些跳转不触发事件
    ses.cookies.on('changed', onChange)
    timer = setInterval(() => void read(), 1200)

    w.on('closed', () => done({ ok: false, error: '窗口被关掉了，没有登录' }))
    w.webContents.on('did-fail-load', () => done({ ok: false, error: '豆瓣登录页没打开，检查一下网络' }))

    void w.loadURL('https://accounts.douban.com/passport/login?redir=https%3A%2F%2Fwww.douban.com%2F')
  })
}
