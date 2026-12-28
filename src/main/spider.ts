import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, statSync } from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import { join } from 'node:path'
import { app } from 'electron'
import type { RuntimeProbe, Site } from '@shared/types'
import { dataDir } from './store'

/**
 * TVBox Java Spider 运行时。
 *
 * 很多第三方 TVBox 配置不是苹果 CMS 接口，而是 `csp_xxx` 的 Java/DEX 爬虫。
 * 以前 MovieSMX 直接把这类站点丢掉，现在用本机 Java 21 启动一个独立的 ApiServer
 * 小进程（来自 Meow 1.5.9 的后端运行时），把 home/category/search/detail/play
 * 转成 MovieSMX 熟悉的 JSON 结构。
 *
 * 每个订阅配置按需启动一个进程，最多同时占几个 9979-9999 端口；没人用时进程会一直
 * 留着复用，软件退出统一清理。
 */

export interface SpiderRuntimeInfo {
  dir: string
  jar: string
  dex2jar: string
  ok: boolean
  error?: string
}

function runtimeDir(): string {
  return app.isPackaged ? join(process.resourcesPath, 'spider-runtime') : join(app.getAppPath(), 'build', 'spider-runtime')
}

export function spiderRuntimeInfo(): SpiderRuntimeInfo {
  const dir = runtimeDir()
  const jar = join(dir, 'apiserver.jar')
  const dex2jar = join(dir, 'tools', 'dex2jar')
  const ok = existsSync(jar) && existsSync(dex2jar)
  return { dir, jar, dex2jar, ok, ...(ok ? {} : { error: '缺少 Java Spider 运行时文件（build/spider-runtime）' }) }
}

/* --------------------------------------------------------------- Java 探测 */

export interface JavaInfo {
  path: string
  version: string
  major: number
}

let javaCache: { at: number; info: JavaInfo | null; error?: string } | null = null

function javaExeName(): string {
  return process.platform === 'win32' ? 'java.exe' : 'java'
}

function checkJava(exe: string): JavaInfo | null {
  if (!exe || !existsSync(exe)) return null
  try {
    const r = spawnSync(exe, ['-version'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 6000
    })
    const text = `${r.stdout ?? ''}\n${r.stderr ?? ''}`
    const m = /version\s+"([^"]+)"/i.exec(text)
    const version = m?.[1] ?? ''
    if (!version) return null
    let major = parseInt(version.split(/[._-]/)[0] || '0', 10)
    if (major === 1) major = parseInt(version.split(/[._-]/)[1] || '0', 10)
    return { path: exe, version, major }
  } catch {
    return null
  }
}

function addJavaCandidate(set: Set<string>, exe: string): void {
  const clean = exe.trim().replace(/^"|"$/g, '')
  if (!clean) return
  if (existsSync(clean)) set.add(clean)
}

function javaCandidates(): string[] {
  const out = new Set<string>()
  const exeName = javaExeName()
  // 1. JAVA_HOME
  for (const home of [process.env.JAVA_HOME, process.env.JDK_HOME]) {
    if (home) addJavaCandidate(out, join(home.replace(/^"|"$/g, ''), 'bin', exeName))
  }
  // 2. PATH 里的 java（Windows 用 where，其它平台用 which）
  try {
    const finder = process.platform === 'win32' ? 'where.exe' : 'which'
    const r = spawnSync(finder, process.platform === 'win32' ? [exeName] : ['-a', 'java'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 5000
    })
    for (const line of String(r.stdout ?? '').split(/\r?\n/)) addJavaCandidate(out, line)
  } catch {
    /* ignore */
  }
  // 3. 常见 JDK 21 安装位置（只扫一层子目录，不递归整个磁盘）
  const roots =
    process.platform === 'win32'
      ? [
          'C:\\Program Files\\Java',
          'C:\\Program Files\\Eclipse Adoptium',
          'C:\\Program Files\\Microsoft',
          'C:\\Program Files\\Zulu',
          'C:\\Program Files\\BellSoft',
          'C:\\Program Files\\Amazon Corretto',
          'D:\\Program Files\\Java',
          'E:\\AI相关\\工具',
          'E:\\Program Files',
          'D:\\Program Files'
        ]
      : ['/usr/lib/jvm', '/opt']
  for (const root of roots) {
    if (!existsSync(root)) continue
    addJavaCandidate(out, join(root, 'bin', exeName))
    try {
      for (const ent of readdirSync(root, { withFileTypes: true })) {
        if (!ent.isDirectory()) continue
        addJavaCandidate(out, join(root, ent.name, 'bin', exeName))
      }
    } catch {
      /* ignore */
    }
  }
  return [...out]
}

function detectJava(force = false): { info: JavaInfo | null; error?: string } {
  if (!force && javaCache && Date.now() - javaCache.at < 60_000) return javaCache
  let best: JavaInfo | null = null
  let highest: JavaInfo | null = null
  const all: JavaInfo[] = []
  for (const exe of javaCandidates()) {
    const info = checkJava(exe)
    if (!info) continue
    all.push(info)
    if (!highest || info.major > highest.major) highest = info
    if (info.major >= 21) {
      // 优先 21，其次更高的可用版本
      if (!best || (best.major !== 21 && info.major === 21)) best = info
    }
  }
  const picked = best ?? null
  let error: string | undefined
  if (!picked) {
    if (all.length) {
      error = `检测到 Java ${highest?.version || ''}，但 Spider 运行时需要 Java 21 或更高版本`
    } else {
      error = '未检测到 Java 21：请安装 JDK 21 并加入 PATH，或设置 JAVA_HOME'
    }
  }
  javaCache = { at: Date.now(), info: picked, error }
  return javaCache
}

export function getJavaInfo(force = false): JavaInfo | null {
  return detectJava(force).info
}

export function javaStatus(force = false): RuntimeProbe['java'] {
  const got = detectJava(force)
  if (got.info) return { ok: true, path: got.info.path, version: got.info.version }
  return { ok: false, error: got.error || '未检测到 Java 21' }
}

export function spiderStatus(force = false): RuntimeProbe['spider'] {
  const rt = spiderRuntimeInfo()
  if (!rt.ok) return { ok: false, error: rt.error }
  const java = javaStatus(force)
  if (!java.ok) return { ok: false, error: java.error }
  return { ok: true }
}

export function getRuntimeProbe(force = false): RuntimeProbe {
  return { java: javaStatus(force), spider: spiderStatus(force) }
}

/* ------------------------------------------------------------- 站点运行配置 */

export interface SpiderPeerSite {
  key: string
  name: string
  api: string
  type: number
  ext?: unknown
  jar?: string
}

let peerResolver: ((site: Site) => Site[]) | null = null

/** service 启动时注册：返回同一个订阅里所有 jar 站点，ApiServer 需要完整清单才能初始化 spider */
export function setSpiderPeerResolver(fn: (site: Site) => Site[]): void {
  peerResolver = fn
}

function hashText(s: string): string {
  return createHash('sha256').update(s).digest('hex').slice(0, 20)
}

/** 保留 `;md5;xxx` 后缀，把 URL/相对路径补成绝对地址 */
export function absoluteRuntimeUrl(value: string | undefined, base: string): string {
  const raw = String(value ?? '').trim()
  if (!raw) return ''
  const m = /^(.*?)(;md5;.*)?$/i.exec(raw)
  const spec = (m?.[1] ?? raw).trim()
  const suffix = m?.[2] ?? ''
  if (/^(https?:|file:)/i.test(spec)) return spec + suffix
  if (!spec) return ''
  if (/^[A-Za-z]:[\\/]/.test(spec) || spec.startsWith('/')) {
    const norm = spec.replace(/\\/g, '/')
    const uri = /^[A-Za-z]:/.test(norm) ? `file:///${encodeURI(norm)}` : `file://${encodeURI(norm)}`
    return uri + suffix
  }
  try {
    if (/^https?:\/\//i.test(base)) return new URL(spec, base).toString() + suffix
    if (base && existsSync(base)) {
      // 本地配置文件：相对路径按配置所在目录解析
      const dir = base.replace(/[\\/][^\\/]*$/, '')
      const local = join(dir, spec).replace(/\\/g, '/')
      return `file:///${encodeURI(local)}${suffix}`
    }
    if (!/^(\.\.?\/|\/)/.test(spec)) return spec + suffix
    if (/^https?:\/\//i.test(base)) return new URL(spec, base).toString() + suffix
  } catch {
    /* ignore */
  }
  return raw
}

function parseExt(value: string | undefined): unknown {
  if (value === undefined) return undefined
  const text = value.trim()
  if (/^[{[]/.test(text)) {
    try {
      return JSON.parse(text) as unknown
    } catch {
      return value
    }
  }
  return value
}

function buildRuntimeConfig(site: Site): {
  id: string
  signature: string
  config: { spider: string; sites: SpiderPeerSite[] }
  runtimeKey: string
} {
  const peers = (peerResolver?.(site) ?? [site]).filter((p) => p.kind === 'jar')
  if (!peers.length) peers.push(site)
  const base = site.configUrl || ''
  const rootSpider =
    absoluteRuntimeUrl(site.spider || peers.find((p) => p.spider)?.spider || site.jar || '', base) || ''
  const runtimeSites: SpiderPeerSite[] = []
  const seen = new Set<string>()
  for (const p of peers) {
    const key = String(p.runtimeKey || p.id || '').trim()
    if (!key || seen.has(key)) continue
    seen.add(key)
    const item: SpiderPeerSite = {
      key,
      name: p.name || key,
      api: p.api,
      type: 3
    }
    const ext = parseExt(p.ext)
    if (ext !== undefined) item.ext = ext
    if (p.jar) {
      const jar = absoluteRuntimeUrl(p.jar, p.configUrl || base)
      if (jar) item.jar = jar
    }
    runtimeSites.push(item)
  }
  const config = { spider: rootSpider || absoluteRuntimeUrl(site.jar || '', base), sites: runtimeSites }
  const signature = hashText(JSON.stringify(config))
  const id = hashText(`${site.configUrl || site.id}|${site.spider || site.jar || ''}`)
  const runtimeKey = String(site.runtimeKey || site.id || '').trim() || site.api.replace(/^csp_/i, '')
  return { id, signature, config, runtimeKey }
}

/* ------------------------------------------------------------- ApiServer */

interface SpiderEntry {
  id: string
  signature: string
  port: number
  child?: ChildProcess
  exited: boolean
  sites: { key?: string; name?: string; api?: string }[]
  ready: Promise<SpiderEntry>
}

const entries = new Map<string, SpiderEntry>()
const reservedPorts = new Set<number>()
let portReservation = Promise.resolve()
let stopping = false

function jsonRequest(port: number, route: string, body?: unknown, timeout = 120000): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const bytes = body === undefined ? null : Buffer.from(JSON.stringify(body))
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path: route,
        method: bytes ? 'POST' : 'GET',
        headers: bytes
          ? { 'Content-Type': 'application/json', 'Content-Length': String(bytes.length) }
          : {}
      },
      (res) => {
        const chunks: Buffer[] = []
        let size = 0
        res.on('data', (chunk: Buffer) => {
          size += chunk.length
          if (size > 16 * 1024 * 1024) {
            req.destroy(new Error('爬虫响应超过 16MB'))
          } else {
            chunks.push(chunk)
          }
        })
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8')
          let result: Record<string, unknown>
          try {
            result = JSON.parse(text) as Record<string, unknown>
          } catch {
            reject(new Error(`爬虫接口返回的不是 JSON（HTTP ${res.statusCode}）`))
            return
          }
          if ((res.statusCode ?? 200) >= 400 || result.code === -1 || result.code === '-1') {
            reject(new Error(String(result.msg || result.message || `爬虫接口 HTTP ${res.statusCode}`)))
            return
          }
          resolve(result)
        })
        res.on('error', reject)
      }
    )
    req.setTimeout(timeout, () => req.destroy(new Error('爬虫请求超时')))
    req.on('error', reject)
    req.end(bytes ?? undefined)
  })
}

function portAvailable(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = net.createServer()
    server.once('error', () => resolve(false))
    server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)))
  })
}

function reservePort(): Promise<number> {
  const next = portReservation.then(async () => {
    for (let port = 9979; port <= 9999; port++) {
      if (reservedPorts.has(port)) continue
      if (await portAvailable(port)) {
        reservedPorts.add(port)
        return port
      }
    }
    throw new Error('本机 9979 至 9999 端口均被占用，无法启动 Java 爬虫')
  })
  portReservation = next.then(
    () => undefined,
    () => undefined
  )
  return next
}

function isCmsOk(payload: Record<string, unknown>): boolean {
  const code = payload.code
  if (code === undefined || code === null || code === '') return true
  const s = String(code).toLowerCase()
  return s === '1' || s === 'true' || s === 'ok' || s === 'success' || s === '200'
}

async function startEntry(
  id: string,
  signature: string,
  config: { spider: string; sites: SpiderPeerSite[] }
): Promise<SpiderEntry> {
  if (stopping) throw new Error('软件正在退出')
  const rt = spiderRuntimeInfo()
  if (!rt.ok) throw new Error(rt.error || 'Java Spider 运行时尚未安装')
  const java = getJavaInfo(true)
  if (!java) throw new Error(detectJava(true).error || '未检测到 Java 21')

  const dir = join(dataDir(), 'runtime', 'spider', id)
  mkdirSync(dir, { recursive: true })
  const configFile = join(dir, 'config.sites.json')
  try {
    // 直接写文件，动作和 TVBox 的 ConfigFile 保持兼容
    const fs = await import('node:fs')
    fs.writeFileSync(configFile, JSON.stringify(config), 'utf8')
  } catch (err) {
    throw new Error(`写入爬虫配置失败：${(err as Error).message}`)
  }

  const port = await reservePort()
  const logFile = join(dir, 'runtime.log')
  const logFd = openSync(logFile, 'a')
  let child: ChildProcess
  try {
    child = spawn(
      java.path,
      [
        '-Xms32m',
        '-Xmx384m',
        '-Dfile.encoding=UTF-8',
        '-XX:+UnlockDiagnosticVMOptions',
        '-XX:-BytecodeVerificationRemote',
        '-cp',
        rt.jar,
        'ApiServer',
        `--port=${port}`,
        `--data-dir=${dir}`
      ],
      {
        cwd: rt.dir,
        windowsHide: true,
        stdio: ['ignore', logFd, logFd],
        env: {
          ...process.env,
          MEOW_BIND: '127.0.0.1',
          MEOW_PORT: String(port),
          MEOW_DEX2JAR: rt.dex2jar
        }
      }
    )
  } finally {
    closeSync(logFd)
  }

  const entry: SpiderEntry = {
    id,
    signature,
    port,
    child,
    exited: false,
    sites: [],
    ready: Promise.resolve(null as unknown as SpiderEntry)
  }
  let failure: Error | null = null
  child.once('error', (err) => {
    failure = new Error(`无法启动 Java 爬虫：${err.message}，请确认已安装 Java 21`)
  })
  child.once('exit', (code, signal) => {
    failure = new Error(`Java 爬虫已退出（${signal || code}），请查看 runtime.log`)
    entry.exited = true
    reservedPorts.delete(port)
  })

  entry.ready = (async (): Promise<SpiderEntry> => {
    const until = Date.now() + 150_000
    while (Date.now() < until) {
      if (failure) throw failure
      if (stopping) throw new Error('软件正在退出')
      if (entry.exited) throw failure || new Error('Java 爬虫已退出')
      try {
        const health = await jsonRequest(port, '/api/health', undefined, 1500)
        if (health.ok === true) {
          const response = await jsonRequest(port, '/api/sites?includePending=1', undefined, 5000)
          const list = Array.isArray(response) ? response : (response.sites as unknown[] | undefined) || []
          entry.sites = list as { key?: string; name?: string; api?: string }[]
          return entry
        }
      } catch {
        /* 还没起来，继续等 */
      }
      await new Promise((resolve) => setTimeout(resolve, 400))
    }
    try {
      child.kill()
    } catch {
      /* ignore */
    }
    reservedPorts.delete(port)
    throw new Error('爬虫初始化超时（Java 首次转换 DEX/JAR 可能较慢，请稍后重试或查看 runtime.log）')
  })()

  entry.ready.catch(() => {
    try {
      child.kill()
    } catch {
      /* ignore */
    }
    reservedPorts.delete(port)
    if (entries.get(id) === entry) entries.delete(id)
  })
  return entry
}

async function getEntry(
  id: string,
  signature: string,
  config: { spider: string; sites: SpiderPeerSite[] }
): Promise<SpiderEntry> {
  const existing = entries.get(id)
  if (existing && existing.signature === signature && !existing.exited) return existing.ready
  if (existing) {
    try {
      existing.child?.kill()
    } catch {
      /* ignore */
    }
    reservedPorts.delete(existing.port)
    entries.delete(id)
  }
  const created: SpiderEntry = {
    id,
    signature,
    port: 0,
    exited: false,
    sites: [],
    ready: Promise.resolve(null as unknown as SpiderEntry)
  }
  entries.set(id, created)
  const starting = startEntry(id, signature, config)
    .then((entry) => {
      if (entries.get(id) === created) entries.set(id, entry)
      return entry
    })
    .catch((err) => {
      if (entries.get(id) === created) entries.delete(id)
      throw err
    })
  created.ready = starting
  return starting
}

export async function spiderRequest(
  site: Site,
  action: 'home' | 'category' | 'search' | 'detail' | 'play',
  body: Record<string, unknown> = {}
): Promise<Record<string, unknown>> {
  if (site.kind !== 'jar') throw new Error('不是 Java Spider 站点')
  const built = buildRuntimeConfig(site)
  const entry = await getEntry(built.id, built.signature, built.config)
  const runtimeSite =
    entry.sites.find((s) => s.key === built.runtimeKey) ||
    entry.sites.find((s) => s.api === site.api && s.name === site.name) ||
    entry.sites.find((s) => s.api === site.api)
  const key = runtimeSite?.key || built.runtimeKey || site.api.replace(/^csp_/i, '')
  const result = await jsonRequest(entry.port, `/api/${encodeURIComponent(key)}/${action}`, body)
  if (!isCmsOk(result)) {
    // 某些接口 HTTP 200 但 code=0，jsonRequest 没拦，这里补一层
    const code = result.code
    if (code !== undefined && code !== null && code !== '') {
      throw new Error(String(result.msg || result.message || `爬虫返回异常（code ${String(code)}）`))
    }
  }
  if (action === 'play' && typeof result.url === 'string' && result.url) {
    let headers = (result.header ?? result.headers) as unknown
    if (typeof headers === 'string') {
      try {
        headers = JSON.parse(headers) as unknown
      } catch {
        headers = undefined
      }
    }
    if (headers && typeof headers === 'object' && !Array.isArray(headers)) {
      const h = headers as Record<string, string>
      // 只带 User-Agent 时没必要走 Java 代理：不少 CDN 会拦 Java 的 TLS/连接指纹，
      // 直接交给 Chromium 的播放器请求反而更稳。只有 Referer/Cookie/自定义头才需要代理。
      const needsProxy = Object.entries(h).some(
        ([k, v]) => v && String(v).trim() && !/^user-agent$/i.test(k)
      )
      if (needsProxy && Object.keys(h).length && /^https?:\/\//i.test(result.url) && !Number(result.parse)) {
        const referer = h.Referer || h.referer || ''
        const ua = h['User-Agent'] || h['user-agent'] || ''
        result.url =
          `http://127.0.0.1:${entry.port}/api/proxy/stream` +
          `?url=${encodeURIComponent(result.url)}` +
          `&headers=${encodeURIComponent(JSON.stringify(h))}` +
          `&referer=${encodeURIComponent(referer)}` +
          `&ua=${encodeURIComponent(ua)}`
      }
    }
  }
  return result
}

export function stopSpiderRuntimes(): void {
  stopping = true
  for (const entry of entries.values()) {
    try {
      entry.child?.kill()
    } catch {
      /* ignore */
    }
    reservedPorts.delete(entry.port)
  }
  entries.clear()
}

/** 给健壮性检查用：ApiServer 目录存在且能读到 jar */
export function spiderFilesReady(): boolean {
  try {
    const rt = spiderRuntimeInfo()
    return rt.ok && statSync(rt.jar).isFile()
  } catch {
    return false
  }
}