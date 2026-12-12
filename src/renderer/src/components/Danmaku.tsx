import { useEffect, useRef } from 'react'
import type Artplayer from 'artplayer'
import type { DanmakuItem } from '@shared/types'
import { dmArea } from '@/lib/danmaku'

interface Props {
  art: Artplayer | null
  items: DanmakuItem[]
  enabled: boolean
  opacity: number
  /** 显示区域：占画面高度的比例，0.25~1 */
  area: number
  /** 字号 px */
  fontSize: number
  /** 行间距倍数 */
  lineGap: number
  /** 滚动速度 px / 秒，越大越快 */
  speed: number
  /** 防止重叠：轨道全占着就排队等，宁可晚一步也不糊在一起 */
  noOverlap: boolean
}

/** 等太久还没轮到就丢掉，别让弹幕越积越多、跟画面完全脱节 */
const QUEUE_TTL = 2600

/**
 * 弹幕层：自己算位置，不用现成的弹幕库。
 * 视频暂停就整体冻住，往回拖就直接清屏重排。
 *
 * 重叠的根源是「轨道都占着还硬塞」，所以这里改成：没空轨就先挂起，
 * 等轨道空出来再放；实在等太久（做成 2.6 秒）就丢掉这一条。
 */
export function Danmaku({
  art,
  items,
  enabled,
  opacity,
  area,
  fontSize,
  lineGap,
  speed,
  noOverlap
}: Props): JSX.Element {
  const layerRef = useRef<HTMLDivElement>(null)
  const ptrRef = useRef(0)
  const lastRef = useRef(0)
  const lanesRef = useRef<number[]>([])
  /** 没轮到轨道的弹幕，按到达顺序排着 */
  const queueRef = useRef<{ item: DanmakuItem; at: number }[]>([])

  // 换集/换片：从头开始
  useEffect(() => {
    ptrRef.current = 0
    lastRef.current = 0
    lanesRef.current = []
    queueRef.current = []
    layerRef.current?.replaceChildren()
  }, [items])

  useEffect(() => {
    const layer = layerRef.current
    if (!layer || !art || !enabled || items.length === 0) {
      if (layer) layer.replaceChildren()
      queueRef.current = []
      return
    }

    let raf = 0
    let alive = true
    let spawnBudget = 6
    const laneH = Math.max(14, Math.round(fontSize * lineGap))
    const spd = Math.max(40, speed)

    const clear = (): void => {
      layer.replaceChildren()
      lanesRef.current = []
      queueRef.current = []
    }

    const countLanes = (): number => {
      const h = layer.clientHeight
      return Math.max(1, Math.floor(h / laneH))
    }

    /**
     * 挑一条轨道：返回 null 表示现在没有空位。
     * 「空」的判定是前一条的尾巴已经完全进入画面，新的一条才敢接上。
     */
    const pickLane = (width: number): number | null => {
      const laneCount = Math.max(1, countLanes())
      const now = performance.now()
      let best = 0
      let bestFree = Infinity
      for (let i = 0; i < laneCount; i++) {
        const free = lanesRef.current[i] ?? 0
        if (free < bestFree) {
          bestFree = free
          best = i
        }
      }
      if (noOverlap && bestFree > now) return null
      // 留 170ms 余量：字宽测量和动画起帧有一点点误差，不然会擦到边
      lanesRef.current[best] = Math.max(now, bestFree) + (width / spd) * 1000 + 170
      return best
    }

    const spawn = (item: DanmakuItem): boolean => {
      const el = document.createElement('span')
      el.className = 'dm-item'
      el.textContent = item.text
      el.style.fontSize = `${fontSize}px`
      if (item.color) el.style.color = item.color
      // 先藏起来量宽度，免得没抢到轨道时闪一下
      el.style.visibility = 'hidden'
      layer.appendChild(el)

      const width = el.offsetWidth
      const lane = pickLane(width)
      if (lane === null) {
        el.remove()
        return false
      }

      el.style.visibility = ''
      el.style.top = `${lane * laneH}px`
      const span = layer.clientWidth + width
      el.style.setProperty('--from', `${layer.clientWidth}px`)
      el.style.setProperty('--to', `${-width}px`)
      el.style.animationDuration = `${Math.max(6, span / spd)}s`
      el.addEventListener('animationend', () => el.remove(), { once: true })
      return true
    }

    /** 把排队里的往外放，放不动就停（保持先后顺序） */
    const drain = (): void => {
      const now = performance.now()
      while (queueRef.current.length) {
        const head = queueRef.current[0]
        // 拖太久了就丢掉，别让屏幕上出现「说上一句话」的弹幕
        if (now - head.at > QUEUE_TTL) {
          queueRef.current.shift()
          continue
        }
        if (spawnBudget <= 0) return
        if (layer.childElementCount > 42) return
        if (!spawn(head.item)) return
        queueRef.current.shift()
        spawnBudget--
      }
    }

    const seekIndex = (t: number): number => {
      let lo = 0
      let hi = items.length - 1
      let res = items.length
      while (lo <= hi) {
        const mid = (lo + hi) >> 1
        if (items[mid].time >= t) {
          res = mid
          hi = mid - 1
        } else lo = mid + 1
      }
      return res
    }

    const tick = (): void => {
      if (!alive) return
      const t = art.video.currentTime
      const prev = lastRef.current
      layer.classList.toggle('paused', art.video.paused)

      if (t < prev - 1.5 || t > prev + 3) {
        // 拖进度或刚开始：清屏，从新位置往后接
        ptrRef.current = seekIndex(t)
        clear()
        spawnBudget = 8
      } else if (!art.video.paused) {
        while (ptrRef.current < items.length && items[ptrRef.current].time <= t) {
          const item = items[ptrRef.current]
          ptrRef.current++
          if (item.time < t - 1.2) continue // 太旧的不要，避免瞬间糊屏
          if (layer.childElementCount > 42 || spawnBudget <= 0) {
            // 排不上就挂起，等有空位（防止重叠时才会真的等）
            if (queueRef.current.length < 60) queueRef.current.push({ item, at: performance.now() })
            continue
          }
          if (!spawn(item)) {
            if (queueRef.current.length < 60) queueRef.current.push({ item, at: performance.now() })
            continue
          }
          spawnBudget--
        }
        if (spawnBudget < 8) spawnBudget += 0.08
        drain()
      }

      lastRef.current = t
      raf = requestAnimationFrame(tick)
    }

    raf = requestAnimationFrame(tick)
    return () => {
      alive = false
      cancelAnimationFrame(raf)
      clear()
    }
  }, [art, items, enabled, fontSize, lineGap, speed, noOverlap])

  return (
    <div
      ref={layerRef}
      className="dm-layer"
      style={{ opacity, height: `${dmArea(area) * 74}%` }}
      // 留个口子给排查用：on:条数 = 正在放，off:条数 = 没开或没取到
      data-dm={`${enabled ? 'on' : 'off'}:${items.length}`}
      aria-hidden
    />
  )
}
