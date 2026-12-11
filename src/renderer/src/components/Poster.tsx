import { useState } from 'react'
import { imgUrl } from '@/lib/img'

interface Props {
  src?: string
  name: string
  className?: string
}

/** 海报：图挂了就退化成首字占位，不留一片空白 */
export function Poster({ src, name, className }: Props): JSX.Element {
  const [broken, setBroken] = useState(false)
  const show = Boolean(src) && !broken
  return (
    <div className={`poster${className ? ` ${className}` : ''}`}>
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
    </div>
  )
}
