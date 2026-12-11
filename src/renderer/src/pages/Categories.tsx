import { useCallback, useEffect, useRef, useState } from 'react'
import type { CatKey, Vod } from '@shared/types'
import { VodCard } from '@/components/VodCard'
import { Icon } from '@/components/Icon'
import { primeRatings } from '@/store'

const CHIPS: { key: CatKey; label: string }[] = [
  { key: 'movie', label: '电影' },
  { key: 'tv', label: '剧集' },
  { key: 'show', label: '综艺' },
  { key: 'anime', label: '动漫' },
  { key: 'doc', label: '纪录片' }
]

const LAST_KEY = 'moviesmx.cat'

export function Categories(): JSX.Element {
  const [cat, setCat] = useState<CatKey>(() => {
    const saved = localStorage.getItem(LAST_KEY)
    return (CHIPS.find((c) => c.key === saved)?.key ?? 'movie') as CatKey
  })
  const [items, setItems] = useState<Vod[]>([])
  const [loading, setLoading] = useState(false)
  const [hasMore, setHasMore] = useState(true)
  const [err, setErr] = useState('')

  const pageRef = useRef(0)
  const seqRef = useRef(0)
  const busyRef = useRef(false)
  const hasMoreRef = useRef(true)
  const catRef = useRef<CatKey>(cat)
  const sentinel = useRef<HTMLDivElement>(null)

  const load = useCallback(async (target: CatKey, next: number, reset: boolean): Promise<void> => {
    // 换分类时新请求直接顶掉旧的；同分类滚动时不允许并发
    if (!reset && busyRef.current) return
    if (!reset && !hasMoreRef.current) return
    const seq = ++seqRef.current
    busyRef.current = true
    setLoading(true)
    setErr('')
    try {
      const res = await window.api.categoryFeed(target, next)
      if (seq !== seqRef.current) return
      setItems((prev) => {
        if (reset) return res.items
        const seen = new Set(prev.map((v) => `${v.siteId}-${v.vodId}`))
        return [...prev, ...res.items.filter((v) => !seen.has(`${v.siteId}-${v.vodId}`))]
      })
      pageRef.current = next
      hasMoreRef.current = res.hasMore
      setHasMore(res.hasMore)
      if (!res.items.length && reset) setErr('这个分类暂时没抓到片，换个分类试试')
    } catch (e) {
      if (seq !== seqRef.current) return
      setErr(`加载失败：${(e as Error).message}`)
    } finally {
      if (seq === seqRef.current) {
        busyRef.current = false
        setLoading(false)
      }
    }
  }, [])

  // 换分类：清空重来
  useEffect(() => {
    catRef.current = cat
    localStorage.setItem(LAST_KEY, cat)
    hasMoreRef.current = true
    pageRef.current = 0
    setItems([])
    setHasMore(true)
    void load(cat, 0, true)
  }, [cat, load])

  // 片单到手先把已缓存的豆瓣/番茄角标一次点亮（只读内存，秒回）
  useEffect(() => {
    if (!items.length) return
    void primeRatings(items.map((v) => ({ name: v.name, year: v.year ?? '' })))
  }, [items])

  // 触底再拉一页
  useEffect(() => {
    const el = sentinel.current
    if (!el) return
    const root = document.querySelector('.app-content')
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting) && !busyRef.current && hasMoreRef.current) {
          void load(catRef.current, pageRef.current + 1, false)
        }
      },
      { root, rootMargin: '600px 0px' }
    )
    io.observe(el)
    return () => io.disconnect()
  }, [load])

  return (
    <div className="page">
      <div className="cat-bar">
        <div className="chip-row" role="tablist" aria-label="片源分类">
          {CHIPS.map((c) => (
            <button
              key={c.key}
              type="button"
              role="tab"
              aria-selected={cat === c.key}
              className={`chip${cat === c.key ? ' active' : ''}`}
              onClick={() => {
                if (c.key !== cat) setCat(c.key)
              }}
            >
              {c.label}
            </button>
          ))}
        </div>
        {items.length ? <span className="cat-count">{items.length} 部</span> : null}
      </div>

      {items.length ? (
        <div className="home-grid cat-grid">
          {items.map((vod) => (
            <VodCard key={`${vod.siteId}-${vod.vodId}`} vod={vod} />
          ))}
        </div>
      ) : null}

      {!items.length && loading ? (
        <div className="home-grid cat-grid">
          {Array.from({ length: 12 }, (_, i) => (
            <div className="vod-card" key={i}>
              <span className="skeleton sk-poster" />
              <div className="vod-card-body">
                <span className="skeleton sk-line" />
              </div>
            </div>
          ))}
        </div>
      ) : null}

      {err ? (
        <div className="cat-empty">
          <Icon name="folder" size={24} />
          <p>{err}</p>
          <button type="button" className="btn btn-sm" onClick={() => void load(cat, 0, true)}>
            <Icon name="refresh" size={13} /> 重试
          </button>
        </div>
      ) : null}

      <div className="cat-foot">
        {loading && items.length ? <span className="spin" /> : null}
        {!loading && items.length && !hasMore ? <span>到底了</span> : null}
      </div>
      <div ref={sentinel} style={{ height: 1 }} />
    </div>
  )
}
