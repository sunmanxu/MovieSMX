import { useEffect, useRef, useState } from 'react'
import { imgUrl } from '@/lib/img'
import { metaKeyOf } from '@/lib/rating'
import { touchRating, useStore } from '@/store'

interface Props {
  src?: string
  name: string
  /** 有年份时匹配更准（同名不同年的片很多） */
  year?: string
  /** 片源自带的评分：豆瓣查不到时先用它顶着，别让海报光秃秃 */
  score?: string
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
export function Poster({ src, name, year, score, className, noBadge }: Props): JSX.Element {
  const [broken, setBroken] = useState(false)
  const [near, setNear] = useState(false)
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
    void touchRating(name, year ?? '')
  }, [near, noBadge, name, year])

  const show = Boolean(src) && !broken
  const own = Number(score ?? '')
  const ownScore = Number.isFinite(own) && own > 0 ? own : 0
  return (
    <div className={`poster${className ? ` ${className}` : ''}`} ref={box}>
      {show && near ? (
        <img
          src={imgUrl(src)}
          alt={name}
          decoding="async"
          referrerPolicy="no-referrer"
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
      {/* 豆瓣、番茄都还没到，先用片源自带的分数占位，标成「源」免得跟豆瓣分混 */}
      {!noBadge && !rating?.douban && !rating?.tomato && ownScore ? (
        <span className="badge-own" title={`片源评分 ${ownScore}`}>
          <span className="bd-num">{ownScore.toFixed(1)}</span>
          <span className="bd-tag">源</span>
        </span>
      ) : null}
    </div>
  )
}
