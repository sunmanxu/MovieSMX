import { useEffect, useRef, useState } from 'react'
import { imgUrl } from '@/lib/img'
import { metaKeyOf } from '@/lib/rating'
import { touchRating, useStore } from '@/store'

interface Props {
  src?: string
  name: string
  /** 有年份时匹配更准（同名不同年的片很多） */
  year?: string
  className?: string
  /** 关掉就不显示豆瓣/烂番茄角标（播放页里的小图不需要） */
  noBadge?: boolean
}

/** 海报：图挂了就退化成首字占位，不留一片空白 */
export function Poster({ src, name, year, className, noBadge }: Props): JSX.Element {
  const [broken, setBroken] = useState(false)
  const [seen, setSeen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const key = year !== undefined ? metaKeyOf(name, year) : ''
  const rating = useStore((s) => (key ? s.ratings[key] : undefined))

  // 卡片滚进视野再去问评分，别一上来就把几百个片名砸给豆瓣
  useEffect(() => {
    if (noBadge || seen || !box.current) return
    const el = box.current
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setSeen(true)
          io.disconnect()
        }
      },
      { rootMargin: '200px 0px' }
    )
    io.observe(el)
    return () => io.disconnect()
  }, [noBadge, seen])

  useEffect(() => {
    if (!seen || noBadge) return
    void touchRating(name, year ?? '')
  }, [seen, noBadge, name, year])

  const show = Boolean(src) && !broken
  return (
    <div className={`poster${className ? ` ${className}` : ''}`} ref={box}>
      {show ? (
        <img
          src={imgUrl(src)}
          alt={name}
          loading="lazy"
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
    </div>
  )
}
