/**
 * 弹幕服务托管：App 启动时如果 127.0.0.1:9321 没在跑，就顺带把本机的 danmu-api 拉起来。
 * 服务是独立的 node 进程，不随 App 退出而关闭（关掉再开 App 也不会重复起）。
 */

import { spawn } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'

const BASE = process.env['SMX_DANMAKU_BASE'] ?? 'http://127.0.0.1:9321'

/** 可能的弹幕服务安装位置：App 自带、安装目录、本机「本地服务」目录 */
function serviceDirs(): string[] {
  const dirs: string[] = []
  const env = process.env['SMX_DANMAKU_DIR']
  if (env) dirs.push(env)
  if (process.resourcesPath) dirs.push(join(process.resourcesPath, 'danmu'))
  // 安装目录下放一份（绿色版手动丢进去也能用）
  dirs.push(join(dirname(process.execPath), 'danmu'))
  dirs.push(join(process.env['ProgramFiles'] ?? 'C:\\Program Files', '本地服务'))
  dirs.push(join(process.env['APPDATA'] ?? '', 'MovieSMX', 'danmu'))
  return dirs.filter((d) => d && existsSync(d))
}

function nodeExe(dir: string): string | null {
  const local = join(dir, '_runtime', 'node', 'node.exe')
  if (existsSync(local)) return local
  if (process.env['SMX_NODE'] && existsSync(process.env['SMX_NODE'])) return process.env['SMX_NODE']
  return null
}

async function alive(timeout = 1200): Promise<boolean> {
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), timeout)
  try {
    const res = await fetch(`${BASE}/api/v2/search/anime?keyword=test`, {
      signal: ctl.signal,
      headers: { Accept: 'application/json' }
    })
    if (!res.ok) return false
    // 光看 200 不够：9321 可能被别的软件占了，那种「在线」是假的
    const body = (await res.json().catch(() => null)) as { success?: unknown } | null
    return Boolean(body && typeof body === 'object' && 'success' in body)
  } catch {
    return false
  } finally {
    clearTimeout(timer)
  }
}

let starting: Promise<boolean> | null = null
/** 起失败后歇一会儿再试：别让每次点播放都白等 20 秒 */
let lastFailAt = 0

/** 保证弹幕服务在线；返回是否可用。失败静默，界面自己显示「无弹幕」。 */
export function ensureDanmakuService(): Promise<boolean> {
  if (starting) return starting
  if (Date.now() - lastFailAt < 15_000) return Promise.resolve(false)
  starting = (async () => {
    if (await alive()) return true
    for (const dir of serviceDirs()) {
      const exe = nodeExe(dir)
      const entry = join(dir, 'danmu-api', 'danmu_api', 'server.js')
      if (!existsSync(entry)) continue
      // 服务开着文件缓存（LOCAL_CACHE_ENABLED=true），目录不预先建好会一直报写盘失败
      try {
        mkdirSync(join(dir, 'danmu-api', '.cache'), { recursive: true })
      } catch {
        /* 没权限就算了，缓存降级成纯内存 */
      }
      // 没带 node 运行时（安装包内置的那种）就用 App 自己的 Electron 当 node 跑
      const useSelf = !exe
      try {
        const child = spawn(useSelf ? process.execPath : (exe as string), [entry], {
          cwd: join(dir, 'danmu-api'),
          windowsHide: true,
          detached: true,
          stdio: 'ignore',
          env: {
            ...process.env,
            ...(useSelf ? { ELECTRON_RUN_AS_NODE: '1' } : {}),
            TOKEN: process.env['DANMU_TOKEN'] ?? '87654321'
          }
        })
        child.unref()
      } catch {
        continue
      }
      for (let i = 0; i < 20; i++) {
        await new Promise((r) => setTimeout(r, 1000))
        if (await alive(800)) return true
      }
    }
    return false
  })()
  // 跑完就放掉，下次点播放还能再试一次（失败的那次由 lastFailAt 节流兜住）
  void starting
    .then((ok) => {
      if (!ok) lastFailAt = Date.now()
    })
    .catch(() => {
      lastFailAt = Date.now()
    })
    .finally(() => {
      starting = null
    })
  return starting
}
