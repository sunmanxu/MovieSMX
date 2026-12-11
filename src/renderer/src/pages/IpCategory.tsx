import { useEffect, useMemo, useRef, useState } from 'react'
import type { RatingHint, Vod } from '@shared/types'
import { VodCard } from '@/components/VodCard'
import { Icon } from '@/components/Icon'
import { primeRatings, useStore } from '@/store'
import { metaKeyOf } from '@/lib/rating'

type Owner = 'marvel' | 'dc'
type Kind = 'movie' | 'tv'
type IpSort = 'series' | 'timeline' | 'rating' | 'yearNew' | 'yearOld'

const SORTS: { key: IpSort; label: string; tip: string }[] = [
  { key: 'series', label: '系列聚合', tip: '同一系列排在一块：钢铁侠 1、2、3 挨着' },
  { key: 'timeline', label: '时间线', tip: '按官方剧情时间线顺序，跨系列串联' },
  { key: 'rating', label: '评分', tip: '豆瓣分优先，没有就看烂番茄' },
  { key: 'yearNew', label: '新→旧', tip: '上映年份新的在前' },
  { key: 'yearOld', label: '旧→新', tip: '上映年份老的在前' }
]

const KIND_KEY = 'moviesmx.ipkind'
const SORT_KEY = 'moviesmx.ipsort'

function yearOf(v: Vod): number {
  const hit = /(\d{4})/.exec(String(v.year ?? ''))
  return hit ? Number(hit[1]) : 0
}

function scoreOf(v: Vod, ratings: Record<string, RatingHint>): number {
  const h = ratings[metaKeyOf(v.name, v.year ?? '')]
  if (!h) return -1
  if (typeof h.douban === 'number') return h.douban
  if (typeof h.tomato === 'number') return h.tomato / 10
  return -1
}

export function IpCategory({ owner }: { owner: Owner }): JSX.Element {
  const [kind, setKind] = useState<Kind>(() => (localStorage.getItem(KIND_KEY) === 'tv' ? 'tv' : 'movie'))
  const [sort, setSort] = useState<IpSort>(() => {
    const saved = localStorage.getItem(SORT_KEY)
    return (SORTS.find((s) => s.key === saved)?.key ?? 'series') as IpSort
  })
  const [items, setItems] = useState<Vod[]>([])
  const [scan, setScan] = useState({ running: false, done: 0, total: 0, at: 0 })
  const [tick, setTick] = useState(0)
  const alive = useRef(true)
  const forceRef = useRef(false)
  const ratings = useStore((s) => s.ratings)

  // 扫片源是慢活：先给缓存，扫的过程每 800ms 轮询一次进度，边扫边出片
  useEffect(() => {
    alive.current = true
    let timer = 0
    const pull = async (): Promise<void> => {
      try {
        const force = forceRef.current
        forceRef.current = false
        const r = await window.api.ip.feed(owner, force)
        if (!alive.current) return
        setItems(r.items)
        setScan({ running: r.running, done: r.done, total: r.total, at: r.at })
        if (r.running) timer = window.setTimeout(() => void pull(), 250)
      } catch {
        if (alive.current) setScan((s) => ({ ...s, running: false }))
      }
    }
    void pull()
    return () => {
      alive.current = false
      window.clearTimeout(timer)
    }
  }, [owner, tick])

  useEffect(() => {
    if (!items.length) return
    void primeRatings(items.map((v) => ({ name: v.name, year: v.year ?? '', sub: v.sub ?? '' })))
  }, [items])

  const pool = useMemo(() => items.filter((v) => (v.ip?.kind ?? 'movie') === kind), [items, kind])

  /** 系列聚合：按系列首部的位置把整组拎到一起，组内按序号 */
  const groups = useMemo(() => {
    if (sort !== 'series') return null
    const map = new Map<string, Vod[]>()
    for (const v of pool) {
      const s = v.ip?.series ?? '其他'
      const arr = map.get(s) ?? []
      arr.push(v)
      map.set(s, arr)
    }
    const list = [...map.entries()].map(([series, arr]) => {
      arr.sort((a, b) => {
        const na = a.ip?.no ?? 1
        const nb = b.ip?.no ?? 1
        if (na !== nb) return na - nb
        return (a.ip?.line ?? 0) - (b.ip?.line ?? 0)
      })
      const min = Math.min(...arr.map((v) => v.ip?.line ?? 999))
      const year = Math.min(...arr.map((v) => yearOf(v) || 9999))
      return { series, items: arr, min, year }
    })
    list.sort((a, b) => a.min - b.min || a.year - b.year)
    return list
  }, [pool, sort])

  /** 成系列的（≥2 部）单独成组，单片汇到末尾一个网格，别让 18 个 1 部的组把版面撑散 */
  const seriesGroups = useMemo(() => groups?.filter((g) => g.items.length > 1) ?? null, [groups])
  const singles = useMemo(
    () => groups?.filter((g) => g.items.length === 1).map((g) => g.items[0]) ?? [],
    [groups]
  )

  const flat = useMemo(() => {
    if (sort === 'series') return null
    const arr = [...pool]
    if (sort === 'timeline')
      arr.sort(
        (a, b) =>
          (a.ip?.line ?? 999) - (b.ip?.line ?? 999) ||
          (a.ip?.no ?? 0) - (b.ip?.no ?? 0) ||
          (yearOf(a) || 9999) - (yearOf(b) || 9999)
      )
    else if (sort === 'rating') arr.sort((a, b) => scoreOf(b, ratings) - scoreOf(a, ratings))
    else if (sort === 'yearNew') arr.sort((a, b) => yearOf(b) - yearOf(a))
    else arr.sort((a, b) => (yearOf(a) || 9999) - (yearOf(b) || 9999))
    return arr
  }, [pool, sort, ratings])

  const ratedCount = pool.reduce((n, v) => n + (scoreOf(v, ratings) > 0 ? 1 : 0), 0)
  const label = owner === 'marvel' ? '漫威' : 'DC'

  return (
    <div className="ip-wrap">
      <div className="cat-tools ip-tools">
        <div className="seg seg-sm" role="group" aria-label="子分类">
          <button
            type="button"
            className={kind === 'movie' ? 'on' : ''}
            onClick={() => {
              setKind('movie')
              localStorage.setItem(KIND_KEY, 'movie')
            }}
          >
            电影
          </button>
          <button
            type="button"
            className={kind === 'tv' ? 'on' : ''}
            onClick={() => {
              setKind('tv')
              localStorage.setItem(KIND_KEY, 'tv')
            }}
          >
            剧集
          </button>
        </div>

        <span className="cat-sort-label">排序</span>
        <div className="seg seg-sm" role="group" aria-label="排序方式">
          {SORTS.map((s) => (
            <button
              key={s.key}
              type="button"
              title={s.tip}
              className={sort === s.key ? 'on' : ''}
              onClick={() => {
                setSort(s.key)
                localStorage.setItem(SORT_KEY, s.key)
              }}
            >
              {s.label}
            </button>
          ))}
        </div>

        {scan.running ? (
          <span className="cat-count">
            <span className="spin" /> 正在扫片源 {scan.done}/{scan.total}
          </span>
        ) : pool.length ? (
          <span className="cat-count">
            {pool.length} 部{sort === 'rating' ? ` · 已评分 ${ratedCount}` : ''}
          </span>
        ) : null}

        {!scan.running ? (
          <button
            type="button"
            className="btn btn-sm ip-rescan"
            title="重新扫一遍片源"
            onClick={() => {
              forceRef.current = true
              setScan({ running: true, done: 0, total: 0, at: 0 })
              setTick((n) => n + 1)
            }}
          >
            <Icon name="refresh" size={12} /> 重扫
          </button>
        ) : null}
      </div>

      {seriesGroups
        ? seriesGroups.map((g) => (
            <section className="ip-group" key={g.series}>
              <h3 className="ip-group-title">
                {g.series}
                <span className="muted"> · {g.items.length} 部</span>
              </h3>
              <div className="home-grid cat-grid">
                {g.items.map((v) => (
                  <VodCard key={`${v.siteId}-${v.vodId}`} vod={v} />
                ))}
              </div>
            </section>
          ))
        : null}

      {singles.length ? (
        <section className="ip-group">
          <h3 className="ip-group-title">
            单片
            <span className="muted"> · {singles.length} 部</span>
          </h3>
          <div className="home-grid cat-grid">
            {singles.map((v) => (
              <VodCard key={`${v.siteId}-${v.vodId}`} vod={v} />
            ))}
          </div>
        </section>
      ) : null}

      {flat?.length ? (
        <div className="home-grid cat-grid">
          {flat.map((v) => (
            <VodCard key={`${v.siteId}-${v.vodId}`} vod={v} />
          ))}
        </div>
      ) : null}

      {!pool.length && scan.running ? (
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

      {!pool.length && !scan.running ? (
        <div className="cat-empty">
          <Icon name="folder" size={24} />
          <p>
            {label}分类里还没扫到{kind === 'movie' ? '电影' : '剧集'}，片源里可能暂时没有，点「重扫」再试一次
          </p>
        </div>
      ) : null}
    </div>
  )
}
