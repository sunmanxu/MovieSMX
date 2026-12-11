/**
 * 所有远程封面都绕一层 smximg:// —— 主进程把图落到 data\covers，
 * 命中就直接读本地文件。所以重启后封面是秒出的，不会一张张重新拉。
 */
export function imgUrl(src?: string, referer?: string): string {
  if (!src) return ''
  if (!/^https?:\/\//i.test(src)) return src
  const r = referer ? `&r=${encodeURIComponent(referer)}` : ''
  return `smximg://get/?u=${encodeURIComponent(src)}${r}`
}

/** CSS background-image 用，自带 url("...") */
export function imgCss(src?: string, referer?: string): string {
  const u = imgUrl(src, referer)
  return u ? `url("${u.replace(/"/g, '%22')}")` : 'none'
}
