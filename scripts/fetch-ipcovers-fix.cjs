/**
 * 补漏：某些采集站图床彻底挂掉（guangsu 长期超时），
 * 就从同一部片在别的站的 pic 里取一张顶上，
 * 依然按「原 URL 的 sha1」命名，等于给这张图源做了个本地替身。
 */
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')

const DATA = process.argv[2] || 'E:\\Program Files\\MovieSMX\\data'
const OUT = path.resolve(__dirname, '..', 'build', 'ipcovers')
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const MIME = { 'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/avif': 'avif', 'image/gif': 'gif' }
const sha1 = (s) => crypto.createHash('sha1').update(s).digest('hex')

function norm(s) {
  return String(s || '')
    .replace(/[（(【\[][^)）】\]]*[)）】\]]/g, '')
    .replace(/(国语|粤语|中字|双语|高清|蓝光|完整版|4K|HD|TC|TS)/gi, '')
    .replace(/[\s·:：\-_,，.。!！'"()（）]/g, '')
    .toLowerCase()
}

async function grab(url) {
  const ctl = new AbortController()
  const t = setTimeout(() => ctl.abort(), 20000)
  try {
    for (const ref of [null, new URL(url).origin]) {
      const headers = { 'user-agent': UA, accept: 'image/*,*/*;q=0.8' }
      if (ref) headers.referer = ref
      const res = await fetch(url, { headers, signal: ctl.signal })
      if (!res.ok) continue
      const type = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase()
      const buf = Buffer.from(await res.arrayBuffer())
      if (buf.length) return { buf, ext: MIME[type] || 'jpg' }
    }
    return null
  } catch {
    return null
  } finally {
    clearTimeout(t)
  }
}

async function main() {
  const failFile = path.join(__dirname, 'ipcovers-fail.txt')
  if (!fs.existsSync(failFile)) return console.log('没有待补的')
  const bad = fs.readFileSync(failFile, 'utf8').split(/\r?\n/).filter(Boolean)
  const db = JSON.parse(fs.readFileSync(path.join(DATA, 'ip-cache.json'), 'utf8'))
  const all = []
  for (const pool of Object.values(db)) all.push(...(pool.items || []))
  const index = JSON.parse(fs.readFileSync(path.join(OUT, 'index.json'), 'utf8'))

  for (const url of bad) {
    const owner = all.find((v) => v.pic === url)
    if (!owner) {
      console.log(`? 找不到条目 ${url}`)
      continue
    }
    const key = norm(owner.name)
    const cands = all
      .filter((v) => v.pic && v.pic !== url && /^https?:\/\//i.test(v.pic) && norm(v.name) === key)
      .map((v) => v.pic)
    // 优先带年份一致的
    cands.sort((a, b) => {
      const ya = all.find((v) => v.pic === a)?.year === owner.year ? 0 : 1
      const yb = all.find((v) => v.pic === b)?.year === owner.year ? 0 : 1
      return ya - yb
    })
    let done = false
    for (const c of cands) {
      const got = await grab(c)
      if (!got) continue
      const name = `${sha1(url)}.${got.ext}`
      fs.writeFileSync(path.join(OUT, name), got.buf)
      index[name] = url
      console.log(`✓ ${owner.name} ← ${c}`)
      done = true
      break
    }
    if (!done) console.log(`✗ ${owner.name} 没有任何可用替代图`)
  }
  fs.writeFileSync(path.join(OUT, 'index.json'), JSON.stringify(index, null, 1), 'utf8')
}

main().catch((e) => {
  console.error('ERR', e)
  process.exit(1)
})
