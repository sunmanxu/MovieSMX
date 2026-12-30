import { net, protocol } from 'electron'
import {
  createCipheriv,
  createHash,
  createHmac,
  randomBytes,
  randomUUID
} from 'node:crypto'
import { extname } from 'node:path'
import qrcode from 'qrcode-generator'
import type {
  PanBrowseResult,
  PanEntry,
  PanAccount,
  PanProvider,
  PanQrPoll,
  PanQrStart
} from '@shared/types'
import { JsonFile } from './store'
import { isVideoFile } from './local'
import { openSecret, sealSecret } from './secrets'

/**
 * 网盘直连（百度网盘）：
 * - 扫码登录沿用百度网页版 Passport，拿到 BDUSS/STOKEN 等 Cookie 后调 pan.baidu.com 网页接口
 * - 登录 Cookie 用系统密钥环加密存进 data/pan.json，只留在本机
 * - 网盘目录 /api/list，播放直链 /api/filemetas，统一经 mxpan:// 代理并带 Range 与 Cookie
 */

type CookieJar = Record<string, string>

interface PanStoredAccount {
  provider?: PanProvider
  cookieSealed?: string
  userName?: string
  avatar?: string
  uk?: string
  bdstoken?: string
  quotaUsed?: number
  quotaTotal?: number
  updatedAt?: number
}

interface PanStored {
  /* 旧版只存百度一个账号，保留顶层字段做兼容迁移 */
  provider?: PanProvider
  cookieSealed?: string
  userName?: string
  avatar?: string
  uk?: string
  bdstoken?: string
  quotaUsed?: number
  quotaTotal?: number
  updatedAt?: number
  accounts?: Partial<Record<PanProvider, PanStoredAccount>>
  quarkDevice?: { ut: string; guid: string; name: string }
}

interface QrSession {
  provider: PanProvider
  createdAt: number
  /* 百度 */
  gid?: string
  sign?: string
  jar?: CookieJar
  /* 夸克 / 115 / 阿里云盘 */
  uid?: string
  time?: number
  qrToken?: string
  /* 阿里云盘 */
  aliData?: Record<string, string>
}

const SCHEME = 'mxpan'
const APP_ID = '250528'
const UA_WEB =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const UA_MEDIA = 'pan.baidu.com'
const UA_APP =
  'netdisk;13.15.4;piano;android-android;16;JSbridge4.4.0;jointBridge;1.1.0;'
const APP_VERSION = '13.15.4'
const UA_NETDISK =
  'netdisk;12.24.6;piano;android-android;16;JSbridge4.4.0;jointBridge;1.1.0'
const store = new JsonFile<PanStored>('pan.json', {})
const qrSessions = new Map<string, QrSession>()
const dlinkCache = new Map<string, { url: string; at: number }>()
const quarkDlinkCache = new Map<string, { url: string; at: number }>()
const p115DlinkCache = new Map<string, { url: string; at: number }>()
const aliyunDlinkCache = new Map<string, { url: string; at: number }>()
const dirIdCache = new Map<string, string>()
let cachedBdstoken = ''

function asProvider(v: unknown): PanProvider {
  return v === 'quark' || v === '115' || v === 'aliyun' ? v : 'baidu'
}

function providerLabel(provider: PanProvider): string {
  if (provider === 'quark') return '夸克网盘'
  if (provider === '115') return '115 网盘'
  if (provider === 'aliyun') return '阿里云盘'
  return '百度网盘'
}

function legacyBaiduAccount(cur: PanStored): PanStoredAccount {
  return {
    provider: 'baidu',
    cookieSealed: cur.cookieSealed,
    userName: cur.userName,
    avatar: cur.avatar,
    uk: cur.uk,
    bdstoken: cur.bdstoken,
    quotaUsed: cur.quotaUsed,
    quotaTotal: cur.quotaTotal,
    updatedAt: cur.updatedAt
  }
}

function accountRecord(provider: PanProvider = 'baidu'): PanStoredAccount {
  const cur = store.get()
  const saved = cur.accounts?.[provider]
  if (saved) return saved
  if (provider === 'baidu') return legacyBaiduAccount(cur)
  return { provider }
}

function patchAccount(provider: PanProvider, patch: Partial<PanStoredAccount>): void {
  store.update((cur) => {
    const accounts = { ...(cur.accounts ?? {}) }
    const base = accounts[provider] ?? (provider === 'baidu' ? legacyBaiduAccount(cur) : { provider })
    accounts[provider] = { ...base, ...patch, provider, updatedAt: Date.now() }
    return { ...cur, accounts }
  })
}

function loadJar(provider: PanProvider = 'baidu'): CookieJar {
  try {
    const raw = openSecret(accountRecord(provider).cookieSealed ?? '')
    if (!raw) return {}
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object') return {}
    const out: CookieJar = {}
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof k === 'string' && typeof v === 'string' && k) out[k] = v
    }
    return out
  } catch {
    return {}
  }
}

function saveJar(provider: PanProvider, jar: CookieJar): void {
  patchAccount(provider, { cookieSealed: sealSecret(JSON.stringify(jar)) })
}

function cookieHeader(jar: CookieJar): string {
  return Object.entries(jar)
    .filter(([k, v]) => k && v)
    .map(([k, v]) => `${k}=${v}`)
    .join('; ')
}

function splitSetCookieHeader(raw: string): string[] {
  if (!raw) return []
  // Expires 里的逗号不能当分隔符；只在“逗号 + cookie 名=”处切
  return raw.split(/,(?=\s*[A-Za-z0-9_\-]+=)/).map((s) => s.trim())
}

function absorbCookies(res: Response, jar: CookieJar): void {
  const headers = res.headers as unknown as { getSetCookie?: () => string[] }
  let list: string[] = []
  try {
    if (typeof headers.getSetCookie === 'function') list = headers.getSetCookie()
  } catch {
    list = []
  }
  if (!list.length) {
    const raw = res.headers.get('set-cookie') ?? ''
    list = splitSetCookieHeader(raw)
  }
  for (const item of list) {
    const first = item.split(';')[0]?.trim() ?? ''
    const eq = first.indexOf('=')
    if (eq <= 0) continue
    const name = first.slice(0, eq).trim()
    const value = first.slice(eq + 1).trim()
    if (name) jar[name] = value
  }
}

function parseJsonLoose(text: string): Record<string, unknown> {
  const raw = text.trim()
  if (!raw) return {}
  let body = raw
  if (!body.startsWith('{') && !body.startsWith('[')) {
    const start = body.indexOf('{')
    const end = body.lastIndexOf('}')
    if (start >= 0 && end > start) body = body.slice(start, end + 1)
  }
  try {
    const parsed = JSON.parse(body) as unknown
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {}
  } catch {
    return {}
  }
}

function num(v: unknown): number | undefined {
  const n = Number(v)
  return Number.isFinite(n) ? n : undefined
}

function decodeMaybe(raw: string): string {
  if (!raw) return ''
  if (!raw.includes('%')) return raw
  try {
    return decodeURIComponent(raw)
  } catch {
    return raw
  }
}

function md5Hex(text: string): string {
  return createHash('md5').update(text).digest('hex')
}

interface BaiduFetchOptions {
  method?: string
  headers?: Record<string, string>
  jar?: CookieJar
  body?: string
  timeout?: number
  redirect?: 'follow' | 'manual' | 'error'
  ua?: string
}

async function fetchBaidu(
  url: string,
  opts: BaiduFetchOptions = {}
): Promise<{ res: Response; text: string }> {
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), opts.timeout ?? 15000)
  const headers: Record<string, string> = {
    'User-Agent': opts.ua ?? UA_WEB,
    Accept: 'application/json, text/plain, */*',
    ...(opts.headers ?? {})
  }
  if (opts.jar) {
    const ck = cookieHeader(opts.jar)
    if (ck) headers.Cookie = ck
  }
  try {
    const res = await fetch(url, {
      method: opts.method ?? 'GET',
      headers,
      body: opts.body,
      redirect: opts.redirect ?? 'follow',
      signal: ac.signal
    })
    if (opts.jar) absorbCookies(res, opts.jar)
    const text = await res.text()
    return { res, text }
  } finally {
    clearTimeout(timer)
  }
}

async function followWithCookies(
  url: string,
  jar: CookieJar,
  headers: Record<string, string>,
  timeout = 15000
): Promise<void> {
  let current = url
  for (let hop = 0; hop < 6; hop += 1) {
    const ac = new AbortController()
    const timer = setTimeout(() => ac.abort(), timeout)
    try {
      const reqHeaders: Record<string, string> = { 'User-Agent': UA_WEB, ...headers }
      const ck = cookieHeader(jar)
      if (ck) reqHeaders.Cookie = ck
      const res = await fetch(current, {
        headers: reqHeaders,
        redirect: 'manual',
        signal: ac.signal
      })
      absorbCookies(res, jar)
      const location = res.headers.get('location')
      try {
        await res.body?.cancel()
      } catch {
        /* ignore */
      }
      if (res.status >= 300 && res.status < 400 && location) {
        current = new URL(location, current).toString()
        continue
      }
      break
    } catch {
      break
    } finally {
      clearTimeout(timer)
    }
  }
}

function genGid(): string {
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0
    const v = c === 'x' ? r : (r & 0x3) | 0x8
    return v.toString(16).toUpperCase()
  })
}

function clearAuth(provider: PanProvider = 'baidu'): void {
  for (const [k, v] of qrSessions) {
    if (v.provider === provider) qrSessions.delete(k)
  }
  for (const k of [...dirIdCache.keys()]) {
    if (k.startsWith(`${provider}:`)) dirIdCache.delete(k)
  }
  if (provider === 'baidu') {
    dlinkCache.clear()
    cachedBdstoken = ''
  } else if (provider === 'quark') {
    quarkDlinkCache.clear()
  } else if (provider === '115') {
    p115DlinkCache.clear()
  } else {
    aliyunDlinkCache.clear()
  }
  store.update((cur) => {
    const accounts = { ...(cur.accounts ?? {}) }
    accounts[provider] = { provider, updatedAt: Date.now() }
    if (provider !== 'baidu') return { ...cur, accounts }
    const next = { ...cur, accounts }
    delete next.cookieSealed
    delete next.userName
    delete next.avatar
    delete next.uk
    delete next.bdstoken
    delete next.quotaUsed
    delete next.quotaTotal
    return next
  })
}

function accountFromStore(provider: PanProvider = 'baidu'): PanAccount {
  const cur = accountRecord(provider)
  return {
    loggedIn: true,
    provider,
    userName: cur.userName || (provider === 'baidu' ? '百度网盘用户' : providerLabel(provider)),
    avatar: cur.avatar,
    uk: cur.uk,
    quotaUsed: cur.quotaUsed,
    quotaTotal: cur.quotaTotal
  }
}

async function fetchQuota(jar: CookieJar): Promise<{ used?: number; total?: number }> {
  const urls = [
    {
      url: `https://yun.baidu.com/api/quota?clienttype=0&app_id=${APP_ID}&web=1&channel=chunlei&version=${Date.now()}`,
      ua: UA_NETDISK,
      referer: 'https://yun.baidu.com/disk/main'
    },
    {
      url: `https://pan.baidu.com/api/quota?clienttype=0&app_id=${APP_ID}&web=1&channel=chunlei`,
      ua: UA_WEB,
      referer: 'https://pan.baidu.com/disk/home'
    }
  ]
  for (const item of urls) {
    try {
      const { text } = await fetchBaidu(item.url, {
        jar,
        ua: item.ua,
        headers: { Referer: item.referer, 'X-Requested-With': 'XMLHttpRequest' },
        timeout: 6000
      })
      const data = parseJsonLoose(text)
      if (num(data.errno) !== 0) continue
      const used = num(data.used) ?? num(data.quota)
      const total = num(data.total) ?? num(data.quota_total)
      if (used !== undefined && total !== undefined) return { used, total }
    } catch {
      /* 容量只是展示项，拿不到不影响使用 */
    }
  }
  return {}
}

async function refreshAccountInfo(): Promise<PanAccount> {
  const jar = loadJar('baidu')
  if (!jar.BDUSS) return { loggedIn: false }
  let info: Record<string, unknown> | null = null
  let authExpired = false
  try {
    const fields = encodeURIComponent(JSON.stringify(['bdstoken', 'username', 'uk']))
    const url = `https://pan.baidu.com/api/gettemplatevariable?clienttype=0&app_id=${APP_ID}&web=1&fields=${fields}`
    const { text } = await fetchBaidu(url, {
      jar,
      headers: { Referer: 'https://pan.baidu.com/disk/home' },
      timeout: 12000
    })
    const data = parseJsonLoose(text)
    const errno = num(data.errno)
    if (errno === 0) {
      const result = data.result
      if (result && typeof result === 'object' && !Array.isArray(result)) {
        info = result as Record<string, unknown>
      }
    } else if (errno === -6) {
      authExpired = true
    }
  } catch {
    /* 网络波动先按本地登录态处理 */
  }
  if (authExpired) {
    clearAuth('baidu')
    return { loggedIn: false }
  }
  if (!info) return accountFromStore('baidu')
  const prev = accountRecord('baidu')
  const userName =
    decodeMaybe(String(info.username ?? info.uname ?? '').trim()) || prev.userName || '百度网盘用户'
  const bdstoken = String(info.bdstoken ?? '').trim()
  const uk = String(info.uk ?? info.uid ?? '').trim()
  const avatar = String(info.avatar ?? info.avatar_url ?? '').trim()
  if (bdstoken) cachedBdstoken = bdstoken
  let quota: { used?: number; total?: number } = {
    used: prev.quotaUsed,
    total: prev.quotaTotal
  }
  const fresh = await fetchQuota(jar)
  if (fresh.used !== undefined && fresh.total !== undefined) quota = fresh
  patchAccount('baidu', {
    userName,
    avatar: avatar || prev.avatar,
    uk: uk || prev.uk,
    bdstoken: bdstoken || prev.bdstoken,
    quotaUsed: quota.used,
    quotaTotal: quota.total
  })
  return {
    loggedIn: true,
    provider: 'baidu',
    userName,
    avatar: avatar || prev.avatar,
    uk: uk || prev.uk,
    quotaUsed: quota.used,
    quotaTotal: quota.total
  }
}

async function baiduStatus(): Promise<PanAccount> {
  const jar = loadJar('baidu')
  const cur = accountRecord('baidu')
  if (!jar.BDUSS) return { loggedIn: false }
  if (!cur.userName || !cur.bdstoken) return refreshAccountInfo()
  return accountFromStore('baidu')
}

async function baiduQrStart(): Promise<PanQrStart> {
  const now = Date.now()
  for (const [k, v] of qrSessions) {
    if (now - v.createdAt > 8 * 60 * 1000) qrSessions.delete(k)
  }
  while (qrSessions.size > 24) {
    const first = qrSessions.keys().next().value as string | undefined
    if (!first) break
    qrSessions.delete(first)
  }
  try {
    const gid = genGid()
    const jar: CookieJar = {}
    const ts = Date.now()
    const url =
      `https://passport.baidu.com/v2/api/getqrcode?lp=pc&qrloginfrom=pc&gid=${encodeURIComponent(gid)}` +
      `&apiver=v3&tt=${ts}&tpl=netdisk&_=${ts}`
    const { text } = await fetchBaidu(url, {
      jar,
      headers: { Referer: 'https://pan.baidu.com/' },
      timeout: 12000
    })
    const data = parseJsonLoose(text)
    const sign = String(data.sign ?? '').trim()
    const rawImg = String(data.imgurl ?? '').trim()
    if (num(data.errno) !== 0 || !sign || !rawImg) {
      return { ok: false, error: '生成百度网盘登录二维码失败' }
    }
    const imgUrl = /^https?:\/\//i.test(rawImg)
      ? rawImg
      : `https://${rawImg.replace(/^\/+/, '')}`
    let qr = ''
    try {
      const ac = new AbortController()
      const timer = setTimeout(() => ac.abort(), 10000)
      try {
        const ir = await fetch(imgUrl, {
          headers: {
            'User-Agent': UA_WEB,
            Referer: 'https://pan.baidu.com/',
            Cookie: cookieHeader(jar)
          },
          signal: ac.signal
        })
        if (ir.ok) {
          const buf = Buffer.from(await ir.arrayBuffer())
          if (buf.length) {
            const type = ir.headers.get('content-type') || 'image/png'
            qr = `data:${type};base64,${buf.toString('base64')}`
          }
        }
      } finally {
        clearTimeout(timer)
      }
    } catch {
      qr = ''
    }
    const token = `qr${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`
    qrSessions.set(token, { provider: 'baidu', gid, sign, jar, createdAt: now })
    return { ok: true, token, qr: qr || imgUrl }
  } catch (e) {
    return { ok: false, error: (e as Error)?.message || '网络异常，无法获取二维码' }
  }
}

async function exchangeBduss(session: QrSession, bduss: string): Promise<boolean> {
  const jar = session.jar ?? (session.jar = {})
  const now = Date.now()
  const url =
    `https://passport.baidu.com/v3/login/main/qrbdusslogin?v=${now}` +
    `&bduss=${encodeURIComponent(bduss)}` +
    `&u=${encodeURIComponent('https://pan.baidu.com/disk/home')}` +
    `&loginVersion=v4&qrcode=1&tpl=netdisk&apiver=v3` +
    `&tt=${now}&traceid=&time=${Math.floor(now / 1000)}&alg=v3`
  try {
    await fetchBaidu(url, {
      jar: session.jar,
      headers: { Referer: 'https://passport.baidu.com/' },
      redirect: 'manual',
      timeout: 15000
    })
  } catch {
    /* 即使响应体读取失败，Set-Cookie 可能已经收进来了 */
  }
  if (!jar.BDUSS) jar.BDUSS = bduss
  if (!jar.BDUSS) return false
  // 进一次网盘首页，让 pan.baidu.com 域把 STOKEN 等登录 Cookie 补齐
  try {
    await followWithCookies('https://pan.baidu.com/disk/home', jar, { Referer: 'https://pan.baidu.com/' })
  } catch {
    /* 首页偶尔重定向/超时，不影响后续用会话校验 */
  }
  cachedBdstoken = ''
  saveJar('baidu', jar)
  const acct = await refreshAccountInfo()
  if (!acct.loggedIn) return false
  return true
}

async function baiduQrPoll(token: string): Promise<PanQrPoll> {
  const key = String(token ?? '').trim()
  const session = qrSessions.get(key)
  if (!session) return { status: 'expired', error: '二维码已失效，请刷新' }
  if (Date.now() - session.createdAt > 8 * 60 * 1000) {
    qrSessions.delete(key)
    return { status: 'expired', error: '二维码已过期，请刷新' }
  }
  try {
    const url =
      `https://passport.baidu.com/channel/unicast?channel_id=${encodeURIComponent(session.sign ?? '')}` +
      `&tpl=netdisk&gid=${encodeURIComponent(session.gid ?? '')}&apiver=v3&callback=`
    const { text } = await fetchBaidu(url, {
      jar: session.jar,
      headers: { Referer: 'https://pan.baidu.com/' },
      timeout: 12000
    })
    const data = parseJsonLoose(text)
    const errno = num(data.errno)
    if (errno === 2 || errno === -1) {
      qrSessions.delete(key)
      return { status: 'expired', error: '二维码已过期，请刷新' }
    }
    if (errno !== 0) return { status: 'waiting' }
    let channel: Record<string, unknown> = {}
    if (typeof data.channel_v === 'string') channel = parseJsonLoose(data.channel_v)
    else if (data.channel_v && typeof data.channel_v === 'object' && !Array.isArray(data.channel_v)) {
      channel = data.channel_v as Record<string, unknown>
    }
    const status = num(channel.status)
    if (status === 1) return { status: 'scanned' }
    if (status === 0 && channel.v) {
      const ok = await exchangeBduss(session, String(channel.v))
      if (!ok) return { status: 'error', error: '登录成功但读取账号信息失败，请刷新二维码重试' }
      qrSessions.delete(key)
      return { status: 'confirmed', account: accountFromStore() }
    }
    return { status: 'waiting' }
  } catch (e) {
    const name = (e as Error)?.name
    if (name === 'AbortError') return { status: 'waiting' }
    return { status: 'error', error: (e as Error)?.message || '网络异常，请稍后重试' }
  }
}

async function getBdstoken(jar: CookieJar): Promise<string> {
  const saved = accountRecord('baidu').bdstoken ?? ''
  if (cachedBdstoken) return cachedBdstoken
  if (saved) {
    cachedBdstoken = saved
    return saved
  }
  try {
    const fields = encodeURIComponent(JSON.stringify(['bdstoken']))
    const url = `https://pan.baidu.com/api/gettemplatevariable?clienttype=0&app_id=${APP_ID}&web=1&fields=${fields}`
    const { text } = await fetchBaidu(url, {
      jar,
      headers: { Referer: 'https://pan.baidu.com/disk/home' },
      timeout: 12000
    })
    const data = parseJsonLoose(text)
    if (num(data.errno) === 0 && data.result && typeof data.result === 'object') {
      const tok = String((data.result as Record<string, unknown>).bdstoken ?? '').trim()
      if (tok) {
        cachedBdstoken = tok
        patchAccount('baidu', { bdstoken: tok })
        return tok
      }
    }
  } catch {
    /* 列表接口会再给出明确错误 */
  }
  return ''
}

function normalizeDir(raw: string): string {
  let dir = String(raw ?? '').trim()
  if (!dir) return '/'
  if (!dir.startsWith('/')) dir = '/' + dir
  dir = dir.replace(/\/+/g, '/')
  if (dir.length > 1) dir = dir.replace(/\/+$/, '')
  return dir || '/'
}

function pickThumb(thumbs: unknown): string {
  if (!thumbs || typeof thumbs !== 'object') return ''
  const obj = thumbs as Record<string, unknown>
  for (const k of ['url3', 'url2', 'url1']) {
    const v = obj[k]
    if (typeof v === 'string' && /^https?:\/\//i.test(v) && v !== 'null') return v
  }
  return ''
}

function sortEntries(entries: PanEntry[]): PanEntry[] {
  return entries.sort((a, b) => {
    if (a.type !== b.type) return a.type === 'folder' ? -1 : 1
    return a.name.localeCompare(b.name, 'zh-CN', { numeric: true, sensitivity: 'base' })
  })
}

function baiduErrorText(data: Record<string, unknown>, fallback: string): string {
  const errno = num(data.errno)
  if (errno === -6) return '百度网盘登录已失效，请重新扫码登录'
  const msg = String(data.err_msg ?? data.errmsg ?? data.show_msg ?? data.error_msg ?? '').trim()
  const name = /^null$/i.test(msg) ? '' : msg
  if (name) return `${name}${errno !== undefined ? `（${errno}）` : ''}`
  return `${fallback}${errno !== undefined ? `（${errno}）` : ''}`
}

interface ListChannelResult {
  ok: boolean
  entries: PanEntry[]
  errno?: number
  data?: Record<string, unknown>
  error?: string
}

async function fetchListChannel(
  dir: string,
  jar: CookieJar,
  app: boolean
): Promise<ListChannelResult> {
  const entries: PanEntry[] = []
  const seenEntry = new Set<string>()
  const seenRaw = new Set<string>()
  const bduss = jar.BDUSS ?? ''
  const appToken = md5Hex(bduss)
  const devuid = `${md5Hex(`moviesmx|${bduss}`).toUpperCase()}|0`
  try {
    for (let page = 0; page < 30; page += 1) {
      let url: string
      if (app) {
        const params = new URLSearchParams({
          clienttype: '1',
          app_id: APP_ID,
          version: APP_VERSION,
          channel: '',
          bdstoken: appToken,
          devuid,
          cuid: devuid,
          apn_id: '0_0',
          freeisp: '0',
          queryfree: '2',
          start: String(page * 100),
          limit: '100',
          preset: '0',
          order: 'time',
          desc: '1',
          dir
        })
        url = `https://pan.baidu.com/api/list?${params.toString()}`
      } else {
        const params = new URLSearchParams({
          channel: 'chunlei',
          clienttype: '0',
          app_id: APP_ID,
          web: '1',
          page: String(page + 1),
          num: '100',
          order: 'time',
          desc: '1',
          dir
        })
        url = `https://pan.baidu.com/api/list?${params.toString()}`
      }
      const { text } = await fetchBaidu(url, {
        jar,
        ua: app ? UA_APP : UA_WEB,
        headers: app ? {} : { Referer: 'https://pan.baidu.com/disk/main' },
        timeout: 20000
      })
      const data = parseJsonLoose(text)
      const errno = num(data.errno)
      if (errno !== 0) {
        return {
          ok: false,
          entries: [],
          errno,
          data
        }
      }
      const list = Array.isArray(data.list) ? data.list : []
      let added = 0
      for (const raw of list) {
        if (!raw || typeof raw !== 'object') continue
        const it = raw as Record<string, unknown>
        const name = String(it.server_filename ?? '').trim()
        if (!name) continue
        const itemPath = String(it.path ?? (dir === '/' ? `/${name}` : `${dir}/${name}`))
        const rawFid = String(it.fs_id ?? itemPath)
        if (rawFid && !seenRaw.has(rawFid)) {
          seenRaw.add(rawFid)
          added += 1
        }
        const isDir = num(it.isdir) === 1
        if (isDir) {
          const key = `folder|${itemPath}`
          if (seenEntry.has(key)) continue
          seenEntry.add(key)
          entries.push({ id: itemPath, name, type: 'folder', path: itemPath })
          continue
        }
        const cat = num(it.category)
        if (cat !== 1 && !isVideoFile(name)) continue
        const fsId = String(it.fs_id ?? '').trim()
        if (!fsId) continue
        const key = `video|${fsId}`
        if (seenEntry.has(key)) continue
        seenEntry.add(key)
        const thumbRaw = pickThumb(it.thumbs)
        const mtime = num(it.server_mtime)
        entries.push({
          id: fsId,
          name,
          type: 'video',
          size: num(it.size),
          mtime: mtime !== undefined ? mtime * 1000 : undefined,
          path: itemPath,
          url: panStreamUrl('baidu', fsId),
          thumb: thumbRaw ? panThumbUrl(thumbRaw) : undefined
        })
      }
      if (list.length < 100 || added === 0) break
    }
    return { ok: true, entries }
  } catch (e) {
    return {
      ok: false,
      entries: [],
      error: (e as Error)?.name === 'AbortError' ? '读取百度网盘目录超时' : (e as Error)?.message || '读取百度网盘目录失败'
    }
  }
}

async function baiduList(dirInput = ''): Promise<PanBrowseResult> {
  const dir = normalizeDir(dirInput)
  const jar = loadJar('baidu')
  if (!jar.BDUSS) return { ok: false, entries: [], error: '请先扫码登录百度网盘' }
  const appTry = await fetchListChannel(dir, jar, true)
  if (appTry.ok) return { ok: true, entries: sortEntries(appTry.entries), title: dir }
  const webTry = await fetchListChannel(dir, jar, false)
  if (webTry.ok) return { ok: true, entries: sortEntries(webTry.entries), title: dir }
  if (appTry.errno === -6 || webTry.errno === -6) {
    clearAuth('baidu')
    return { ok: false, entries: [], error: '百度网盘登录已失效，请重新扫码登录' }
  }
  if (webTry.data) return { ok: false, entries: [], error: baiduErrorText(webTry.data, '读取百度网盘目录失败') }
  if (appTry.data) return { ok: false, entries: [], error: baiduErrorText(appTry.data, '读取百度网盘目录失败') }
  return { ok: false, entries: [], error: webTry.error || appTry.error || '读取百度网盘目录失败' }
}

/* ------------------------------------------------------------ 夸克网盘 / 115 网盘 / 阿里云盘 */

const UA_QUARK =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) quark-cloud-drive/3.24.0 Chrome/112.0.5615.165 Electron/24.1.3.8 Safari/537.36 Channel/pckk_information_ch'
const UA_115 = 'Mozilla/5.0 115Browser/27.0.3.7'
const UA_ALIYUN =
  'AliApp(AYSD/5.8.0) com.alicloud.databox/37029260 Channel/36176927979800@rimet_android_5.8.0 language/zh-CN /Android Mobile/Xiaomi Redmi'
const QUARK_VERSION = '3.24.0'
const QUARK_ORIGIN = 'https://pan.quark.cn'
const QUARK_DRIVE = 'https://drive-pc.quark.cn'
const UC_PROTOCOL_KEY = 'C88EAC2B-F07C-4FE2-ABDF-C8F049C46C7B'
const UC_UTDID_KEY = 'd6fc3a4a06adbde89223bvefedc24fecde188aaa9161'
const UC_NUMBER = 13801

function qrDataUrl(text: string): string {
  const qr = qrcode(0, 'M')
  qr.addData(text)
  qr.make()
  return qr.createDataURL(6, 2)
}

function newQrKey(prefix: string): string {
  return `${prefix}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 9)}`
}

function javaHash(s: string): number {
  let h = 0
  for (let i = 0; i < s.length; i += 1) {
    const code = s.charCodeAt(i) & 0xff
    const signed = code > 127 ? code - 256 : code
    h = (Math.imul(31, h) + signed) | 0
  }
  return h >>> 0
}

function ucEncrypt(plain: string): string {
  const md5 = createHash('md5').update(UC_PROTOCOL_KEY).digest('hex')
  const key = Buffer.from(md5.slice(0, 16), 'utf8')
  const cipher = createCipheriv('aes-128-cbc', key, key)
  const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
  const head = Buffer.alloc(2)
  head.writeUInt16BE(UC_NUMBER, 0)
  return Buffer.concat([head, body]).toString('base64')
}

function ucNewUtdid(): string {
  const uuid = randomUUID().toUpperCase()
  const raw = Buffer.alloc(18)
  raw.writeUInt32BE(Math.floor(Date.now() / 1000) >>> 0, 0)
  raw.writeUInt32BE(randomBytes(4).readUInt32BE(0) >>> 0, 4)
  raw[8] = 3
  raw[9] = 0
  raw.writeUInt32BE(javaHash(uuid), 10)
  const mac = createHmac('sha1', UC_UTDID_KEY).update(raw.subarray(0, 14)).digest('base64')
  raw.writeUInt32BE(javaHash(mac), 14)
  return raw.toString('base64')
}

function quarkDevice(): { ut: string; guid: string; name: string } {
  const cur = store.get().quarkDevice
  if (cur && cur.ut && cur.guid && cur.name) return cur
  const users = ['chen', 'li', 'wang', 'zhang', 'liu']
  const device = {
    ut: ucEncrypt(ucNewUtdid()),
    guid: ucEncrypt(randomUUID()),
    name: `MacBook Pro ${users[Math.floor(Math.random() * users.length)]}`
  }
  store.update((old) => ({ ...old, quarkDevice: device }))
  return device
}

function quarkHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return {
    'User-Agent': UA_QUARK,
    Accept: 'application/json, text/plain, */*',
    Origin: QUARK_ORIGIN,
    Referer: QUARK_ORIGIN,
    ...extra
  }
}

function quarkApiParams(): Record<string, string> {
  const dev = quarkDevice()
  return {
    pr: 'ucpro',
    fr: 'pc',
    sys: 'darwin',
    ve: QUARK_VERSION,
    ut: dev.ut,
    guid: dev.guid
  }
}

function quarkLoginBaseParams(): Record<string, string> {
  const dev = quarkDevice()
  return {
    pr: 'ucpro',
    fr: 'pc',
    sys: 'darwin',
    client_id: '386',
    v: '1.2',
    request_id: randomUUID(),
    uc_param_str: 'utprfr',
    ut: dev.ut
  }
}

async function fetchJsonWithTimeout(
  url: string,
  opts: {
    method?: string
    headers?: Record<string, string>
    body?: string
    jar?: CookieJar
    timeout?: number
    redirect?: 'follow' | 'manual'
  } = {}
): Promise<{ res: Response; text: string; data: Record<string, unknown> }> {
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), opts.timeout ?? 15000)
  const headers: Record<string, string> = { ...(opts.headers ?? {}) }
  if (opts.jar) {
    const ck = cookieHeader(opts.jar)
    if (ck) headers.Cookie = ck
  }
  try {
    const res = await fetch(url, {
      method: opts.method ?? 'GET',
      headers,
      body: opts.body,
      redirect: opts.redirect ?? 'follow',
      signal: ac.signal
    })
    if (opts.jar) absorbCookies(res, opts.jar)
    const text = await res.text()
    return { res, text, data: parseJsonLoose(text) }
  } finally {
    clearTimeout(timer)
  }
}

async function followCookiesFrom(
  startUrl: string,
  jar: CookieJar,
  headers: Record<string, string>,
  timeout = 15000
): Promise<void> {
  let current = startUrl
  for (let hop = 0; hop < 6; hop += 1) {
    const ac = new AbortController()
    const timer = setTimeout(() => ac.abort(), timeout)
    try {
      const reqHeaders: Record<string, string> = { ...headers }
      const ck = cookieHeader(jar)
      if (ck) reqHeaders.Cookie = ck
      const res = await fetch(current, { headers: reqHeaders, redirect: 'manual', signal: ac.signal })
      absorbCookies(res, jar)
      const location = res.headers.get('location')
      try {
        await res.body?.cancel()
      } catch {
        /* ignore */
      }
      if (res.status >= 300 && res.status < 400 && location) {
        current = new URL(location, current).toString()
        continue
      }
      break
    } catch {
      break
    } finally {
      clearTimeout(timer)
    }
  }
}

function quarkHasLogin(jar: CookieJar): boolean {
  for (const k of ['__pus', '__puus', '__uid', '__kps', '__kp']) {
    if (jar[k]) return true
  }
  return Object.values(jar).some((v) => Boolean(v))
}

function quarkAuthError(data: Record<string, unknown>, httpStatus: number): boolean {
  if (httpStatus === 401 || httpStatus === 403) return true
  const code = String(data.code ?? data.status ?? '')
  const msg = String(data.message ?? data.msg ?? '')
  return (
    code === '31001' ||
    code === '31004' ||
    code === 'NO_AUTH' ||
    code.startsWith('AUTH_ERROR') ||
    /重新登录|请登录|not login/i.test(msg)
  )
}

async function quarkRefreshAccount(jar: CookieJar): Promise<PanAccount> {
  let userInfo: Record<string, unknown> = {}
  let authFailed = false
  const q = new URLSearchParams(quarkApiParams())
  try {
    const { res, data } = await fetchJsonWithTimeout(`${QUARK_ORIGIN}/desktop/account/userinfo?${q}`, {
      headers: quarkHeaders(),
      jar,
      timeout: 12000
    })
    if (quarkAuthError(data, res.status)) authFailed = true
    else if (data.data && typeof data.data === 'object' && !Array.isArray(data.data)) {
      userInfo = data.data as Record<string, unknown>
    } else if (data.success === true) {
      userInfo = data
    }
  } catch {
    /* fall through to older endpoint */
  }
  if (!authFailed && !Object.keys(userInfo).length) {
    try {
      const q2 = new URLSearchParams({ ...quarkApiParams(), platform: 'pc' })
      const { res, data } = await fetchJsonWithTimeout(`${QUARK_ORIGIN}/account/info?${q2}`, {
        headers: quarkHeaders(),
        jar,
        timeout: 12000
      })
      if (quarkAuthError(data, res.status)) authFailed = true
      else if (data.data && typeof data.data === 'object' && !Array.isArray(data.data)) {
        userInfo = data.data as Record<string, unknown>
      }
    } catch {
      /* network issue below */
    }
  }
  if (authFailed) {
    clearAuth('quark')
    return { loggedIn: false }
  }
  let quotaUsed: number | undefined
  let quotaTotal: number | undefined
  try {
    const dev = quarkDevice()
    const mq = new URLSearchParams({
      ...quarkApiParams(),
      fetch_subscribe: 'true',
      fetch_identity: 'true',
      _ch: 'home',
      mi: dev.name
    })
    const { res, data } = await fetchJsonWithTimeout(`${QUARK_DRIVE}/1/clouddrive/member?${mq}`, {
      headers: quarkHeaders(),
      jar,
      timeout: 12000
    })
    if (quarkAuthError(data, res.status)) {
      clearAuth('quark')
      return { loggedIn: false }
    }
    const md =
      data.data && typeof data.data === 'object' && !Array.isArray(data.data)
        ? (data.data as Record<string, unknown>)
        : {}
    quotaUsed = num(md.use_capacity)
    quotaTotal = num(md.total_capacity)
  } catch {
    /* capacity optional */
  }
  const prev = accountRecord('quark')
  const userName =
    String(
      userInfo.nickname ?? userInfo.name ?? userInfo.user_name ?? userInfo.username ?? ''
    ).trim() || prev.userName || '夸克网盘用户'
  const avatar = String(userInfo.avatar ?? userInfo.avatar_url ?? userInfo.avatarUri ?? '').trim()
  const uk = String(userInfo.uid ?? userInfo.uidu ?? userInfo.user_id ?? '').trim()
  patchAccount('quark', {
    userName,
    avatar: avatar || prev.avatar,
    uk: uk || prev.uk,
    quotaUsed,
    quotaTotal
  })
  return {
    loggedIn: true,
    provider: 'quark',
    userName,
    avatar: avatar || prev.avatar,
    uk: uk || prev.uk,
    quotaUsed,
    quotaTotal
  }
}

async function quarkStatus(): Promise<PanAccount> {
  const jar = loadJar('quark')
  if (!quarkHasLogin(jar)) return { loggedIn: false }
  const cur = accountRecord('quark')
  if (cur.userName) return accountFromStore('quark')
  return quarkRefreshAccount(jar)
}

async function quarkQrStart(): Promise<PanQrStart> {
  try {
    const url = `https://uop.quark.cn/cas/ajax/getTokenForQrcodeLogin?${new URLSearchParams(
      quarkLoginBaseParams()
    )}`
    const { data } = await fetchJsonWithTimeout(url, {
      headers: quarkHeaders({ 'Content-Type': 'application/x-www-form-urlencoded' }),
      timeout: 15000
    })
    const members = (data.data as Record<string, unknown> | undefined)?.members as
      | Record<string, unknown>
      | undefined
    const qrToken = String(members?.token ?? '').trim()
    if (num(data.status) !== 2000000 || !qrToken) {
      return { ok: false, error: String(data.message ?? '') || '生成夸克网盘登录二维码失败' }
    }
    const scanUrl =
      'https://su.quark.cn/4_eMHBJ?' +
      new URLSearchParams({
        token: qrToken,
        client_id: '386',
        sch: 'pckk@information_ch',
        sve: QUARK_VERSION,
        ssb: 'weblogin',
        uc_param_str: '',
        uc_biz_str: 'S:custom|OPT:SAREA@0|OPT:IMMERSIVE@1|OPT:BACK_BTN_STYLE@0'
      })
    const token = newQrKey('qk')
    qrSessions.set(token, { provider: 'quark', qrToken, createdAt: Date.now() })
    return { ok: true, token, qr: qrDataUrl(scanUrl) }
  } catch (e) {
    return { ok: false, error: (e as Error)?.message || '网络异常，无法获取夸克网盘二维码' }
  }
}

async function quarkPanLogin(ticket: string): Promise<boolean> {
  const jar: CookieJar = {}
  const q = new URLSearchParams({ st: ticket, fr: 'pc', pr: 'ucpro', sys: 'darwin' })
  await followCookiesFrom(`${QUARK_ORIGIN}/desktop/account/login?${q}`, jar, quarkHeaders())
  await followCookiesFrom(`${QUARK_ORIGIN}/`, jar, quarkHeaders(), 10000)
  if (!quarkHasLogin(jar)) return false
  saveJar('quark', jar)
  const acct = await quarkRefreshAccount(jar)
  return acct.loggedIn
}

async function quarkQrPoll(session: QrSession): Promise<PanQrPoll> {
  const q = new URLSearchParams(quarkLoginBaseParams())
  q.set('token', session.qrToken ?? '')
  const url = `https://uop.quark.cn/cas/ajax/getServiceTicketByQrcodeToken?${q}`
  const { data } = await fetchJsonWithTimeout(url, {
    headers: quarkHeaders({ 'Content-Type': 'application/x-www-form-urlencoded' }),
    timeout: 12000
  })
  const status = num(data.status)
  if (status === 2000000) {
    const members = (data.data as Record<string, unknown> | undefined)?.members as
      | Record<string, unknown>
      | undefined
    const ticket = String(members?.service_ticket ?? '').trim()
    if (!ticket) return { status: 'error', error: '夸克网盘登录票据为空，请刷新重试' }
    const ok = await quarkPanLogin(ticket)
    if (!ok) return { status: 'error', error: '夸克网盘登录成功但读取账号信息失败，请刷新重试' }
    return { status: 'confirmed', account: accountFromStore('quark') }
  }
  if (status === 50004002) return { status: 'expired', error: '二维码已过期，请刷新' }
  if (status === 50004001 || status === 2000000) return { status: 'waiting' }
  const msg = String(data.message ?? '')
  if (/过期|expired/i.test(msg)) return { status: 'expired', error: '二维码已过期，请刷新' }
  if (/扫|scan/i.test(msg)) return { status: 'scanned' }
  return { status: 'waiting' }
}

interface QuarkRawItem {
  fid: string
  name: string
  dir: boolean
  size?: number
  updated?: number
  thumb?: string
}

function quarkRowToItem(raw: unknown): QuarkRawItem | null {
  if (!raw || typeof raw !== 'object') return null
  const it = raw as Record<string, unknown>
  const fid = String(it.fid ?? '').trim()
  const name = String(it.file_name ?? it.name ?? '').trim()
  if (!fid || !name) return null
  const isDir = num(it.dir) === 1 || num(it.file_type) === 0
  const updated = num(it.updated_at)
  const thumb = String(it.thumbnail ?? it.thumb ?? it.thumb_url ?? '').trim()
  return {
    fid,
    name,
    dir: isDir,
    size: num(it.size),
    updated: updated !== undefined ? (updated < 1e12 ? updated * 1000 : updated) : undefined,
    thumb: /^https?:\/\//i.test(thumb) ? thumb : undefined
  }
}

async function fetchQuarkItems(parentFid: string, jar: CookieJar): Promise<QuarkRawItem[]> {
  const items: QuarkRawItem[] = []
  const seen = new Set<string>()
  const dev = quarkDevice()
  for (let page = 1; page <= 100; page += 1) {
    const q = new URLSearchParams({
      ...quarkApiParams(),
      mi: dev.name,
      pdir_fid: parentFid || '0',
      _page: String(page),
      _size: '200',
      _fetch_total: '1',
      _fetch_sub_dirs: '0',
      _sort: 'file_type:asc,updated_at:desc'
    })
    const { res, data } = await fetchJsonWithTimeout(`${QUARK_DRIVE}/1/clouddrive/file/sort?${q}`, {
      headers: quarkHeaders(),
      jar,
      timeout: 20000
    })
    if (quarkAuthError(data, res.status)) {
      clearAuth('quark')
      throw new Error('夸克网盘登录已失效，请重新扫码登录')
    }
    const code = num(data.code)
    if ((code !== undefined && code !== 0 && code !== 200) || num(data.status) === 404) {
      throw new Error(String(data.message ?? '') || '读取夸克网盘目录失败')
    }
    const payload =
      data.data && typeof data.data === 'object' && !Array.isArray(data.data)
        ? (data.data as Record<string, unknown>)
        : {}
    const list = Array.isArray(payload.list) ? payload.list : []
    let fresh = 0
    for (const row of list) {
      const item = quarkRowToItem(row)
      if (!item || seen.has(item.fid)) continue
      seen.add(item.fid)
      items.push(item)
      fresh += 1
    }
    const meta = (data.metadata ?? {}) as Record<string, unknown>
    const total = num(meta._total) ?? num(payload._total) ?? 0
    if (list.length === 0 || fresh === 0 || (total > 0 && seen.size >= total)) break
  }
  return items
}

async function resolveQuarkFid(dir: string, jar: CookieJar): Promise<string> {
  if (dir === '/') return '0'
  const cached = dirIdCache.get(`quark:${dir}`)
  if (cached) return cached
  let parent = '0'
  let walk = ''
  for (const seg of dir.split('/').filter(Boolean)) {
    walk += `/${seg}`
    const hitCached = dirIdCache.get(`quark:${walk}`)
    if (hitCached) {
      parent = hitCached
      continue
    }
    const items = await fetchQuarkItems(parent, jar)
    const found = items.find((it) => it.dir && it.name === seg)
    if (!found) throw new Error(`夸克网盘里找不到目录：${seg}`)
    parent = found.fid
    dirIdCache.set(`quark:${walk}`, parent)
  }
  return parent
}

async function quarkList(dirInput: string): Promise<PanBrowseResult> {
  const dir = normalizeDir(dirInput)
  const jar = loadJar('quark')
  if (!quarkHasLogin(jar)) return { ok: false, entries: [], error: '请先扫码登录夸克网盘' }
  try {
    const parentFid = await resolveQuarkFid(dir, jar)
    const items = await fetchQuarkItems(parentFid, jar)
    const entries: PanEntry[] = []
    for (const it of items) {
      const itemPath = dir === '/' ? `/${it.name}` : `${dir}/${it.name}`
      if (it.dir) {
        entries.push({ id: it.fid, name: it.name, type: 'folder', path: itemPath })
        continue
      }
      if (!isVideoFile(it.name)) continue
      entries.push({
        id: it.fid,
        name: it.name,
        type: 'video',
        path: itemPath,
        size: it.size,
        mtime: it.updated,
        url: panStreamUrl('quark', it.fid),
        thumb: it.thumb ? panThumbUrlFor('quark', it.thumb) : undefined
      })
    }
    return { ok: true, entries: sortEntries(entries), title: dir }
  } catch (e) {
    return {
      ok: false,
      entries: [],
      error: (e as Error)?.name === 'AbortError' ? '读取夸克网盘目录超时' : (e as Error)?.message || '读取夸克网盘目录失败'
    }
  }
}

async function resolveQuarkDownload(fid: string, force = false): Promise<string> {
  if (!fid) throw new Error('夸克网盘文件 ID 为空')
  const hit = quarkDlinkCache.get(fid)
  if (!force && hit && Date.now() - hit.at < 2 * 60 * 60 * 1000) return hit.url
  const jar = loadJar('quark')
  if (!quarkHasLogin(jar)) throw new Error('未登录夸克网盘')
  const q = new URLSearchParams(quarkApiParams())
  const { res, data } = await fetchJsonWithTimeout(`${QUARK_DRIVE}/1/clouddrive/file/download?${q}`, {
    method: 'POST',
    headers: quarkHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ fids: [fid] }),
    jar,
    timeout: 20000
  })
  if (quarkAuthError(data, res.status)) {
    clearAuth('quark')
    throw new Error('夸克网盘登录已失效，请重新扫码登录')
  }
  const payload = data.data
  let row: Record<string, unknown> | null = null
  if (Array.isArray(payload) && payload[0] && typeof payload[0] === 'object') {
    row = payload[0] as Record<string, unknown>
  } else if (payload && typeof payload === 'object') {
    const obj = payload as Record<string, unknown>
    const list = Array.isArray(obj.list) ? obj.list : []
    if (list[0] && typeof list[0] === 'object') row = list[0] as Record<string, unknown>
    else if (obj.download_url) row = obj
  }
  const url = String(row?.download_url ?? row?.url ?? '').trim()
  if (!/^https?:\/\//i.test(url)) {
    throw new Error(String(data.message ?? '') || '夸克网盘没有返回可播放地址')
  }
  quarkDlinkCache.set(fid, { url, at: Date.now() })
  return url
}

/* ---- 115 网盘 ---- */

const P115_N = BigInt(
  '0x' +
    '8686980c0f5a24c4b9d43020cd2c22703ff3f450756529058b1cf88f09b86021' +
    '36477198a6e2683149659bd122c33592fdb5ad47944ad1ea4d36c6b172aad633' +
    '8c3bb6ac6227502d010993ac967d1aef00f0c8e038de2e4d3bc2ec368af2e9f1' +
    '0a6f1eda4f7262f136420c07c331b871bf139f74f3010e3c4fe57df3afb71683'
)
const P115_E = 0x10001n
const P115_KEY_LEN = 128
const P115_XOR_SEED = Buffer.from([
  0xf0, 0xe5, 0x69, 0xae, 0xbf, 0xdc, 0xbf, 0x8a, 0x1a, 0x45, 0xe8, 0xbe, 0x7d, 0xa6, 0x73, 0xb8,
  0xde, 0x8f, 0xe7, 0xc4, 0x45, 0xda, 0x86, 0xc4, 0x9b, 0x64, 0x8b, 0x14, 0x6a, 0xb4, 0xf1, 0xaa,
  0x38, 0x01, 0x35, 0x9e, 0x26, 0x69, 0x2c, 0x86, 0x00, 0x6b, 0x4f, 0xa5, 0x36, 0x34, 0x62, 0xa6,
  0x2a, 0x96, 0x68, 0x18, 0xf2, 0x4a, 0xfd, 0xbd, 0x6b, 0x97, 0x8f, 0x4d, 0x8f, 0x89, 0x13, 0xb7,
  0x6c, 0x8e, 0x93, 0xed, 0x0e, 0x0d, 0x48, 0x3e, 0xd7, 0x2f, 0x88, 0xd8, 0xfe, 0xfe, 0x7e, 0x86,
  0x50, 0x95, 0x4f, 0xd1, 0xeb, 0x83, 0x26, 0x34, 0xdb, 0x66, 0x7b, 0x9c, 0x7e, 0x9d, 0x7a, 0x81,
  0x32, 0xea, 0xb6, 0x33, 0xde, 0x3a, 0xa9, 0x59, 0x34, 0x66, 0x3b, 0xaa, 0xba, 0x81, 0x60, 0x48,
  0xb9, 0xd5, 0x81, 0x9c, 0xf8, 0x6c, 0x84, 0x77, 0xff, 0x54, 0x78, 0x26, 0x5f, 0xbe, 0xe8, 0x1e,
  0x36, 0x9f, 0x34, 0x80, 0x5c, 0x45, 0x2c, 0x9b, 0x76, 0xd5, 0x1b, 0x8f, 0xcc, 0xc3, 0xb8, 0xf5
])
const P115_XOR_CLIENT_KEY = Buffer.from([
  0x78, 0x06, 0xad, 0x4c, 0x33, 0x86, 0x5d, 0x18, 0x4c, 0x01, 0x3f, 0x46
])

function bigModPow(base: bigint, exp: bigint, mod: bigint): bigint {
  let result = 1n
  let b = base % mod
  let e = exp
  while (e > 0n) {
    if (e & 1n) result = (result * b) % mod
    e >>= 1n
    b = (b * b) % mod
  }
  return result
}

function bigToBuf(v: bigint, len: number): Buffer {
  const hex = v.toString(16).padStart(len * 2, '0')
  return Buffer.from(hex, 'hex')
}

function p115RsaEncrypt(input: Buffer): Buffer {
  const out: Buffer[] = []
  for (let off = 0; off < input.length; off += P115_KEY_LEN - 11) {
    const chunk = input.subarray(off, Math.min(input.length, off + P115_KEY_LEN - 11))
    const padSize = P115_KEY_LEN - chunk.length - 3
    const block = Buffer.alloc(P115_KEY_LEN)
    block[0] = 0
    block[1] = 2
    const pad = randomBytes(padSize)
    for (let i = 0; i < padSize; i += 1) block[2 + i] = (pad[i]! % 0xff) + 1
    block[padSize + 2] = 0
    chunk.copy(block, padSize + 3)
    const enc = bigModPow(BigInt('0x' + block.toString('hex')), P115_E, P115_N)
    out.push(bigToBuf(enc, P115_KEY_LEN))
  }
  return Buffer.concat(out)
}

function p115RsaDecrypt(input: Buffer): Buffer {
  const out: Buffer[] = []
  for (let off = 0; off < input.length; off += P115_KEY_LEN) {
    const chunk = input.subarray(off, Math.min(input.length, off + P115_KEY_LEN))
    const dec = bigToBuf(bigModPow(BigInt('0x' + chunk.toString('hex')), P115_E, P115_N), P115_KEY_LEN)
    let nonzero = -1
    for (let i = 0; i < dec.length; i += 1) {
      if (dec[i] !== 0) {
        nonzero = i
        break
      }
    }
    if (nonzero < 0) continue
    let start = -1
    for (let i = nonzero; i < dec.length; i += 1) {
      if (dec[i] === 0) {
        start = i + 1
        break
      }
    }
    if (start >= 0) out.push(dec.subarray(start))
  }
  return Buffer.concat(out)
}

function p115DeriveKey(seed: Buffer, size: number): Buffer {
  const key = Buffer.alloc(size)
  for (let i = 0; i < size; i += 1) {
    let v = (seed[i]! + P115_XOR_SEED[size * i]!) & 0xff
    v ^= P115_XOR_SEED[size * (size - i - 1)]!
    key[i] = v
  }
  return key
}

function p115Xor(data: Buffer, key: Buffer): void {
  const mod = data.length % 4
  for (let i = 0; i < mod; i += 1) data[i] = data[i]! ^ key[i % key.length]!
  for (let i = mod; i < data.length; i += 1) data[i] = data[i]! ^ key[(i - mod) % key.length]!
}

function p115Encode(jsonText: string, key: Buffer): string {
  const data = Buffer.from(jsonText, 'utf8')
  const buf = Buffer.concat([key, data])
  const body = Buffer.from(buf.subarray(16))
  p115Xor(body, p115DeriveKey(key, 4))
  body.reverse()
  p115Xor(body, P115_XOR_CLIENT_KEY)
  body.copy(buf, 16)
  return p115RsaEncrypt(buf).toString('base64')
}

function p115Decode(encoded: string, key: Buffer): string {
  const raw = p115RsaDecrypt(Buffer.from(encoded, 'base64'))
  if (raw.length <= 16) throw new Error('115 网盘返回数据异常')
  const out = Buffer.from(raw.subarray(16))
  p115Xor(out, p115DeriveKey(raw.subarray(0, 16), 12))
  out.reverse()
  p115Xor(out, p115DeriveKey(key, 4))
  return out.toString('utf8')
}

function p115Headers(extra: Record<string, string> = {}): Record<string, string> {
  return {
    'User-Agent': UA_115,
    Accept: 'application/json, text/plain, */*',
    Referer: 'https://115.com/',
    ...extra
  }
}

function p115HasLogin(jar: CookieJar): boolean {
  return Boolean(jar.UID && jar.SEID && jar.CID)
}

async function p115RefreshAccount(jar: CookieJar): Promise<PanAccount> {
  let info: Record<string, unknown> = {}
  try {
    const { res, data } = await fetchJsonWithTimeout(
      `https://my.115.com/?ct=ajax&ac=nav&_=${Math.floor(Date.now() / 1000)}`,
      { headers: p115Headers(), jar, timeout: 12000 }
    )
    if (res.status === 401 || res.status === 403 || data.state === false) {
      clearAuth('115')
      return { loggedIn: false }
    }
    if (data.data && typeof data.data === 'object' && !Array.isArray(data.data)) {
      info = data.data as Record<string, unknown>
    }
  } catch {
    /* fall back to stored */
  }
  const prev = accountRecord('115')
  const userName =
    String(info.user_name ?? info.username ?? info.nick ?? info.uname ?? '').trim() ||
    prev.userName ||
    '115 网盘用户'
  const avatar = String(info.face ?? info.avatar ?? '').trim()
  const uk = String(info.user_id ?? info.uid ?? jar.UID ?? '').trim()
  patchAccount('115', {
    userName,
    avatar: avatar || prev.avatar,
    uk: uk || prev.uk
  })
  return {
    loggedIn: true,
    provider: '115',
    userName,
    avatar: avatar || prev.avatar,
    uk: uk || prev.uk,
    quotaUsed: prev.quotaUsed,
    quotaTotal: prev.quotaTotal
  }
}

async function p115Status(): Promise<PanAccount> {
  const jar = loadJar('115')
  if (!p115HasLogin(jar)) return { loggedIn: false }
  const cur = accountRecord('115')
  if (cur.userName) return accountFromStore('115')
  return p115RefreshAccount(jar)
}

async function p115QrStart(): Promise<PanQrStart> {
  try {
    const { data } = await fetchJsonWithTimeout('https://qrcodeapi.115.com/api/1.0/web/1.0/token/', {
      headers: p115Headers(),
      timeout: 15000
    })
    const d =
      data.data && typeof data.data === 'object' && !Array.isArray(data.data)
        ? (data.data as Record<string, unknown>)
        : {}
    const uid = String(d.uid ?? '').trim()
    const sign = String(d.sign ?? '').trim()
    const time = num(d.time)
    const qrcodeUrl = String(d.qrcode ?? '').trim()
    if (num(data.state) !== 1 || !uid || !sign || !time || !qrcodeUrl) {
      return { ok: false, error: String(data.message ?? '') || '生成 115 网盘登录二维码失败' }
    }
    const token = newQrKey('p115')
    qrSessions.set(token, { provider: '115', uid, sign, time, createdAt: Date.now() })
    return { ok: true, token, qr: qrDataUrl(qrcodeUrl) }
  } catch (e) {
    return { ok: false, error: (e as Error)?.message || '网络异常，无法获取 115 网盘二维码' }
  }
}

async function p115QrPoll(session: QrSession): Promise<PanQrPoll> {
  const q = new URLSearchParams({
    uid: session.uid ?? '',
    time: String(session.time ?? ''),
    sign: session.sign ?? '',
    _: String(Math.floor(Date.now() / 1000))
  })
  const { data } = await fetchJsonWithTimeout(`https://qrcodeapi.115.com/get/status/?${q}`, {
    headers: p115Headers(),
    timeout: 12000
  })
  const d =
    data.data && typeof data.data === 'object' && !Array.isArray(data.data)
      ? (data.data as Record<string, unknown>)
      : {}
  const status = num(d.status)
  if (status === -1) return { status: 'expired', error: '二维码已过期，请刷新' }
  if (status === -2) return { status: 'expired', error: '二维码已取消，请刷新' }
  if (status === 0) return { status: 'waiting' }
  if (status === 1) return { status: 'scanned' }
  if (status !== 2) return { status: 'waiting' }
  const jar: CookieJar = {}
  const body = new URLSearchParams({ account: session.uid ?? '', app: 'web' })
  const { data: loginData } = await fetchJsonWithTimeout(
    'https://passportapi.115.com/app/1.0/web/1.0/login/qrcode',
    {
      method: 'POST',
      headers: p115Headers({ 'Content-Type': 'application/x-www-form-urlencoded' }),
      body: body.toString(),
      jar,
      timeout: 15000
    }
  )
  if (num(loginData.state) !== 1) {
    return { status: 'error', error: String(loginData.message ?? '') || '115 网盘登录确认失败' }
  }
  const cookieObj =
    loginData.data && typeof loginData.data === 'object' && !Array.isArray(loginData.data)
      ? (loginData.data as Record<string, unknown>).cookie
      : null
  if (cookieObj && typeof cookieObj === 'object') {
    for (const [k, v] of Object.entries(cookieObj as Record<string, unknown>)) {
      if (typeof v === 'string' && v) jar[k.toUpperCase()] = v
    }
  }
  if (!p115HasLogin(jar)) {
    return { status: 'error', error: '115 网盘登录凭证不完整，请刷新二维码重试' }
  }
  saveJar('115', jar)
  const acct = await p115RefreshAccount(jar)
  if (!acct.loggedIn) return { status: 'error', error: '登录成功但读取 115 账号信息失败，请刷新重试' }
  return { status: 'confirmed', account: acct }
}

interface P115RawItem {
  id: string
  name: string
  dir: boolean
  size?: number
  mtime?: number
  pickCode?: string
}

async function fetchP115Items(cid: string, jar: CookieJar): Promise<P115RawItem[]> {
  const items: P115RawItem[] = []
  const seen = new Set<string>()
  const limit = 115
  for (let offset = 0; offset < 100000; offset += limit) {
    const q = new URLSearchParams({
      aid: '1',
      cid: cid || '0',
      o: 'user_ptime',
      asc: '0',
      offset: String(offset),
      show_dir: '1',
      limit: String(limit),
      snap: '0',
      natsort: '0',
      record_open_time: '1',
      format: 'json',
      fc_mix: '0'
    })
    const { res, data } = await fetchJsonWithTimeout(`https://webapi.115.com/files?${q}`, {
      headers: p115Headers(),
      jar,
      timeout: 20000
    })
    if (res.status === 401 || res.status === 403 || data.state === false) {
      const errcode = num(data.errcode ?? data.errno)
      if (res.status === 401 || res.status === 403 || errcode === 99 || /登录/.test(String(data.error ?? data.message ?? ''))) {
        clearAuth('115')
        throw new Error('115 网盘登录已失效，请重新扫码登录')
      }
      throw new Error(String(data.error ?? data.message ?? '') || '读取 115 网盘目录失败')
    }
    const list = Array.isArray(data.data) ? data.data : []
    let fresh = 0
    for (const raw of list) {
      if (!raw || typeof raw !== 'object') continue
      const it = raw as Record<string, unknown>
      const name = String(it.n ?? '').trim()
      const fid = String(it.fid ?? '').trim()
      const subCid = String(it.cid ?? '').trim()
      const isDir = !fid
      const id = isDir ? subCid : fid
      if (!id || !name) continue
      const key = `${isDir ? 'd' : 'f'}-${id}`
      if (seen.has(key)) continue
      seen.add(key)
      fresh += 1
      let mtime: number | undefined
      const rawT = it.t ?? it.te ?? it.tp
      if (typeof rawT === 'string' && rawT.includes('-')) {
        const parsed = Date.parse(rawT.replace(/-/g, '/'))
        if (Number.isFinite(parsed)) mtime = parsed
      } else {
        const n = num(rawT)
        if (n !== undefined) mtime = n < 1e12 ? n * 1000 : n
      }
      items.push({
        id,
        name,
        dir: isDir,
        size: num(it.s),
        mtime,
        pickCode: String(it.pc ?? '').trim() || undefined
      })
    }
    const count = num(data.count) ?? 0
    if (list.length === 0 || fresh === 0 || offset + list.length >= count) break
  }
  return items
}

async function resolveP115Cid(dir: string, jar: CookieJar): Promise<string> {
  if (dir === '/') return '0'
  const cached = dirIdCache.get(`115:${dir}`)
  if (cached) return cached
  let parent = '0'
  let walk = ''
  for (const seg of dir.split('/').filter(Boolean)) {
    walk += `/${seg}`
    const hitCached = dirIdCache.get(`115:${walk}`)
    if (hitCached) {
      parent = hitCached
      continue
    }
    const items = await fetchP115Items(parent, jar)
    const found = items.find((it) => it.dir && it.name === seg)
    if (!found) throw new Error(`115 网盘里找不到目录：${seg}`)
    parent = found.id
    dirIdCache.set(`115:${walk}`, parent)
  }
  return parent
}

async function p115List(dirInput: string): Promise<PanBrowseResult> {
  const dir = normalizeDir(dirInput)
  const jar = loadJar('115')
  if (!p115HasLogin(jar)) return { ok: false, entries: [], error: '请先扫码登录 115 网盘' }
  try {
    const cid = await resolveP115Cid(dir, jar)
    const items = await fetchP115Items(cid, jar)
    const entries: PanEntry[] = []
    for (const it of items) {
      const itemPath = dir === '/' ? `/${it.name}` : `${dir}/${it.name}`
      if (it.dir) {
        entries.push({ id: it.id, name: it.name, type: 'folder', path: itemPath })
        continue
      }
      if (!isVideoFile(it.name)) continue
      const playId = it.pickCode || it.id
      entries.push({
        id: playId,
        name: it.name,
        type: 'video',
        path: itemPath,
        size: it.size,
        mtime: it.mtime,
        url: panStreamUrl('115', playId)
      })
    }
    return { ok: true, entries: sortEntries(entries), title: dir }
  } catch (e) {
    return {
      ok: false,
      entries: [],
      error: (e as Error)?.name === 'AbortError' ? '读取 115 网盘目录超时' : (e as Error)?.message || '读取 115 网盘目录失败'
    }
  }
}

async function resolveP115Download(pickCode: string, force = false): Promise<string> {
  if (!pickCode) throw new Error('115 网盘文件 pickcode 为空')
  const hit = p115DlinkCache.get(pickCode)
  if (!force && hit && Date.now() - hit.at < 30 * 60 * 1000) return hit.url
  const jar = loadJar('115')
  if (!p115HasLogin(jar)) throw new Error('未登录 115 网盘')
  const key = randomBytes(16)
  const encoded = p115Encode(JSON.stringify({ pickcode: pickCode }), key)
  const body = new URLSearchParams({ data: encoded })
  const { res, data } = await fetchJsonWithTimeout(
    `https://proapi.115.com/app/chrome/downurl?t=${Math.floor(Date.now() / 1000)}`,
    {
      method: 'POST',
      headers: p115Headers({ 'Content-Type': 'application/x-www-form-urlencoded' }),
      body: body.toString(),
      jar,
      timeout: 20000
    }
  )
  if (res.status === 401 || res.status === 403 || data.state === false) {
    const code = num(data.errno ?? data.errcode)
    if (res.status === 401 || res.status === 403 || code === 99 || /登录/.test(String(data.error ?? data.message ?? ''))) {
      clearAuth('115')
      throw new Error('115 网盘登录已失效，请重新扫码登录')
    }
    throw new Error(String(data.error ?? data.message ?? '') || '获取 115 网盘播放地址失败')
  }
  const encodedData = typeof data.data === 'string' ? data.data : ''
  if (!encodedData) throw new Error('115 网盘没有返回可播放地址')
  const decoded = JSON.parse(p115Decode(encodedData, key)) as Record<string, unknown>
  const first = Object.values(decoded)[0] as Record<string, unknown> | undefined
  const urlObj = first?.url as Record<string, unknown> | undefined
  const url = String(urlObj?.url ?? first?.url ?? '').trim()
  if (!/^https?:\/\//i.test(url)) throw new Error('115 网盘没有返回可播放地址')
  p115DlinkCache.set(pickCode, { url, at: Date.now() })
  return url
}

/* ---- 阿里云盘 ---- */

const ALI_API = 'https://api.aliyundrive.com'
const ALI_PASSPORT = 'https://passport.aliyundrive.com'
const ALI_REFERER = 'https://www.aliyundrive.com/'
const ALI_X_PUBLIC_KEY =
  '04d9d2319e0480c840efeeb75751b86d0db0c5b9e72c6260a1d846958adceaf9dee789cab7472741d23aafc1a9c591f72e7ee77578656e6c8588098dea1488ac2a'
const ALI_X_SIGNATURE =
  'f4b7bed5d8524a04051bd2da876dd79afe922b8205226d65855d02b267422adb1e0d8a816b021eaf5c36d101892180f79df655c5712b348c2a540ca136e6b22001'

function aliyunHasLogin(jar: CookieJar): boolean {
  return Boolean(jar.refreshToken || jar.accessToken)
}

function aliyunApiHeaders(jar: CookieJar, extra: Record<string, string> = {}): Record<string, string> {
  return {
    'User-Agent': UA_ALIYUN,
    Referer: ALI_REFERER,
    Origin: 'https://www.aliyundrive.com',
    'x-canary': 'client=Android,app=adrive,version=v5.8.0',
    'x-device-id': jar.deviceId || '',
    'x-signature': ALI_X_SIGNATURE,
    ...(jar.accessToken ? { Authorization: `Bearer ${jar.accessToken}` } : {}),
    ...extra
  }
}

async function aliyunFetchJson(
  url: string,
  opts: {
    method?: string
    headers?: Record<string, string>
    body?: string
    jar?: CookieJar
    timeout?: number
    redirect?: 'follow' | 'manual'
  } = {},
  retries = 1
): Promise<{ res: Response; text: string; data: Record<string, unknown> }> {
  let last: unknown
  for (let i = 0; i <= retries; i += 1) {
    const ac = new AbortController()
    const timer = setTimeout(() => ac.abort(), opts.timeout ?? 15000)
    const headers: Record<string, string> = { ...(opts.headers ?? {}) }
    if (opts.jar) {
      const ck = cookieHeader(opts.jar)
      if (ck) headers.Cookie = ck
    }
    try {
      const res = await net.fetch(url, {
        method: opts.method ?? 'GET',
        headers,
        body: opts.body,
        redirect: opts.redirect ?? 'follow',
        signal: ac.signal
      })
      if (opts.jar) absorbCookies(res, opts.jar)
      const text = await res.text()
      return { res, text, data: parseJsonLoose(text) }
    } catch (e) {
      last = e
      if (i < retries) await new Promise((r) => setTimeout(r, 600))
    } finally {
      clearTimeout(timer)
    }
  }
  throw last
}

function aliyunApplyToken(
  jar: CookieJar,
  data: Record<string, unknown>,
  fallback: {
    refreshToken?: string
    userName?: string
    avatar?: string
    userId?: string
    driveId?: string
  } = {}
): CookieJar {
  const pick = (a: string, b: string): string => String(data[a] ?? data[b] ?? '').trim()
  const accessToken = pick('access_token', 'accessToken') || jar.accessToken || ''
  const refreshToken = pick('refresh_token', 'refreshToken') || fallback.refreshToken || jar.refreshToken || ''
  const driveId = pick('default_drive_id', 'defaultDriveId') || fallback.driveId || jar.driveId || ''
  const userId = pick('user_id', 'userId') || fallback.userId || jar.userId || ''
  const userName =
    pick('nick_name', 'nickName') ||
    pick('user_name', 'userName') ||
    fallback.userName ||
    jar.userName ||
    ''
  const avatar = pick('avatar', 'avatar') || fallback.avatar || jar.avatar || ''
  const next: CookieJar = {
    ...jar,
    accessToken,
    refreshToken,
    driveId,
    userId,
    userName,
    avatar,
    deviceId: jar.deviceId || randomUUID().replace(/-/g, '')
  }
  saveJar('aliyun', next)
  if (userName || avatar || userId) {
    patchAccount('aliyun', {
      userName: userName || undefined,
      avatar: avatar || undefined,
      uk: userId || undefined
    })
  }
  return next
}

async function aliyunRefreshToken(
  refreshToken: string,
  fallback: {
    userName?: string
    avatar?: string
    userId?: string
    driveId?: string
  } = {}
): Promise<CookieJar> {
  if (!refreshToken) throw new Error('阿里云盘登录凭证为空，请重新扫码登录')
  const { res, data } = await aliyunFetchJson(`${ALI_API}/v2/account/token`, {
    method: 'POST',
    headers: {
      'User-Agent': UA_WEB,
      Referer: ALI_REFERER,
      Origin: 'https://www.aliyundrive.com',
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ grant_type: 'refresh_token', refresh_token: refreshToken }),
    timeout: 15000
  })
  const accessToken = String(data.access_token ?? data.accessToken ?? '').trim()
  if (res.status >= 400 || !accessToken) {
    throw new Error(
      String(data.message ?? data.error_description ?? '').trim() || '刷新阿里云盘登录凭证失败'
    )
  }
  return aliyunApplyToken(loadJar('aliyun'), data, { ...fallback, refreshToken })
}

async function aliyunCreateSession(jar: CookieJar): Promise<void> {
  if (!jar.accessToken) return
  await aliyunFetchJson(`${ALI_API}/users/v1/users/device/create_session`, {
    method: 'POST',
    headers: aliyunApiHeaders(jar, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({
      deviceName: 'MovieSMX',
      modelName: 'Windows',
      pubKey: ALI_X_PUBLIC_KEY
    }),
    timeout: 15000
  })
}

async function aliyunApi(
  path: string,
  body: Record<string, unknown>,
  timeout = 20000
): Promise<Record<string, unknown>> {
  let jar = loadJar('aliyun')
  if (!jar.accessToken) {
    if (!jar.refreshToken) throw new Error('请先扫码登录阿里云盘')
    try {
      jar = await aliyunRefreshToken(jar.refreshToken)
    } catch {
      clearAuth('aliyun')
      throw new Error('阿里云盘登录已失效，请重新扫码登录')
    }
  }
  let refreshed = false
  let sessionTried = false
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const { res, data } = await aliyunFetchJson(`${ALI_API}${path}`, {
      method: 'POST',
      headers: aliyunApiHeaders(jar, { 'Content-Type': 'application/json' }),
      body: JSON.stringify(body ?? {}),
      timeout
    })
    const code = String(data.code ?? '').trim()
    const msg = String(data.message ?? data.msg ?? '').trim()
    if (code === 'AccessTokenInvalid' || (res.status === 401 && !/device/i.test(msg))) {
      if (refreshed || !jar.refreshToken) {
        clearAuth('aliyun')
        throw new Error('阿里云盘登录已失效，请重新扫码登录')
      }
      try {
        jar = await aliyunRefreshToken(jar.refreshToken)
        refreshed = true
        continue
      } catch {
        clearAuth('aliyun')
        throw new Error('阿里云盘登录已失效，请重新扫码登录')
      }
    }
    if (
      code === 'DeviceSessionSignatureInvalid' ||
      code === 'UserDeviceOffline' ||
      /not found device info/i.test(msg)
    ) {
      if (sessionTried) throw new Error(msg || '阿里云盘设备会话异常，请退出登录后重试')
      sessionTried = true
      await aliyunCreateSession(jar)
      continue
    }
    if (res.status >= 400 || code) {
      throw new Error(msg || `阿里云盘请求失败（${res.status}）`)
    }
    return data
  }
  throw new Error('阿里云盘请求失败，请稍后重试')
}

async function aliyunRefreshAccount(jarOverride?: CookieJar): Promise<PanAccount> {
  const jar = jarOverride ?? loadJar('aliyun')
  if (!aliyunHasLogin(jar)) return { loggedIn: false }
  try {
    const raw = await aliyunApi('/v2/user/get', {})
    const info =
      raw.data && typeof raw.data === 'object' && !Array.isArray(raw.data)
        ? (raw.data as Record<string, unknown>)
        : raw
    let quotaUsed: number | undefined
    let quotaTotal: number | undefined
    try {
      const cap = await aliyunApi('/adrive/v1/user/driveCapacityDetails', {})
      const c =
        cap.data && typeof cap.data === 'object' && !Array.isArray(cap.data)
          ? (cap.data as Record<string, unknown>)
          : cap
      quotaUsed = num(c.drive_used_size ?? c.driveUsedSize)
      quotaTotal = num(c.drive_total_size ?? c.driveTotalSize)
    } catch {
      /* 容量信息可选 */
    }
    const prev = accountRecord('aliyun')
    const userName =
      String(info.nick_name ?? info.nickName ?? info.user_name ?? info.userName ?? '').trim() ||
      prev.userName ||
      '阿里云盘用户'
    const avatar = String(info.avatar ?? '').trim()
    const uk = String(info.user_id ?? info.userId ?? prev.uk ?? '').trim()
    const driveId = String(info.default_drive_id ?? info.defaultDriveId ?? '').trim()
    patchAccount('aliyun', {
      userName,
      avatar: avatar || prev.avatar,
      uk: uk || prev.uk,
      quotaUsed,
      quotaTotal
    })
    const latest = loadJar('aliyun')
    const next: CookieJar = {
      ...latest,
      userId: latest.userId || uk,
      driveId: latest.driveId || driveId
    }
    if (next.userId !== latest.userId || next.driveId !== latest.driveId) {
      saveJar('aliyun', next)
    }
    return {
      loggedIn: true,
      provider: 'aliyun',
      userName,
      avatar: avatar || prev.avatar,
      uk: uk || prev.uk,
      quotaUsed,
      quotaTotal
    }
  } catch (e) {
    const msg = (e as Error)?.message || ''
    if (/登录已失效/.test(msg)) {
      clearAuth('aliyun')
      return { loggedIn: false }
    }
    const prev = accountRecord('aliyun')
    return { ...accountFromStore('aliyun'), userName: prev.userName || '阿里云盘用户' }
  }
}

async function aliyunStatus(): Promise<PanAccount> {
  const jar = loadJar('aliyun')
  if (!aliyunHasLogin(jar)) return { loggedIn: false }
  const cur = accountRecord('aliyun')
  if (cur.userName) return accountFromStore('aliyun')
  return aliyunRefreshAccount(jar)
}

async function aliyunQrStart(): Promise<PanQrStart> {
  try {
    const jar: CookieJar = {}
    const headers = {
      'User-Agent': UA_WEB,
      Referer: ALI_REFERER,
      Origin: 'https://www.aliyundrive.com'
    }
    const { data } = await aliyunFetchJson(
      `${ALI_PASSPORT}/newlogin/qrcode/generate.do?${new URLSearchParams({ appName: 'aliyun_drive' })}`,
      { headers, jar, timeout: 15000 }
    )
    const content =
      data.content && typeof data.content === 'object' && !Array.isArray(data.content)
        ? (data.content as Record<string, unknown>)
        : {}
    const d =
      content.data && typeof content.data === 'object' && !Array.isArray(content.data)
        ? (content.data as Record<string, unknown>)
        : {}
    const codeContent = String(d.codeContent ?? '').trim()
    const ck = String(d.ck ?? '').trim()
    if (!codeContent || d.t === undefined || !ck) {
      return { ok: false, error: String(data.message ?? '').trim() || '生成阿里云盘登录二维码失败' }
    }
    const form: Record<string, string> = {}
    for (const [k, v] of Object.entries(d)) {
      if (v !== undefined && v !== null) form[k] = String(v)
    }
    const token = newQrKey('ali')
    qrSessions.set(token, { provider: 'aliyun', aliData: form, jar, createdAt: Date.now() })
    return { ok: true, token, qr: qrDataUrl(codeContent) }
  } catch (e) {
    return { ok: false, error: (e as Error)?.message || '网络异常，无法获取阿里云盘二维码' }
  }
}

function decodeAliyunBizExt(raw: string): string {
  const buf = Buffer.from(raw, 'base64')
  const utf8 = buf.toString('utf8')
  if (!utf8.includes('\uFFFD')) return utf8
  try {
    return new TextDecoder('gb18030').decode(buf)
  } catch {
    return utf8
  }
}

async function aliyunQrPoll(session: QrSession): Promise<PanQrPoll> {
  const jar = session.jar ?? {}
  const headers = {
    'User-Agent': UA_WEB,
    Referer: ALI_REFERER,
    Origin: 'https://www.aliyundrive.com',
    'Content-Type': 'application/x-www-form-urlencoded'
  }
  const { data } = await aliyunFetchJson(
    `${ALI_PASSPORT}/newlogin/qrcode/query.do?${new URLSearchParams({ appName: 'aliyun_drive' })}`,
    {
      method: 'POST',
      headers,
      body: new URLSearchParams(session.aliData ?? {}).toString(),
      jar,
      timeout: 12000
    }
  )
  const content =
    data.content && typeof data.content === 'object' && !Array.isArray(data.content)
      ? (data.content as Record<string, unknown>)
      : {}
  const d =
    content.data && typeof content.data === 'object' && !Array.isArray(content.data)
      ? (content.data as Record<string, unknown>)
      : {}
  const status = String(d.qrCodeStatus ?? '').toUpperCase()
  if (status === 'NEW') return { status: 'waiting' }
  if (status === 'SCANED' || status === 'SCANNED') return { status: 'scanned' }
  if (status === 'EXPIRED' || status === 'CANCELED') {
    return { status: 'expired', error: '二维码已过期，请刷新' }
  }
  if (status !== 'CONFIRMED') return { status: 'waiting' }
  const bizRaw = String(d.bizExt ?? '').trim()
  if (!bizRaw) return { status: 'error', error: '阿里云盘登录返回信息为空，请刷新重试' }
  let biz: Record<string, unknown> = {}
  try {
    const parsed = JSON.parse(decodeAliyunBizExt(bizRaw)) as unknown
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      biz = parsed as Record<string, unknown>
    }
  } catch {
    return { status: 'error', error: '阿里云盘登录信息解析失败，请刷新重试' }
  }
  const lrRaw = biz.pds_login_result
  const lr =
    lrRaw && typeof lrRaw === 'object' && !Array.isArray(lrRaw)
      ? (lrRaw as Record<string, unknown>)
      : biz
  const refreshToken = String(lr.refreshToken ?? lr.refresh_token ?? biz.refreshToken ?? '').trim()
  if (!refreshToken) return { status: 'error', error: '阿里云盘登录凭证为空，请刷新重试' }
  const fallback = {
    userName: String(lr.nickName ?? lr.nick_name ?? lr.userName ?? lr.user_name ?? '').trim(),
    avatar: String(lr.avatar ?? '').trim(),
    userId: String(lr.userId ?? lr.user_id ?? '').trim(),
    driveId: String(
      lr.defaultDriveId ?? lr.default_drive_id ?? lr.resourceDriveId ?? lr.resource_drive_id ?? ''
    ).trim()
  }
  try {
    const tokenJar = await aliyunRefreshToken(refreshToken, fallback)
    if (fallback.userName || fallback.avatar || fallback.userId) {
      patchAccount('aliyun', {
        userName: fallback.userName || undefined,
        avatar: fallback.avatar || undefined,
        uk: fallback.userId || undefined
      })
    }
    if (tokenJar) await aliyunRefreshAccount(tokenJar)
  } catch (e) {
    return {
      status: 'error',
      error: (e as Error)?.message || '阿里云盘登录换取凭证失败，请刷新重试'
    }
  }
  return { status: 'confirmed', account: accountFromStore('aliyun') }
}

interface AliyunRawItem {
  id: string
  name: string
  dir: boolean
  size?: number
  mtime?: number
  thumb?: string
}

function aliyunRowToItem(raw: unknown): AliyunRawItem | null {
  if (!raw || typeof raw !== 'object') return null
  const it = raw as Record<string, unknown>
  const id = String(it.file_id ?? it.fileId ?? '').trim()
  const name = String(it.name ?? '').trim()
  if (!id || !name) return null
  const type = String(it.type ?? '').toLowerCase()
  const isDir = type === 'folder' || String(it.category ?? '').toLowerCase() === 'folder'
  let mtime: number | undefined
  const t = it.updated_at ?? it.updatedAt
  if (typeof t === 'string' && t.trim()) {
    const parsed = Date.parse(t)
    if (Number.isFinite(parsed)) mtime = parsed
  } else {
    const n = num(t)
    if (n !== undefined) mtime = n < 1e12 ? n * 1000 : n
  }
  const thumb = String(it.thumbnail ?? it.thumb ?? '').trim()
  return {
    id,
    name,
    dir: isDir,
    size: num(it.size),
    mtime,
    thumb: /^https?:\/\//i.test(thumb) ? thumb : undefined
  }
}

async function fetchAliyunItems(parentId: string): Promise<AliyunRawItem[]> {
  const jar = loadJar('aliyun')
  if (!jar.driveId) throw new Error('阿里云盘缺少网盘 ID，请退出登录后重新扫码')
  const items: AliyunRawItem[] = []
  const seen = new Set<string>()
  let marker = ''
  for (let page = 0; page < 100; page += 1) {
    const q = new URLSearchParams({
      jsonmask:
        'next_marker,items(name,file_id,drive_id,type,size,created_at,updated_at,category,file_extension,parent_file_id,mime_type,starred,thumbnail,url)'
    })
    const body: Record<string, unknown> = {
      drive_id: jar.driveId,
      parent_file_id: parentId || 'root',
      limit: 200,
      order_by: 'updated_at',
      order_direction: 'DESC',
      fields: '*',
      image_thumbnail_process: 'image/resize,w_400/format,jpeg',
      video_thumbnail_process: 'video/snapshot,t_0,f_jpg,ar_auto,w_800',
      url_expire_sec: 14400
    }
    if (marker) body.marker = marker
    const raw = await aliyunApi(`/adrive/v3/file/list?${q}`, body)
    const payload =
      raw.data && typeof raw.data === 'object' && !Array.isArray(raw.data)
        ? (raw.data as Record<string, unknown>)
        : raw
    const list = Array.isArray(payload.items)
      ? payload.items
      : Array.isArray(raw.items)
        ? raw.items
        : []
    let fresh = 0
    for (const row of list) {
      const item = aliyunRowToItem(row)
      if (!item || seen.has(item.id)) continue
      seen.add(item.id)
      items.push(item)
      fresh += 1
    }
    const nextMarker = String(payload.next_marker ?? raw.next_marker ?? '').trim()
    if (!nextMarker || list.length === 0 || fresh === 0) break
    marker = nextMarker
  }
  return items
}

async function resolveAliyunId(dir: string): Promise<string> {
  if (dir === '/') return 'root'
  const cached = dirIdCache.get(`aliyun:${dir}`)
  if (cached) return cached
  let parent = 'root'
  let walk = ''
  for (const seg of dir.split('/').filter(Boolean)) {
    walk += `/${seg}`
    const hitCached = dirIdCache.get(`aliyun:${walk}`)
    if (hitCached) {
      parent = hitCached
      continue
    }
    const items = await fetchAliyunItems(parent)
    const found = items.find((it) => it.dir && it.name === seg)
    if (!found) throw new Error(`阿里云盘里找不到目录：${seg}`)
    parent = found.id
    dirIdCache.set(`aliyun:${walk}`, parent)
  }
  return parent
}

async function aliyunList(dirInput: string): Promise<PanBrowseResult> {
  const dir = normalizeDir(dirInput)
  const jar = loadJar('aliyun')
  if (!aliyunHasLogin(jar)) return { ok: false, entries: [], error: '请先扫码登录阿里云盘' }
  try {
    const parentId = await resolveAliyunId(dir)
    const items = await fetchAliyunItems(parentId)
    const entries: PanEntry[] = []
    for (const it of items) {
      const itemPath = dir === '/' ? `/${it.name}` : `${dir}/${it.name}`
      if (it.dir) {
        entries.push({ id: it.id, name: it.name, type: 'folder', path: itemPath })
        continue
      }
      if (!isVideoFile(it.name)) continue
      entries.push({
        id: it.id,
        name: it.name,
        type: 'video',
        path: itemPath,
        size: it.size,
        mtime: it.mtime,
        url: panStreamUrl('aliyun', it.id),
        thumb: it.thumb ? panThumbUrlFor('aliyun', it.thumb) : undefined
      })
    }
    return { ok: true, entries: sortEntries(entries), title: dir }
  } catch (e) {
    return {
      ok: false,
      entries: [],
      error:
        (e as Error)?.name === 'AbortError'
          ? '读取阿里云盘目录超时'
          : (e as Error)?.message || '读取阿里云盘目录失败'
    }
  }
}

async function resolveAliyunDownload(fileId: string, force = false): Promise<string> {
  if (!fileId) throw new Error('阿里云盘文件 ID 为空')
  const hit = aliyunDlinkCache.get(fileId)
  if (!force && hit && Date.now() - hit.at < 2 * 60 * 60 * 1000) return hit.url
  const jar = loadJar('aliyun')
  if (!aliyunHasLogin(jar)) throw new Error('未登录阿里云盘')
  if (!jar.driveId) throw new Error('阿里云盘缺少网盘 ID，请退出登录后重新扫码')
  const raw = await aliyunApi('/v2/file/get_download_url', {
    drive_id: jar.driveId,
    file_id: fileId,
    expire_sec: 14400
  })
  const payload =
    raw.data && typeof raw.data === 'object' && !Array.isArray(raw.data)
      ? (raw.data as Record<string, unknown>)
      : raw
  const url = String(payload.url ?? raw.url ?? '').trim()
  if (!/^https?:\/\//i.test(url)) throw new Error('阿里云盘没有返回可播放地址')
  aliyunDlinkCache.set(fileId, { url, at: Date.now() })
  return url
}

/* ---- 对外统一分发 ---- */

export async function panStatus(providerInput?: string): Promise<PanAccount> {
  const provider = asProvider(providerInput)
  if (provider === 'quark') return quarkStatus()
  if (provider === '115') return p115Status()
  if (provider === 'aliyun') return aliyunStatus()
  return baiduStatus()
}

export async function panQrStart(providerInput?: string): Promise<PanQrStart> {
  const provider = asProvider(providerInput)
  if (provider === 'quark') return quarkQrStart()
  if (provider === '115') return p115QrStart()
  if (provider === 'aliyun') return aliyunQrStart()
  return baiduQrStart()
}

export async function panQrPoll(tokenInput: string): Promise<PanQrPoll> {
  const key = String(tokenInput ?? '').trim()
  const session = qrSessions.get(key)
  if (!session) return { status: 'expired', error: '二维码已失效，请刷新' }
  if (Date.now() - session.createdAt > 8 * 60 * 1000) {
    qrSessions.delete(key)
    return { status: 'expired', error: '二维码已过期，请刷新' }
  }
  try {
    if (session.provider === 'quark') {
      const result = await quarkQrPoll(session)
      if (result.status === 'confirmed' || result.status === 'expired' || result.status === 'error') {
        qrSessions.delete(key)
      }
      return result
    }
    if (session.provider === '115') {
      const result = await p115QrPoll(session)
      if (result.status === 'confirmed' || result.status === 'expired' || result.status === 'error') {
        qrSessions.delete(key)
      }
      return result
    }
    if (session.provider === 'aliyun') {
      const result = await aliyunQrPoll(session)
      if (result.status === 'confirmed' || result.status === 'expired' || result.status === 'error') {
        qrSessions.delete(key)
      }
      return result
    }
    return baiduQrPoll(key)
  } catch (e) {
    const name = (e as Error)?.name
    if (name === 'AbortError') return { status: 'waiting' }
    return { status: 'error', error: (e as Error)?.message || '网络异常，请稍后重试' }
  }
}

export function panLogout(providerInput?: string): PanAccount {
  clearAuth(asProvider(providerInput))
  return { loggedIn: false }
}

export async function panList(providerInput?: string, dirInput = ''): Promise<PanBrowseResult> {
  const provider = asProvider(providerInput)
  if (provider === 'quark') return quarkList(String(dirInput ?? ''))
  if (provider === '115') return p115List(String(dirInput ?? ''))
  if (provider === 'aliyun') return aliyunList(String(dirInput ?? ''))
  return baiduList(String(dirInput ?? ''))
}

/* ------------------------------------------------------------ 播放代理 mxpan:// */

export function panStreamUrl(provider: PanProvider, id: string): string {
  return `${SCHEME}://stream/${provider}/${Buffer.from(id, 'utf8').toString('base64url')}`
}

function panThumbUrl(raw: string): string {
  return `${SCHEME}://thumb/${Buffer.from(raw, 'utf8').toString('base64url')}`
}

function panThumbUrlFor(provider: PanProvider, raw: string): string {
  return `${SCHEME}://thumb/${provider}/${Buffer.from(raw, 'utf8').toString('base64url')}`
}

async function resolveDlink(fsId: string, force = false): Promise<string> {
  const jar = loadJar('baidu')
  if (!jar.BDUSS) throw new Error('未登录百度网盘')
  const hit = dlinkCache.get(fsId)
  if (!force && hit && Date.now() - hit.at < 2 * 60 * 60 * 1000) return hit.url
  let bdstoken = await getBdstoken(jar)
  if (!bdstoken) {
    await refreshAccountInfo()
    bdstoken = await getBdstoken(jar)
  }
  if (!bdstoken) throw new Error('百度网盘登录状态异常，请退出登录后重新扫码')
  const params = new URLSearchParams({
    dlink: '1',
    fsids: `[${fsId}]`,
    bdstoken,
    clienttype: '0',
    app_id: APP_ID,
    web: '1'
  })
  const url = `https://pan.baidu.com/api/filemetas?${params.toString()}`
  const { text } = await fetchBaidu(url, {
    jar,
    headers: { Referer: 'https://pan.baidu.com/disk/home' },
    timeout: 15000
  })
  const data = parseJsonLoose(text)
  const errno = num(data.errno)
  if (errno !== 0) {
    if (errno === -6) clearAuth('baidu')
    throw new Error(baiduErrorText(data, '获取播放地址失败'))
  }
  const info = Array.isArray(data.info) ? data.info : Array.isArray(data.list) ? data.list : []
  const first = info[0]
  const dlink =
    first && typeof first === 'object' ? String((first as Record<string, unknown>).dlink ?? '').trim() : ''
  if (!/^https?:\/\//i.test(dlink)) throw new Error('百度网盘没有返回可播放地址')
  dlinkCache.set(fsId, { url: dlink, at: Date.now() })
  return dlink
}

async function fetchMedia(
  url: string,
  method: string,
  range: string | null,
  signal?: AbortSignal,
  provider: PanProvider = 'baidu'
): Promise<Response> {
  const jar = loadJar(provider)
  const ck = cookieHeader(jar)
  const agents =
    provider === 'quark'
      ? [UA_QUARK, UA_WEB]
      : provider === '115'
        ? [UA_115, UA_MEDIA]
        : provider === 'aliyun'
          ? [UA_WEB, UA_ALIYUN]
          : [UA_MEDIA, UA_NETDISK, UA_WEB]
  const referer =
    provider === 'quark'
      ? 'https://pan.quark.cn/'
      : provider === '115'
        ? 'https://115.com/'
        : provider === 'aliyun'
          ? 'https://www.aliyundrive.com/'
          : 'https://pan.baidu.com/'
  let last: Response | null = null
  for (let i = 0; i < agents.length; i += 1) {
    const headers: Record<string, string> = {
      'User-Agent': agents[i]!,
      Referer: referer
    }
    if (provider === 'quark') headers.Origin = QUARK_ORIGIN
    if (provider === '115') headers.Origin = 'https://115.com'
    if (range) headers.Range = range
    if (ck && provider !== 'aliyun') headers.Cookie = ck
    const reqInit: RequestInit = { method, headers, redirect: 'follow', signal }
    const res = provider === 'aliyun' ? await net.fetch(url, reqInit) : await fetch(url, reqInit)
    last = res
    if (res.ok || res.status === 206) return res
    const retryable = res.status === 401 || res.status === 403 || res.status === 404 || res.status === 410
    if (!retryable || i === agents.length - 1) return res
    try {
      await res.body?.cancel()
    } catch {
      /* ignore */
    }
  }
  return last as Response
}

function guessVideoType(url: string): string {
  const ext = extname(new URL(url).pathname).toLowerCase()
  const map: Record<string, string> = {
    '.mp4': 'video/mp4',
    '.m4v': 'video/mp4',
    '.mkv': 'video/x-matroska',
    '.webm': 'video/webm',
    '.mov': 'video/quicktime',
    '.ts': 'video/mp2t',
    '.flv': 'video/x-flv',
    '.avi': 'video/x-msvideo'
  }
  return map[ext] ?? 'video/mp4'
}

export function registerPanScheme(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: SCHEME,
      privileges: { standard: true, secure: true, supportFetchAPI: true, bypassCSP: true, stream: true, corsEnabled: true }
    }
  ])
}

export function installPanProtocol(): void {
  protocol.handle(SCHEME, async (req) => {
    try {
      if (req.method === 'OPTIONS') {
        return new Response(null, {
          status: 204,
          headers: {
            'access-control-allow-origin': '*',
            'access-control-allow-methods': 'GET, HEAD, OPTIONS',
            'access-control-allow-headers': '*',
            'access-control-expose-headers': 'Content-Range, Content-Length, Accept-Ranges, Content-Type'
          }
        })
      }
      const u = new URL(req.url)
      const action = u.hostname
      const key = decodeURIComponent(u.pathname.replace(/^\/+/, ''))
      if (action === 'thumb') {
        let provider: PanProvider = 'baidu'
        let keyPart = key
        const prefixed = key.match(/^(baidu|quark|115|aliyun)\/(.+)$/)
        if (prefixed) {
          provider = asProvider(prefixed[1])
          keyPart = prefixed[2]!
        }
        const target = Buffer.from(keyPart, 'base64url').toString('utf8')
        if (!/^https?:\/\//i.test(target)) return new Response('bad request', { status: 400 })
        const jar = loadJar(provider)
        const ck = cookieHeader(jar)
        const variants =
          provider === 'quark'
            ? [{ ua: UA_QUARK, ref: 'https://pan.quark.cn/' }]
            : provider === '115'
              ? [{ ua: UA_115, ref: 'https://115.com/' }]
              : provider === 'aliyun'
                ? [
                    { ua: UA_WEB, ref: 'https://www.aliyundrive.com/' },
                    { ua: UA_ALIYUN, ref: 'https://www.aliyundrive.com/' }
                  ]
                : [
                    { ua: UA_NETDISK, ref: 'https://yun.baidu.com/' },
                    { ua: UA_MEDIA, ref: 'https://pan.baidu.com/' },
                    { ua: UA_WEB, ref: 'https://pan.baidu.com/' }
                  ]
        let res: Response | null = null
        for (let i = 0; i < variants.length; i += 1) {
          const headers: Record<string, string> = {
            'User-Agent': variants[i]!.ua,
            Referer: variants[i]!.ref
          }
          if (ck && provider !== 'aliyun') headers.Cookie = ck
          const r =
            provider === 'aliyun'
              ? await net.fetch(target, { headers, redirect: 'follow' })
              : await fetch(target, { headers, redirect: 'follow' })
          res = r
          if (r.ok) break
          if (i === variants.length - 1) break
          try {
            await r.body?.cancel()
          } catch {
            /* ignore */
          }
        }
        if (!res || !res.ok) return new Response('thumb error', { status: res?.status ?? 502 })
        const out = new Headers()
        const ct = res.headers.get('content-type')
        if (ct) out.set('content-type', ct)
        out.set('cache-control', 'max-age=1800')
        out.set('access-control-allow-origin', '*')
        return new Response(res.body, { status: 200, headers: out })
      }
      if (action !== 'stream') return new Response('not found', { status: 404 })
      let streamProvider: PanProvider = 'baidu'
      let streamKey = key
      const streamPrefixed = key.match(/^(baidu|quark|115|aliyun)\/(.+)$/)
      if (streamPrefixed) {
        streamProvider = asProvider(streamPrefixed[1])
        streamKey = streamPrefixed[2]!
      }
      const fileId = Buffer.from(streamKey, 'base64url').toString('utf8')
      if (streamProvider === 'baidu' && !/^\d+$/.test(fileId)) {
        return new Response('bad request', { status: 400 })
      }
      if (streamProvider !== 'baidu' && !fileId) return new Response('bad request', { status: 400 })
      const method = req.method === 'HEAD' ? 'HEAD' : 'GET'
      const range = req.headers.get('range')
      const resolveUrl = (force: boolean): Promise<string> =>
        streamProvider === 'quark'
          ? resolveQuarkDownload(fileId, force)
          : streamProvider === '115'
            ? resolveP115Download(fileId, force)
            : streamProvider === 'aliyun'
              ? resolveAliyunDownload(fileId, force)
              : resolveDlink(fileId, force)
      let dlink = await resolveUrl(false)
      let res = await fetchMedia(dlink, method, range, req.signal, streamProvider)
      if (
        !(res.ok || res.status === 206) &&
        [401, 403, 404, 410].includes(res.status)
      ) {
        try {
          await res.body?.cancel()
        } catch {
          /* ignore */
        }
        if (streamProvider === 'baidu') dlinkCache.delete(fileId)
        else if (streamProvider === 'quark') quarkDlinkCache.delete(fileId)
        else if (streamProvider === '115') p115DlinkCache.delete(fileId)
        else aliyunDlinkCache.delete(fileId)
        dlink = await resolveUrl(true)
        res = await fetchMedia(dlink, method, range, req.signal, streamProvider)
      }
      if (!res.ok && res.status !== 206) {
        return new Response(`upstream ${res.status}`, { status: res.status })
      }
      const out = new Headers()
      for (const k of [
        'content-type',
        'content-length',
        'content-range',
        'accept-ranges',
        'last-modified',
        'etag'
      ]) {
        const v = res.headers.get(k)
        if (v) out.set(k, v)
      }
      if (!out.has('content-type')) out.set('content-type', guessVideoType(dlink))
      out.set('cache-control', 'no-store')
      out.set('access-control-allow-origin', '*')
      out.set('access-control-expose-headers', 'Content-Range, Content-Length, Accept-Ranges, Content-Type')
      return new Response(method === 'HEAD' ? null : res.body, { status: res.status, headers: out })
    } catch (e) {
      return new Response(String((e as Error)?.message || 'proxy error'), { status: 502 })
    }
  })
}