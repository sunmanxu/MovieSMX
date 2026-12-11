import { useEffect, useRef, type ReactNode } from 'react'
import { Link, NavLink } from 'react-router-dom'
import { Poster } from '@/components/Poster'
import { VodCard } from '@/components/VodCard'
import { Icon } from '@/components/Icon'
import { fmtTime, relativeTime, watchPercent } from '@/lib/format'
import { loadHome, loadHomeCached, useStore } from '@/store'

function Row({ children }: { children: ReactNode }): JSX.Element {
  const ref = useRef<HTMLDivElement>(null)
  const nudge = (dir: number): void => {
    const el = ref.current
    if (el) el.scrollBy({ left: dir * Math.max(320, el.clientWidth * 0.82), behavior: 'smooth' })
  }
  return (
    <div className="row-wrap">
      <div className="row-scroll" ref={ref}>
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
    if (loaded || loading) return
    // 先用上次的片单把页面铺满（封面也在本地缓存里，秒出），再静默刷新
    void loadHomeCached().then(() => loadHome())
  }, [loaded, loading])

  // 只看小卡片这一排：记录本来就从最近看过的排起
  const rest = history

  return (
    <div className="page">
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
