import { app, net, protocol } from 'electron'
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  unlinkSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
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
/**
 * 同时下载上限：18 个采集站分属不同域名，Chromium 的 6 连接限制是按 host 算的，
 * 所以这里可以放开到 22 条并行；同一 host 仍会被网络栈自己排队，不会把图床打死。
 */
const MAX_DL = 22
/** 图床有的一点就回，有的一直挂着，慢的要给足时间，不然好图会被误判成死图 */
const DL_TIMEOUT = 12000
/** 软失败（超时/抖动）锁多久：短一点，切回分类就能立刻重试，不至于一直缺图 */
const SOFT_FAIL_TTL = 8_000

let running = 0
const waiters: (() => void)[] = []

async function takeSlot(): Promise<void> {
  if (running >= MAX_DL) await new Promise<void>((resolve) => waiters.push(resolve))
  running++
}

function freeSlot(): void {
  running--
  const next = waiters.shift()
  if (next) next()
}

type Fetched =
  | { ok: true; buf: Buffer; type: string }
  /** hard=图床明确拒绝（4xx），soft=超时/网络抖动，过一会儿还值得再试 */
  | { ok: false; hard: boolean }

/** net.fetch 的 signal 在某些图床上不生效，这里用 race 兜底，保证一定按时退出（含读 body） */
async function fetchImage(remote: string, referer: string | null): Promise<Fetched> {
  const ctl = new AbortController()
  let timer: NodeJS.Timeout | undefined
  const headers: Record<string, string> = {
    'user-agent': UA,
    accept: 'image/avif,image/webp,image/apng,image/png,image/*,*/*;q=0.8'
  }
  if (referer) headers['referer'] = referer
  const work = (async (): Promise<Fetched> => {
    const res = await net.fetch(remote, { headers, signal: ctl.signal })
    if (!res.ok) return { ok: false, hard: res.status >= 400 && res.status < 500 }
    const type = (res.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase()
    const buf = Buffer.from(await res.arrayBuffer())
    if (!buf.length) return { ok: false, hard: true }
    return { ok: true, buf, type }
  })()
  const guard = new Promise<Fetched>((resolve) => {
    timer = setTimeout(() => {
      ctl.abort()
      resolve({ ok: false, hard: false })
    }, DL_TIMEOUT)
  })
  try {
    return await Promise.race([work, guard])
  } catch {
    return { ok: false, hard: false }
  } finally {
    if (timer) clearTimeout(timer)
  }
}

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

/**
 * 内置封面池：打包时把漫威 / DC 的海报一起带走（约 3.6MB，130 张）。
 * 这两个分类的片子基本不变，图床却经常挂（采集站换 CDN、开防盗链），
 * 所以先认内置的那份——进分类零网络、零灰块，也不占用户磁盘。
 */
function bundledDirs(): string[] {
  const out: string[] = []
  if (process.resourcesPath) out.push(join(process.resourcesPath, 'ipcovers'))
  // 开发态：build/ipcovers 就在仓库里
  out.push(join(app.getAppPath(), 'build', 'ipcovers'))
  return out
}

function bundledPath(remote: string): string | null {
  const base = hashOf(remote)
  for (const dir of bundledDirs()) {
    for (const ext of EXTS) {
      const file = join(dir, `${base}.${ext}`)
      if (existsSync(file)) return file
    }
  }
  return null
}

/** 缓存太多会吃盘，超过上限按最旧的清掉一半 */
function prune(): void {
  try {
    const keep = pinned()
    const files = readdirSync(cacheDir()).map((name) => {
      const full = join(cacheDir(), name)
      let at = 0
      try {
        at = statSync(full).mtimeMs
      } catch {
        /* ignore */
      }
      return { full, name, at }
    })
    if (files.length <= MAX_FILES) return
    files.sort((a, b) => a.at - b.at)
    let budget = files.length - MAX_FILES
    for (const f of files) {
      if (budget <= 0) break
      // 漫威 / DC 的海报钉住：片子基本不变，删了下次还得重下
      if (keep.has(f.name.replace(/\.[^.]+$/, ''))) continue
      try {
        unlinkSync(f.full)
        budget--
      } catch {
        /* ignore */
      }
    }
  } catch {
    /* ignore */
  }
}

/**
 * 哪些封面不能删：漫威 / DC 分类池里的海报。
 * 这些片子一年也变不了几张，留着就是永久本地缓存，再进分类零网络。
 */
function pinned(): Set<string> {
  const out = new Set<string>()
  try {
    const raw = readFileSync(join(dataDir(), 'ip-cache.json'), 'utf8')
    const db = JSON.parse(raw) as Record<string, { items?: { pic?: string }[] }>
    for (const pool of Object.values(db ?? {})) {
      for (const v of pool?.items ?? []) {
        const pic = String(v?.pic ?? '')
        if (/^https?:\/\//i.test(pic)) out.add(hashOf(pic))
      }
    }
  } catch {
    /* 还没扫过 IP 分类就没有 pin */
  }
  return out
}

function imageResponse(body: Buffer, type: string): Response {
  const bytes = new Uint8Array(body.byteLength)
  bytes.set(body)
  return new Response(bytes, {
    status: 200,
    headers: { 'content-type': type, 'cache-control': 'public, max-age=31536000, immutable' }
  })
}

/** 失败一律不缓存，否则切回分类还会拿到同一个 404，看着就像封面「丢了」 */
function missResponse(reason: string): Response {
  return new Response(reason, {
    status: 404,
    headers: { 'cache-control': 'no-store' }
  })
}

/**
 * 同一张图正在下的时候别重复下。
 * 切分类瞬间几十张新图一起进来，同一片可能出现在多处（跨分类、跨站点），
 * 之前是各自排队各自下，队列一长就超时，一批图集体变黑。
 */
const inflight = new Map<string, Promise<Fetched | null>>()

async function downloadOnce(remote: string, referer: string): Promise<Fetched | null> {
  const running = inflight.get(remote)
  if (running) return running
  const task = (async (): Promise<Fetched | null> => {
    // 有些图床开了防盗链：第一次不带 referer，失败了就拿图自己的域名再试一次
    const tries: (string | null)[] = [referer || null]
    try {
      const origin = new URL(remote).origin
      if (origin !== referer) tries.push(origin)
    } catch {
      /* ignore */
    }
    await takeSlot()
    try {
      for (const ref of tries) {
        const t0 = Date.now()
        const got = await fetchImage(remote, ref)
        if (!got.ok) {
          // 超时说明图床就是慢/死，换 referer 也一样慢，直接判死省时间
          if (got.hard) return got
          if (Date.now() - t0 > 3000) return got
          continue
        }
        return got
      }
      return { ok: false, hard: false }
    } finally {
      freeSlot()
    }
  })()
  inflight.set(remote, task)
  try {
    return await task
  } finally {
    inflight.delete(remote)
  }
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
        const body = readFileSync(hit)
        // 摸一下 mtime：常看的图别因为「最久没访问」被清掉
        try {
          const now = new Date()
          utimesSync(hit, now, now)
        } catch {
          /* ignore */
        }
        return imageResponse(body, type)
      } catch {
        /* 读坏了就重新下 */
      }
    }

    // 内置池优先于「刚失败过」的记号：图床挂了但包里带着这张图，照样能显示
    const baked = bundledPath(remote)
    if (baked) {
      try {
        const body = readFileSync(baked)
        const ext = baked.slice(baked.lastIndexOf('.') + 1)
        const type = Object.keys(MIME).find((k) => MIME[k] === ext) ?? 'image/jpeg'
        // 顺手落到用户缓存里，之后就不必每次都读安装目录
        try {
          writeFileSync(`${join(cacheDir(), hashOf(remote))}.${ext}`, body)
        } catch {
          /* 写不进去也照常返回 */
        }
        return imageResponse(body, type)
      } catch {
        /* 读坏了就当没有，继续走网络 */
      }
    }

    // 刚确认挂掉的图先别再等它（死图床会把请求拖到超时）。
    // 但「挂」分两种：图床明确拒绝（404/403）才值得记一天，
    // 超时/网络抖动往往几秒后就恢复了，只记 8 秒，否则一张图会被误判锁死很久。
    const failMark = join(cacheDir(), `${hashOf(remote)}.fail`)
    try {
      if (existsSync(failMark)) {
        const info = readFileSync(failMark, 'utf8')
        const hard = info.includes('hard')
        const ttl = hard ? 86400_000 : SOFT_FAIL_TTL
        if (Date.now() - statSync(failMark).mtimeMs < ttl) {
          return missResponse('cached miss')
        }
      }
    } catch {
      /* ignore */
    }

    const got = await downloadOnce(remote, referer)
    if (got && got.ok) {
      const { buf, type } = got
      const ext = MIME[type]
      if (ext) {
        try {
          writeFileSync(`${join(cacheDir(), hashOf(remote))}.${ext}`, buf)
        } catch {
          /* 写不进去也不影响这次显示 */
        }
      }
      return imageResponse(buf, type.startsWith('image/') ? type : 'image/jpeg')
    }

    // 所有尝试都失败：留个记号（硬失败记一天，软失败 8 秒后再给机会）
    const hard = Boolean(got && !got.ok && got.hard)
    try {
      writeFileSync(failMark, `${Date.now()} ${hard ? 'hard' : 'soft'}`)
    } catch {
      /* ignore */
    }
    return missResponse('upstream error')
  })
  prune()
}
