import { useEffect, useRef, useState } from 'react'
import { imgUrl } from '@/lib/img'
import { metaKeyOf } from '@/lib/rating'
import { touchRating, useStore } from '@/store'

interface Props {
  src?: string
  name: string
  /** 有年份时匹配更准（同名不同年的片很多） */
  year?: string
  /** 别名：英文原名藏在里面，烂番茄靠它搜 */
  sub?: string
  className?: string
  /** 关掉就不显示豆瓣/烂番茄角标（播放页里的小图不需要） */
  noBadge?: boolean
}

/**
 * 海报：图挂了就退化成首字占位，不留一片空白。
 *
 * 这里不用原生 loading="lazy"（它只在快进屏幕时才开始下载，一滚就得等），
 * 改成自己提前 1000px 预取封面 + 评分：滚动到的时候图已经在磁盘缓存里了。
 */
export function Poster({ src, name, year, sub, className, noBadge }: Props): JSX.Element {
  const [broken, setBroken] = useState(false)
  const [near, setNear] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const key = year !== undefined ? metaKeyOf(name, year) : ''
  const rating = useStore((s) => (key ? s.ratings[key] : undefined))

  useEffect(() => {
    const el = box.current
    if (!el || near) return
    // 老环境没有 IntersectionObserver 就直接加载，不至于白屏
    if (typeof IntersectionObserver === 'undefined') {
      setNear(true)
      return
    }
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setNear(true)
          io.disconnect()
        }
      },
      { rootMargin: '1000px 0px' }
    )
    io.observe(el)
    return () => io.disconnect()
  }, [near])

  // 滚进预取范围再去问评分，别一上来就把几百个片名砸给豆瓣
  useEffect(() => {
    if (!near || noBadge) return
    void touchRating(name, year ?? '', sub ?? '')
  }, [near, noBadge, name, year, sub])

  const show = Boolean(src) && !broken
  return (
    <div className={`poster${className ? ` ${className}` : ''}`} ref={box}>
      {show && near ? (
        <img
          className={loaded ? 'in' : ''}
          src={imgUrl(src)}
          alt={name}
          decoding="async"
          referrerPolicy="no-referrer"
          onLoad={() => setLoaded(true)}
          onError={() => setBroken(true)}
        />
      ) : (
        <span className="poster-ph">{name.slice(0, 1)}</span>
      )}
      {!noBadge && rating?.douban ? (
        <span className="badge-douban" title={`豆瓣 ${rating.douban} 分`}>
          <span className="bd-num">{rating.douban.toFixed(1)}</span>
          <span className="bd-tag">豆瓣</span>
        </span>
      ) : null}
      {!noBadge && rating?.tomato ? (
        <span className="badge-tomato" title={`烂番茄新鲜度 ${rating.tomato}%`}>
          🍅 {rating.tomato}%
        </span>
      ) : null}
    </div>
  )
}
