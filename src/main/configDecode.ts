import { createDecipheriv } from 'node:crypto'

/**
 * TVBox 生态里常见的订阅配置包装：
 * - 8 位字母数字 + `**` 前缀，后面接 Base64（常见于图片隐写）
 * - 2403 / 2423 一类的 16 进制 + AES-128-CBC 包装
 * - 纯 Base64 / 纯 16 进制
 * - 带 configKey 的 16 进制 + AES-128-ECB
 * 这里只做“解包”，不解析具体配置内容；解出来不像 JSON/XML/M3U 就原样返回，避免误伤正常文本。
 */

function looksLikeConfigText(text: string): boolean {
  const t = text.replace(/^\uFEFF/, '').trim()
  if (!t) return false
  return t.startsWith('{') || t.startsWith('[') || t.startsWith('<') || /^#EXTM3U/i.test(t)
}

function pad16(value: string): string {
  const trimmed = value.trim()
  if (trimmed.length > 16) return trimmed.slice(0, 16)
  return trimmed + '0'.repeat(16 - trimmed.length)
}

function tryBase64(input: string): string {
  const clean = input.replace(/\s+/g, '')
  if (clean.length < 8 || !/^[A-Za-z0-9+/=_-]+$/.test(clean)) return ''
  let s = clean.replace(/-/g, '+').replace(/_/g, '/')
  while (s.length % 4) s += '='
  try {
    return Buffer.from(s, 'base64').toString('utf8')
  } catch {
    return ''
  }
}

function tryHex(input: string): string {
  const clean = input.replace(/\s+/g, '').replace(/^0x/i, '')
  if (clean.length < 8 || clean.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(clean)) return ''
  try {
    return Buffer.from(clean, 'hex').toString('utf8')
  } catch {
    return ''
  }
}

function decryptCbc(hex: string, key: string, iv: string): string {
  const decipher = createDecipheriv('aes-128-cbc', Buffer.from(pad16(key), 'utf8'), Buffer.from(pad16(iv), 'utf8'))
  decipher.setAutoPadding(true)
  return Buffer.concat([decipher.update(Buffer.from(hex, 'hex')), decipher.final()]).toString('utf8')
}

function decryptEcb(hex: string, key: string): string {
  const decipher = createDecipheriv('aes-128-ecb', Buffer.from(pad16(key), 'utf8'), null)
  decipher.setAutoPadding(true)
  return Buffer.concat([decipher.update(Buffer.from(hex, 'hex')), decipher.final()]).toString('utf8')
}

/** TVBox / 猫影视 2423 包装：16 进制字符串里解码出来的明文以 `$#key#$` 开头和分隔，末尾 13 字节是 IV */
function decrypt2423(content: string): string {
  const hex = content.trim()
  if (!/^2423[0-9a-fA-F]+$/.test(hex)) return ''
  const keyEndMarker = hex.indexOf('2324')
  if (keyEndMarker < 0) return ''
  const dataStart = keyEndMarker + 4
  const dataEnd = hex.length - 26
  if (dataEnd <= dataStart) return ''
  const dataHex = hex.slice(dataStart, dataEnd)
  try {
    const decoded = Buffer.from(hex, 'hex').toString('utf8').toLowerCase()
    const keyStart = decoded.indexOf('$#')
    const keyEnd = decoded.indexOf('#$')
    if (keyStart < 0 || keyEnd <= keyStart) return ''
    const key = decoded.slice(keyStart + 2, keyEnd)
    const iv = decoded.slice(decoded.length - 13)
    return decryptCbc(dataHex, key, iv)
  } catch {
    return ''
  }
}

function decodeHiddenMarker(input: string): string {
  // 图片隐写常见形式：8 位随机字符 + `**` + Base64；二进制图片里前面的字节直接跳过。
  // 有可能 Base64 后面还跟着图片垃圾字节，所以优先只取连续的 Base64 段。
  const m = input.match(/[A-Za-z0-9]{8}\*\*/)
  if (!m || m.index === undefined) return ''
  const rest = input.slice(m.index + m[0].length)
  const run = rest.match(/[A-Za-z0-9+/=_-]{8,}/)?.[0] || ''
  for (const payload of [run, rest]) {
    if (!payload) continue
    const decoded = tryBase64(payload)
    if (looksLikeConfigText(decoded)) return decoded
  }
  return ''
}

function decodeDataUrl(input: string): string {
  const m = input.match(/^data:[^;]+;base64,([\s\S]+)$/i)
  if (!m) return ''
  try {
    const binary = Buffer.from(m[1].replace(/\s+/g, ''), 'base64').toString('latin1')
    const hidden = decodeHiddenMarker(binary)
    if (hidden) return hidden
    return looksLikeConfigText(binary) ? binary : ''
  } catch {
    return ''
  }
}

function configKeyFromUrl(sourceUrl?: string): string {
  if (!sourceUrl || !/^https?:\/\//i.test(sourceUrl)) return ''
  try {
    const u = new URL(sourceUrl)
    return u.searchParams.get('key') || u.searchParams.get('configKey') || u.searchParams.get('k') || ''
  } catch {
    return ''
  }
}

export function decodeConfigPayload(raw: string, sourceUrl?: string): string {
  const body = raw.replace(/^\uFEFF/, '').trim()
  if (!body || looksLikeConfigText(body)) return body

  const hidden = decodeHiddenMarker(body)
  if (hidden) return hidden

  const dataUrl = decodeDataUrl(body)
  if (dataUrl) return dataUrl

  if (/^2423[0-9a-fA-F]+$/i.test(body)) {
    const dec = decrypt2423(body)
    if (looksLikeConfigText(dec)) return dec
  }

  const b64 = tryBase64(body)
  if (looksLikeConfigText(b64)) return b64

  const hex = tryHex(body)
  if (looksLikeConfigText(hex)) return hex

  const key = configKeyFromUrl(sourceUrl)
  if (key && /^[0-9a-fA-F]+$/.test(body.replace(/\s+/g, '')) && body.replace(/\s+/g, '').length % 2 === 0) {
    try {
      const dec = decryptEcb(body.replace(/\s+/g, ''), key)
      if (looksLikeConfigText(dec)) return dec
    } catch {
      /* 不是这个 key 的 ECB 密文，忽略 */
    }
  }
  return body
}