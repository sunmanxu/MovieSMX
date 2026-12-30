/**
 * 脚本/猫源源解析出播放地址时，经常同时返回一套请求头（User-Agent / Referer 等）。
 * 视频元素本身没法逐条设置请求头，这里按来源域临时登记，Electron 的 webRequest 在发请求时补上。
 */
interface HeaderRule {
  headers: Record<string, string>
  expiresAt: number
}

const RULES = new Map<string, HeaderRule>()
const TTL = 30 * 60_000
const SKIP = new Set(['host', 'content-length', 'connection', 'range', 'transfer-encoding'])

function cleanHeaders(raw: unknown): Record<string, string> {
  let obj = raw
  if (typeof obj === 'string') {
    try {
      obj = JSON.parse(obj)
    } catch {
      return {}
    }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return {}
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    if (typeof v !== 'string' || !v.trim() || !/^[a-z0-9-]+$/i.test(k)) continue
    if (SKIP.has(k.toLowerCase())) continue
    out[k] = v.trim()
  }
  return out
}

export function registerMediaHeaders(url: string, rawHeaders: unknown): void {
  const headers = cleanHeaders(rawHeaders)
  if (!Object.keys(headers).length) return
  try {
    const u = new URL(url)
    if (!/^https?:$/.test(u.protocol)) return
    if (/^(localhost|127\.0\.0\.1|\[::1\])$/i.test(u.hostname)) return
    RULES.set(u.origin, { headers, expiresAt: Date.now() + TTL })
    if (RULES.size > 300) {
      const now = Date.now()
      for (const [k, v] of RULES) if (v.expiresAt < now) RULES.delete(k)
    }
  } catch {
    /* ignore malformed url */
  }
}

export function getMediaHeaders(url: string): Record<string, string> | null {
  try {
    const u = new URL(url)
    const rule = RULES.get(u.origin)
    if (!rule) return null
    if (rule.expiresAt < Date.now()) {
      RULES.delete(u.origin)
      return null
    }
    return rule.headers
  } catch {
    return null
  }
}
