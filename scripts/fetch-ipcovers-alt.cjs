/** 一次性：给两张彻底挂掉图源的封面找替身，按原 URL 的 sha1 命名 */
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const OUT = path.resolve(__dirname, '..', 'build', 'ipcovers')
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const sha1 = (s) => crypto.createHash('sha1').update(s).digest('hex')

const JOBS = [
  {
    label: '雷神3：诸神黄昏',
    target: 'https://img.guangsuimage.com/upload/vod/20220707-1/9811a8034f7d345dc903db72cd54bf04.jpg',
    from: 'https://aka.doubaocdn.com/l/OOXtAos6wE'
  },
  {
    label: '旺达幻视',
    target: 'https://img.guangsuimage.com/cover/853b722222dd0e45a9f94f2c799c949d.jpg',
    from: 'https://aka.doubaocdn.com/l/EO13yd9yCp'
  }
]

async function grab(url) {
  for (const ref of ['https://movie.douban.com/', null]) {
    const headers = { 'user-agent': UA, accept: 'image/*,*/*;q=0.8' }
    if (ref) headers.referer = ref
    try {
      const res = await fetch(url, { headers })
      if (!res.ok) continue
      const type = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase()
      const buf = Buffer.from(await res.arrayBuffer())
      if (buf.length > 2000) return { buf, ext: type.includes('png') ? 'png' : 'jpg' }
    } catch {
      /* 下一个 */
    }
  }
  return null
}

;(async () => {
  const index = JSON.parse(fs.readFileSync(path.join(OUT, 'index.json'), 'utf8'))
  for (const j of JOBS) {
    const got = await grab(j.from)
    if (!got) {
      console.log(`✗ ${j.label}`)
      continue
    }
    const name = `${sha1(j.target)}.${got.ext}`
    fs.writeFileSync(path.join(OUT, name), got.buf)
    index[name] = j.target
    console.log(`✓ ${j.label} → ${name} (${(got.buf.length / 1024).toFixed(0)}KB)`)
  }
  fs.writeFileSync(path.join(OUT, 'index.json'), JSON.stringify(index, null, 1), 'utf8')
  const n = fs.readdirSync(OUT).filter((f) => f !== 'index.json').length
  const mb = fs.readdirSync(OUT).filter((f) => f !== 'index.json').reduce((s, f) => s + fs.statSync(path.join(OUT, f)).size, 0) / 1048576
  console.log(`共 ${n} 张，${mb.toFixed(2)} MB`)
})()
