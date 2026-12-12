import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { Icon } from '@/components/Icon'
import { Poster } from '@/components/Poster'
import { CtxMenu } from '@/components/CtxMenu'
import type { CtxItem } from '@/components/CtxMenu'
import { relativeTime, watchPercent } from '@/lib/format'
import { loadLibrary, useStore } from '@/store'

export function Library(): JSX.Element {
  const [tab, setTab] = useState<'fav' | 'history'>('fav')
  const favorites = useStore((s) => s.favorites)
  const history = useStore((s) => s.history)
  const [menu, setMenu] = useState<{ x: number; y: number; items: CtxItem[] } | null>(null)

  useEffect(() => {
    void loadLibrary()
  }, [])

  const dropFavorite = (siteId: string, vodId: string) => (): void => {
    void window.api.library.removeFavorite(siteId, vodId).then(() => void loadLibrary())
  }

  const dropHistory = (siteId: string, vodId: string) => (): void => {
    void window.api.library.removeHistory(siteId, vodId).then(() => void loadLibrary())
  }

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1 className="page-title">收藏与历史</h1>
          <p className="page-sub">
            收藏 {favorites.length} 部 · 观看记录 {history.length} 条
          </p>
        </div>
        <div className="seg">
          <button type="button" className={tab === 'fav' ? 'on' : ''} onClick={() => setTab('fav')}>
            收藏
          </button>
          <button type="button" className={tab === 'history' ? 'on' : ''} onClick={() => setTab('history')}>
            历史
          </button>
        </div>
      </div>

      {tab === 'fav' ? (
        favorites.length ? (
          <div className="poster-grid">
            {favorites.map((f) => (
              <div
                className="fav-item"
                key={`${f.siteId}-${f.vodId}`}
                onContextMenu={(e) => {
                  e.preventDefault()
                  setMenu({
                    x: e.clientX,
                    y: e.clientY,
                    items: [
                      { label: '取消收藏', danger: true, onClick: dropFavorite(f.siteId, f.vodId) }
                    ]
                  })
                }}
              >
                <Link className="result-card" to={`/detail/${encodeURIComponent(f.siteId)}/${encodeURIComponent(f.vodId)}`}>
                  <div className="result-poster">
                    <Poster src={f.pic} name={f.name} siteId={f.siteId} vodId={f.vodId} />
                  </div>
                  <div className="result-name">{f.name}</div>
                  <div className="result-sub">{f.remarks || f.siteName}</div>
                </Link>
                <button
                  type="button"
                  className="icon-btn"
                  title="取消收藏"
                  onClick={dropFavorite(f.siteId, f.vodId)}
                >
                  <Icon name="trash" size={14} />
                </button>
              </div>
            ))}
          </div>
        ) : (
          <div className="empty">
            <Icon name="star" size={24} />
            <p>还没收藏。详情页点一下「收藏」就会出现在这里。</p>
          </div>
        )
      ) : history.length ? (
        <div className="history-list">
          {history.map((group) => {
            const item = group.items[0]
            const pct = watchPercent(item)
            return (
              <div
                className="history-row"
                key={group.key}
                onContextMenu={(e) => {
                  e.preventDefault()
                  setMenu({
                    x: e.clientX,
                    y: e.clientY,
                    items: [
                      { label: '删除这条记录', danger: true, onClick: dropHistory(item.siteId, item.vodId) }
                    ]
                  })
                }}
              >
                <Link
                  className="history-main"
                  to={`/play/${encodeURIComponent(item.siteId)}/${encodeURIComponent(item.vodId)}/${item.lineIndex}/${item.epIndex}`}
                >
                  <div className="history-poster">
                    <Poster
                      src={item.pic || group.pic}
                      name={group.name}
                      siteId={item.siteId}
                      vodId={item.vodId}
                    />
                  </div>
                  <div className="history-body">
                    <div className="history-name">{group.name}</div>
                    <div className="history-sub">
                      {item.epName || `第 ${item.epIndex + 1} 集`} · {relativeTime(item.updatedAt)} · {item.siteName}
                    </div>
                    {pct !== null ? (
                      <div className="continue-bar" style={{ maxWidth: 260 }}>
                        <span style={{ width: `${Math.max(2, pct)}%` }} />
                      </div>
                    ) : null}
                  </div>
                </Link>
                <button
                  type="button"
                  className="icon-btn"
                  title="删除这条记录"
                  onClick={dropHistory(item.siteId, item.vodId)}
                >
                  <Icon name="trash" size={14} />
                </button>
              </div>
            )
          })}
        </div>
      ) : (
        <div className="empty">
          <Icon name="layers" size={24} />
          <p>还没有观看记录。看过的片会自动记在这里，下次接着看。</p>
        </div>
      )}

      {menu ? <CtxMenu x={menu.x} y={menu.y} items={menu.items} onClose={() => setMenu(null)} /> : null}
    </div>
  )
}
