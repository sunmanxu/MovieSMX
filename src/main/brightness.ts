import { app } from 'electron'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { join } from 'node:path'

/**
 * 系统屏幕亮度：常驻调用 build/brightness/smx-brightness.exe。
 * 助手优先 DDC/CI（外接显示器 / 笔记本），不支持时退 WMI；
 * 两个都不支持就告诉渲染层走画面调暗兜底，避免手势完全没反应。
 *
 * 注意：这里管的是显示器硬件亮度（DDC/CI），和 HubSMX 调的是同一块屏幕；
 * 播放器里的「画面亮度」是 CSS 滤镜，只影响本机播放画面，不在这里处理。
 */

export interface DisplayBrightnessState {
  supported: boolean
  value: number
  source: 'system' | 'software'
  error?: string
}

const SET_TIMEOUT_MS = 1200
const GET_TIMEOUT_MS = 900

let proc: ChildProcessWithoutNullStreams | null = null
let initState: DisplayBrightnessState | null = null
let initPromise: Promise<DisplayBrightnessState> | null = null
let lastValue = 100
let pendingSet: number | null = null
let inFlight: 'set' | 'get' | null = null
let commandTimer: NodeJS.Timeout | null = null
let getWaiters: Array<(value: number | null) => void> = []

function helperPath(): string {
  const packed = join(process.resourcesPath ?? '', 'brightness', 'smx-brightness.exe')
  if (app.isPackaged && existsSync(packed)) return packed
  const dev = join(app.getAppPath(), 'build', 'brightness', 'smx-brightness.exe')
  if (existsSync(dev)) return dev
  const cwd = join(process.cwd(), 'build', 'brightness', 'smx-brightness.exe')
  if (existsSync(cwd)) return cwd
  return packed
}

function clearCommandTimer(): void {
  if (commandTimer) {
    clearTimeout(commandTimer)
    commandTimer = null
  }
}

function resolveGetWaiters(value: number | null): void {
  if (!getWaiters.length) return
  const waiters = getWaiters
  getWaiters = []
  for (const resolve of waiters) resolve(value)
}

function finishCommand(value: number | null): void {
  clearCommandTimer()
  const kind = inFlight
  inFlight = null
  if (kind === 'get') resolveGetWaiters(value)
  pumpCommands()
}

function armCommandTimer(ms: number): void {
  clearCommandTimer()
  // 个别显示器 DDC 会卡住：超时后放行下一条，不能把整条滑动拖死
  commandTimer = setTimeout(() => {
    commandTimer = null
    finishCommand(null)
  }, ms)
}

function pumpCommands(): void {
  if (!proc || proc.killed || !initState?.supported || inFlight) return
  // 读取请求优先放行，避免连续调亮度时后台同步的 get 被一直插队
  if (getWaiters.length > 0) {
    startGet()
  } else if (pendingSet !== null) {
    const next = pendingSet
    pendingSet = null
    startSet(next)
  }
}

function startSet(v: number): void {
  if (!proc || proc.killed) {
    finishCommand(null)
    return
  }
  inFlight = 'set'
  armCommandTimer(SET_TIMEOUT_MS)
  try {
    proc.stdin.write(`set ${v}\n`)
  } catch {
    clearCommandTimer()
    inFlight = null
    try {
      proc.kill()
    } catch {
      /* ignore */
    }
    proc = null
    initState = null
    initPromise = null
    resolveGetWaiters(null)
  }
}

function startGet(): void {
  if (!proc || proc.killed) {
    finishCommand(null)
    return
  }
  inFlight = 'get'
  armCommandTimer(GET_TIMEOUT_MS)
  try {
    proc.stdin.write('get\n')
  } catch {
    clearCommandTimer()
    inFlight = null
    try {
      proc.kill()
    } catch {
      /* ignore */
    }
    proc = null
    initState = null
    initPromise = null
    resolveGetWaiters(null)
  }
}

function handleLine(line: string, resolveInit: (s: DisplayBrightnessState) => void): void {
  if (line.startsWith('INIT ok ')) {
    const v = Number(line.slice(8).trim())
    lastValue = Number.isFinite(v) ? Math.min(100, Math.max(0, Math.round(v))) : 100
    initState = { supported: true, value: lastValue, source: 'system' }
    resolveInit(initState)
    return
  }
  if (line.startsWith('INIT err')) {
    const reason = line.slice(8).trim() || 'unsupported'
    initState = { supported: false, value: lastValue, source: 'software', error: reason }
    resolveInit(initState)
    finishCommand(null)
    try {
      proc?.kill()
    } catch {
      /* ignore */
    }
    proc = null
    return
  }
  if (line.startsWith('VAL ')) {
    const v = Number(line.slice(4).trim())
    if (Number.isFinite(v)) lastValue = Math.min(100, Math.max(0, Math.round(v)))
    if (inFlight === 'get') finishCommand(lastValue)
    else if (inFlight === 'set') finishCommand(lastValue)
    return
  }
  if (line.startsWith('ERR')) {
    if (inFlight) finishCommand(null)
  }
}

function ensureHelper(): Promise<DisplayBrightnessState> {
  if (initState) {
    if (!initState.supported) return Promise.resolve(initState)
    if (proc && !proc.killed) return Promise.resolve(initState)
    // 常驻助手意外退出：重新拉起
    initState = null
    initPromise = null
  }
  if (initPromise) return initPromise
  initPromise = new Promise((resolve) => {
    let settled = false
    const finish = (s: DisplayBrightnessState): void => {
      if (settled) return
      settled = true
      resolve(s)
    }
    const exe = helperPath()
    if (!existsSync(exe)) {
      initState = { supported: false, value: lastValue, source: 'software', error: 'helper missing' }
      finish(initState)
      return
    }
    try {
      proc = spawn(exe, [], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
    } catch (e) {
      initState = {
        supported: false,
        value: lastValue,
        source: 'software',
        error: e instanceof Error ? e.message : 'spawn failed'
      }
      finish(initState)
      return
    }
    let buf = ''
    proc.stdout.setEncoding('utf8')
    proc.stdout.on('data', (chunk: string) => {
      buf += chunk
      let idx = buf.indexOf('\n')
      while (idx >= 0) {
        const line = buf.slice(0, idx).trim()
        buf = buf.slice(idx + 1)
        if (line) handleLine(line, finish)
        idx = buf.indexOf('\n')
      }
    })
    proc.stderr.resume()
    proc.on('error', (e) => {
      initState = {
        supported: false,
        value: lastValue,
        source: 'software',
        error: e.message || 'helper error'
      }
      finish(initState)
      proc = null
    })
    proc.on('exit', () => {
      const wasSupported = initState?.supported === true
      clearCommandTimer()
      inFlight = null
      pendingSet = null
      resolveGetWaiters(null)
      proc = null
      if (!initState) {
        initState = { supported: false, value: lastValue, source: 'software', error: 'helper exited' }
        finish(initState)
      } else if (wasSupported) {
        // 运行中意外退出：缓存清掉，下次读取/设置时重新启动助手
        initState = null
        initPromise = null
      }
    })
  })
  return initPromise
}

function requestCurrentValue(): Promise<number | null> {
  return new Promise((resolve) => {
    if (!proc || proc.killed || !initState?.supported) {
      resolve(null)
      return
    }
    getWaiters.push(resolve)
    pumpCommands()
  })
}

export async function getDisplayBrightness(): Promise<DisplayBrightnessState> {
  const st = await ensureHelper()
  if (!st.supported || !proc) return { ...st, value: lastValue }
  // 真正让助手回读硬件亮度；超时或失败才退回缓存值
  const value = await requestCurrentValue()
  return { ...st, value: value ?? lastValue, source: 'system' }
}

export async function setDisplayBrightness(value: number): Promise<DisplayBrightnessState> {
  const v = Math.min(100, Math.max(0, Math.round(Number(value) || 0)))
  const st = await ensureHelper()
  if (!st.supported || !proc) {
    return { supported: false, value: v, source: 'software', error: st.error }
  }
  lastValue = v
  if (inFlight === null && pendingSet === null) startSet(v)
  else pendingSet = v
  return { supported: true, value: v, source: 'system' }
}