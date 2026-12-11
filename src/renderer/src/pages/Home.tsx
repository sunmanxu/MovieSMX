import { useEffect, useRef, type ReactNode } from 'react'
import { Link, NavLink } from 'react-router-dom'
import { Poster } from '@/components/Poster'
import { VodCard } from '@/components/VodCard'
import { Icon } from '@/components/Icon'
import { fmtTime, relativeTime, watchPercent } from '@/lib/format'
import { loadHome, useStore } from '@/store'

function Row({ children }: { children: ReactNode }): JSX.Element {
  const ref = useRef<HTMLDivElement>(null)
  const nudge = (dir: number): void => {
    const el = ref.current
    if (el) el.scrollBy({ left: dir * Math.max(320, el.clientWidth * 0.82), behavior: 'smooth' })
  }
  return (
    <div className="row-wrap">
      <div
        className="row-scroll"
        ref={ref}
        onWheel={(e) => {
          const el = ref.current
          if (!el || el.scrollWidth <= el.clientWidth + 4) return
          if (Math.abs(e.deltaY) < Math.abs(e.deltaX)) return
          el.scrollLeft += e.deltaY
        }}
      >
        {children}
      </div>
      <button type="button" className="row-arrow left" aria-label="向左" onClick={() => nudge(-1)}>
        <Icon name="left" size={16} />
      </button>
      <button type="button" className="row-arrow right" aria-label="向右" onClick={() => nudge(1)}>
        <Icon name="right" size={16} />
      </button>
    </div>
  )
}

export function Home(): JSX.Element {
  const history = useStore((s) => s.history)
  const home = useStore((s) => s.home)
  const loading = useStore((s) => s.homeLoading)
  const loaded = useStore((s) => s.homeLoaded)

  useEffect(() => {
    if (!loaded && !loading) void loadHome()
  }, [loaded, loading])

  // 「继续观看」挑最近看过、且没看完的那一部
  const resumeGroup = history
    .filter((g) => {
      const p = watchPercent(g.items[0])
      return p !== null && p > 2 && p < 95
    })
    .sort((a, b) => (b.items[0]?.updatedAt ?? 0) - (a.items[0]?.updatedAt ?? 0))[0]
  const resumeItem = resumeGroup?.items[0]
  const featured = home[0]?.items[0]
  const rest = history.filter((g) => g.key !== resumeGroup?.key)
  const pct = watchPercent(resumeItem)

  return (
    <div className="page">
      {resumeItem || featured ? (
        <section className="billboard">
          <div
            className="billboard-bg"
            style={{ backgroundImage: `url(${resumeItem?.pic ?? featured?.pic ?? ''})` }}
          />
          <div className="billboard-inner">
            <div className="billboard-copy">
              <div className="kicker">{resumeItem ? '继续观看' : '今日推荐'}</div>
              <h1 className="billboard-title">{resumeGroup?.name ?? featured?.name}</h1>
              <div className="billboard-meta">
                {resumeItem ? (
                  <>
                    <span>{resumeItem.epName || `第 ${resumeItem.epIndex + 1} 集`}</span>
                    <span className="dot">·</span>
                    <span>
                      看到 {fmtTime(resumeItem.position)}
                      {resumeItem.duration ? ` / ${fmtTime(resumeItem.duration)}` : ''}
                    </span>
                    <span className="dot">·</span>
                    <span>{relativeTime(resumeItem.updatedAt)}</span>
                  </>
                ) : (
                  <>
                    {featured?.remarks ? <span className="tag">{featured.remarks}</span> : null}
                    <span>{featured?.siteName}</span>
                    <span className="dot">·</span>
                    <span>{featured?.typeName}</span>
                  </>
                )}
              </div>
              {pct !== null ? (
                <div className="billboard-progress" title={`已看 ${Math.round(pct)}%`}>
                  <span style={{ width: `${Math.max(2, pct)}%` }} />
                </div>
              ) : (
                <p className="billboard-desc">看到一半退出不要紧，下次进来直接接着放。</p>
              )}
              <div className="billboard-actions">
                {resumeItem ? (
                  <>
                    <Link
                      className="btn btn-primary btn-lg"
                      to={`/play/${encodeURIComponent(resumeItem.siteId)}/${encodeURIComponent(resumeItem.vodId)}/${resumeItem.lineIndex}/${resumeItem.epIndex}`}
                    >
                      <Icon name="play" size={16} /> 继续播放
                    </Link>
                    <Link
                      className="btn btn-lg"
                      to={`/detail/${encodeURIComponent(resumeItem.siteId)}/${encodeURIComponent(resumeItem.vodId)}`}
                    >
                      选集与片源
                    </Link>
                  </>
                ) : featured ? (
                  <Link
                    className="btn btn-primary btn-lg"
                    to={`/detail/${encodeURIComponent(featured.siteId)}/${encodeURIComponent(featured.vodId)}`}
                  >
                    <Icon name="play" size={16} /> 看看这部
                  </Link>
                ) : null}
              </div>
            </div>
            {(resumeItem?.pic ?? featured?.pic) ? (
              <div className="billboard-poster">
                <Poster src={resumeItem?.pic ?? featured?.pic} name={resumeGroup?.name ?? featured?.name ?? ''} />
              </div>
            ) : null}
          </div>
        </section>
      ) : null}

      <div className="home-head">
        <div>
          <h2 className="home-title">随便看看</h2>
          <p className="home-sub">搜片用顶部搜索框，回车同时问所有站点</p>
        </div>
        <button type="button" className="btn btn-sm" disabled={loading} onClick={() => void loadHome(true)}>
          {loading ? <span className="spin" /> : <Icon name="refresh" size={14} />} 换一批
        </button>
      </div>

      {rest.length ? (
        <section className="section">
          <div className="section-head">
            <h3 className="section-title">继续观看</h3>
            <NavLink className="section-more" to="/library">
              全部记录 →
            </NavLink>
          </div>
          <div className="continue-row">
            {rest.slice(0, 12).map((group) => {
              const item = group.items[0]
              const p = watchPercent(item)
              return (
                <Link
                  className="continue-card"
                  key={group.key}
                  to={`/play/${encodeURIComponent(item.siteId)}/${encodeURIComponent(item.vodId)}/${item.lineIndex}/${item.epIndex}`}
                >
                  <div className="continue-poster">
                    <Poster src={item.pic || group.pic} name={group.name} />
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
        </section>
      ) : null}

      {home.map((section) => (
        <section className="section" key={section.key}>
          <div className="section-head">
            <h3 className="section-title">
              {section.title}
              {section.sub ? <span className="section-sub">{section.sub}</span> : null}
            </h3>
            <span className="section-more muted">{section.items.length} 条</span>
          </div>
          <Row>
            {section.items.map((vod) => (
              <VodCard key={`${vod.siteId}-${vod.vodId}`} vod={vod} />
            ))}
          </Row>
        </section>
      ))}

      {loading && !home.length ? (
        <section className="section">
          <div className="section-head">
            <h3 className="section-title">正在读取各站点…</h3>
          </div>
          <div className="home-grid">
            {Array.from({ length: 8 }, (_, i) => (
              <div className="vod-card" key={i}>
                <span className="skeleton sk-poster" />
                <div className="vod-card-body">
                  <span className="skeleton sk-line" />
                </div>
              </div>
            ))}
          </div>
        </section>
      ) : null}

      {!loading && !home.length ? (
        <section className="section empty">
          <Icon name="folder" size={26} />
          <p>还没有内容。先去「设置」加一个订阅，或者直接搜片名。</p>
          <NavLink className="btn btn-primary" to="/settings">
            去设置
          </NavLink>
        </section>
      ) : null}
    </div>
  )
}
