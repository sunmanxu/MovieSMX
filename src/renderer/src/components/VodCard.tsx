import { Link } from 'react-router-dom'
import type { Vod } from '@shared/types'
import { Poster } from './Poster'

export function VodCard({ vod }: { vod: Vod }): JSX.Element {
  const to = `/detail/${encodeURIComponent(vod.siteId)}/${encodeURIComponent(vod.vodId)}`
  return (
    <Link className="vod-card" to={to} title={vod.name}>
      <Poster
        src={vod.pic}
        name={vod.name}
        year={vod.year}
        sub={vod.sub}
        siteId={vod.siteId}
        vodId={vod.vodId}
      />
      <div className="vod-card-body">
        <div className="vod-card-name">{vod.name}</div>
        <div className="vod-card-sub">{vod.remarks || vod.year || vod.siteName}</div>
      </div>
    </Link>
  )
}
