import { useEffect, useMemo, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import type { PlayPayload, Vod } from '@shared/types'
import { Poster } from '@/components/Poster'
import { Icon } from '@/components/Icon'
import { lineLabel, metaLine, tidyText } from '@/lib/format'
import { imgCss } from '@/lib/img'
import { toggleFavorite, useStore } from '@/store'

export function Detail(): JSX.Element {
  const { siteId = '', vodId = '' } = useParams()
  const navigate = useNavigate()
  const [payload, setPayload] = useState<PlayPayload | null>(null)
  const [others, setOthers] = useState<Vod[]>([])
  const [othersLoading, setOthersLoading] = useState(false)
  const [loading, setLoading] = useState(true)
  const [lineIndex, setLineIndex] = useState(0)
  const [showFull, setShowFull] = useState(false)
  const favorites = useStore((s) => s.favorites)
  const history = useStore((s) => s.history)

  useEffect(() => {
    let alive = true
    setLoading(true)
    setPayload(null)
    setOthers([])
    setLineIndex(0)
    setShowFull(false)
    window.api
      .play(siteId, vodId)
      .then((p) => {
        if (!alive) return
        setPayload(p)
        // 其它片源要挨个站点搜同名，慢一点，单独拉，不挡页面
        if (p.detail?.name) {
          setOthersLoading(true)
          void window.api
            .others(siteId, vodId, p.detail.name)
            .then((list) => {
              if (alive) setOthers(list)
            })
            .finally(() => {
              if (alive) setOthersLoading(false)
            })
        }
      })
      .finally(() => {
        if (alive) setLoading(false)
      })
    return () => {
      alive = false
    }
  }, [siteId, vodId])

  // 这部片存过的进度（同一站点同一影片）
  const saved = useMemo(() => {
    for (const group of history) {
      const hit = group.items.find((i) => i.siteId === siteId && i.vodId === vodId)
      if (hit) return hit
    }
    return null
  }, [history, siteId, vodId])

  const faved = favorites.some((f) => f.siteId === siteId && f.vodId === vodId)
  const detail = payload?.detail
  const lines = detail?.lines ?? []
  const line = lines[Math.min(lineIndex, Math.max(0, lines.length - 1))]

  if (loading) {
    return (
      <div className="page">
        <div className="notice">正在读取影片信息…</div>
      </div>
    )
  }

  if (!detail) {
    return (
      <div className="page">
        <div className="empty">
          <Icon name="folder" size={24} />
          <p>{payload?.error ?? '没拿到这部影片的信息，可能站点暂时挂了。'}</p>
          <button type="button" className="btn" onClick={() => navigate(-1)}>
            返回
          </button>
        </div>
      </div>
    )
  }

  const playFrom = (li: number, ep: number): void => {
    navigate(`/play/${encodeURIComponent(siteId)}/${encodeURIComponent(vodId)}/${li}/${ep}`)
  }

  return (
    <div className="page detail-page">
      <div className="detail-bg" style={{ backgroundImage: imgCss(detail.pic) }} />

      <button type="button" className="back-link" onClick={() => navigate(-1)}>
        <Icon name="left" size={15} /> 返回
      </button>

      <div className="detail-hero">
        <Poster src={detail.pic} name={detail.name} className="poster-detail" />
        <div className="detail-copy">
          <h1 className="detail-title">{detail.name}</h1>
          <div className="detail-meta">
            {detail.year ? <span className="tag">{detail.year}</span> : null}
            {detail.area ? <span className="tag">{detail.area}</span> : null}
            {detail.typeName ? <span className="tag">{detail.typeName}</span> : null}
            {detail.remarks ? <span className="tag tag-accent">{detail.remarks}</span> : null}
            {detail.score && Number(detail.score) > 0 ? (
              <span className="score">{Number(detail.score).toFixed(1)}</span>
            ) : null}
          </div>

          {detail.director ? <div className="detail-crew">导演 {detail.director}</div> : null}
          {detail.actor ? <div className="detail-crew">主演 {detail.actor}</div> : null}

          <p className={`detail-desc${showFull ? ' full' : ''}`}>
            {tidyText(detail.content) || '这个站点没给简介。'}
          </p>
          {tidyText(detail.content).length > 120 ? (
            <button type="button" className="link-btn" onClick={() => setShowFull((v) => !v)}>
              {showFull ? '收起' : '展开'}
            </button>
          ) : null}

          <div className="detail-actions">
            <button
              type="button"
              className="btn btn-primary btn-lg"
              disabled={!line}
              onClick={() => {
                if (saved && saved.lineIndex < lines.length) {
                  playFrom(saved.lineIndex, saved.epIndex)
                } else {
                  playFrom(0, 0)
                }
              }}
            >
              <Icon name="play" size={16} />
              {saved ? `继续播放 · ${saved.epName || `第 ${saved.epIndex + 1} 集`}` : '立即播放'}
            </button>
            <button
              type="button"
              className={`btn btn-lg${faved ? ' btn-soft' : ''}`}
              onClick={() =>
                void toggleFavorite({
                  siteId,
                  siteName: detail.siteName,
                  vodId,
                  name: detail.name,
                  pic: detail.pic,
                  remarks: detail.remarks,
                  score: detail.score
                })
              }
            >
              <Icon name="star" size={16} /> {faved ? '已收藏' : '收藏'}
            </button>
            <span className="muted fs-12">
              {metaLine([`${lines.length} 条线路`, `${line?.episodes.length ?? 0} 集`, detail.siteName])}
            </span>
          </div>
        </div>
      </div>

      {others.length || othersLoading ? (
        <section className="section">
          <div className="section-head">
            <h3 className="section-title">其它片源</h3>
            <span className="section-more muted">
              {othersLoading && !others.length
                ? '正在别的站点搜同名…'
                : `同一部片在 ${others.length + 1} 个站点都有`}
            </span>
          </div>
          <div className="source-row">
            <div className="source-chip active">
              <span className="source-name">{detail.siteName}</span>
              <span className="source-sub">当前</span>
            </div>
            {others.map((other) => (
              <button
                type="button"
                className="source-chip"
                key={`${other.siteId}-${other.vodId}`}
                onClick={() => {
                  navigate(
                    `/play/${encodeURIComponent(other.siteId)}/${encodeURIComponent(other.vodId)}/0/0`
                  )
                }}
              >
                <span className="source-name">{other.siteName}</span>
                <span className="source-sub">{other.remarks || '换这个源'}</span>
              </button>
            ))}
          </div>
        </section>
      ) : null}

      <section className="section">
        <div className="section-head">
          <h3 className="section-title">选集</h3>
          <span className="section-more muted">
            {line ? `${lineLabel(line.name, lineIndex)} · ${line.episodes.length} 集` : ''}
          </span>
        </div>

        <div className="chip-row">
          {lines.map((l, i) => (
            <button
              type="button"
              key={`${l.name}-${i}`}
              className={`chip${i === lineIndex ? ' active' : ''}`}
              onClick={() => setLineIndex(i)}
            >
              {lineLabel(l.name, i)} <span className="chip-count">{l.episodes.length}</span>
            </button>
          ))}
        </div>

        <div className="episode-grid">
          {(line?.episodes ?? []).map((ep, i) => {
            const isSaved = saved && saved.lineIndex === lineIndex && saved.epIndex === i
            return (
              <button
                type="button"
                key={`${ep.url}-${i}`}
                className={`episode${isSaved ? ' saved' : ''}`}
                title={ep.name}
                onClick={() => playFrom(lineIndex, i)}
              >
                {ep.name}
              </button>
            )
          })}
        </div>
      </section>
    </div>
  )
}
