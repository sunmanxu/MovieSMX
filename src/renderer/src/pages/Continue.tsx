import { Link } from 'react-router-dom'
import { Poster } from '@/components/Poster'
import { Icon } from '@/components/Icon'
import { fmtTime, relativeTime, watchPercent } from '@/lib/format'
import { useStore } from '@/store'

export function Continue(): JSX.Element {
  const history = useStore((s) => s.history)

  return (
    <div className="page">
      <div className="cat-bar">
        <h2 className="page-title">继续观看</h2>
        {history.length ? (
          <Link className="section-more" to="/library">
            全部记录 →
          </Link>
        ) : null}
      </div>

      {history.length ? (
        <div className="continue-grid">
          {history.map((group) => {
            const item = group.items[0]
            const p = watchPercent(item)
            return (
              <Link
                className="continue-card"
                key={group.key}
                to={`/play/${encodeURIComponent(item.siteId)}/${encodeURIComponent(item.vodId)}/${item.lineIndex}/${item.epIndex}`}
              >
                <div className="continue-poster">
                  <Poster src={item.pic || group.pic} name={group.name} noBadge />
                  <span className="continue-play">
                    <Icon name="play" size={18} />
                  </span>
                  <span className="continue-ep">{item.epName || `第 ${item.epIndex + 1} 集`}</span>
                  {p !== null ? (
                    <span className="continue-bar">
                      <span style={{ width: `${Math.max(2, p)}%` }} />
                    </span>
                  ) : null}
                </div>
                <div className="continue-title" title={group.name}>
                  {group.name}
                </div>
                <div className="continue-sub">
                  {item.duration > item.position
                    ? `还剩 ${fmtTime(item.duration - item.position)}`
                    : relativeTime(item.updatedAt)}
                </div>
              </Link>
            )
          })}
        </div>
      ) : (
        <div className="empty">
          <Icon name="play" size={24} />
          <p>还没有播放记录，先去看一部。</p>
          <Link className="btn btn-primary" to="/">
            去首页
          </Link>
        </div>
      )}
    </div>
  )
}
