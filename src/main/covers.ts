import { net, protocol } from 'electron'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { dataDir } from './store'

/**
 * 封面走自己的协议 smximg://，先把图落到 data\covers，命中就直接给本地文件。
 * 站点图床经常不返回缓存头、还会换 CDN 地址，靠 Chromium 自带缓存在重启后基本白给，
 * 所以这里做一层磁盘缓存：同一张图一辈子只下一次。
 */
const SCHEME = 'smximg'

const MIME: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/avif': 'avif',
  'image/bmp': 'bmp'
}
const EXTS = ['jpg', 'png', 'webp', 'gif', 'avif', 'bmp']
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const MAX_FILES = 4000

let cacheRoot = ''
function cacheDir(): string {
  if (!cacheRoot) {
    cacheRoot = join(dataDir(), 'covers')
    mkdirSync(cacheRoot, { recursive: true })
  }
  return cacheRoot
}

function hashOf(target: string): string {
  return createHash('sha1').update(target).digest('hex')
}

function cachedPath(remote: string): string | null {
  const base = join(cacheDir(), hashOf(remote))
  for (const ext of EXTS) {
    const file = `${base}.${ext}`
    if (existsSync(file)) return file
  }
  return null
}

/** 缓存太多会吃盘，超过上限按最旧的清掉一半 */
function prune(): void {
  try {
    const files = readdirSync(cacheDir()).map((name) => {
      const full = join(cacheDir(), name)
      let at = 0
      try {
        at = statSync(full).mtimeMs
      } catch {
        /* ignore */
      }
      return { full, at }
    })
    if (files.length <= MAX_FILES) return
    files.sort((a, b) => a.at - b.at)
    for (const f of files.slice(0, files.length - MAX_FILES)) {
      try {
        unlinkSync(f.full)
      } catch {
        /* ignore */
      }
    }
  } catch {
    /* ignore */
  }
}

function imageResponse(body: Buffer, type: string): Response {
  const bytes = new Uint8Array(body.byteLength)
  bytes.set(body)
  return new Response(bytes, {
    status: 200,
    headers: { 'content-type': type, 'cache-control': 'public, max-age=31536000, immutable' }
  })
}

export function registerImageScheme(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: SCHEME,
      privileges: { standard: true, secure: true, supportFetchAPI: true, bypassCSP: true, stream: true }
    }
  ])
}

export function installImageCache(): void {
  protocol.handle(SCHEME, async (req) => {
    let remote = ''
    let referer = ''
    try {
      const url = new URL(req.url)
      remote = url.searchParams.get('u') ?? ''
      referer = url.searchParams.get('r') ?? ''
    } catch {
      return new Response('bad url', { status: 400 })
    }
    if (!/^https?:\/\//i.test(remote)) return new Response('bad target', { status: 400 })

    const hit = cachedPath(remote)
    if (hit) {
      try {
        const ext = hit.slice(hit.lastIndexOf('.') + 1)
        const type = Object.keys(MIME).find((k) => MIME[k] === ext) ?? 'image/jpeg'
        return imageResponse(readFileSync(hit), type)
      } catch {
        /* 读坏了就重新下 */
      }
    }

    // 刚确认挂掉的图，一天内别再等它（死图床会把请求拖到超时）
    const failMark = join(cacheDir(), `${hashOf(remote)}.fail`)
    try {
      if (existsSync(failMark) && Date.now() - statSync(failMark).mtimeMs < 86400_000) {
        return new Response('cached miss', { status: 404 })
      }
    } catch {
      /* ignore */
    }

    // 有些图床开了防盗链：第一次不带 referer，失败了就拿图自己的域名再试一次
    const tries: (string | null)[] = [referer || null]
    try {
      const origin = new URL(remote).origin
      if (origin !== referer) tries.push(origin)
    } catch {
      /* ignore */
    }

    for (const ref of tries) {
      try {
        const headers: Record<string, string> = {
          'user-agent': UA,
          accept: 'image/avif,image/webp,image/apng,image/png,image/*,*/*;q=0.8'
        }
        if (ref) headers['referer'] = ref
        const res = await net.fetch(remote, { headers, signal: AbortSignal.timeout(9000) })
        if (!res.ok) continue
        const type = (res.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase()
        const buf = Buffer.from(await res.arrayBuffer())
        if (!buf.length) continue
        const ext = MIME[type]
        if (ext) {
          try {
            writeFileSync(`${join(cacheDir(), hashOf(remote))}.${ext}`, buf)
          } catch {
            /* 写不进去也不影响这次显示 */
          }
        }
        return imageResponse(buf, type.startsWith('image/') ? type : 'image/jpeg')
      } catch {
        /* 换个 referer 再试 */
      }
    }
    // 所有尝试都失败：留个记号，24 小时内不再重试
    try {
      writeFileSync(failMark, String(Date.now()))
    } catch {
      /* ignore */
    }
    return new Response('upstream error', { status: 404 })
  })
  prune()
}
