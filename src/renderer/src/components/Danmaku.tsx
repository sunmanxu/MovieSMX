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
}

/**
 * 弹幕层：自己算位置，不用现成的弹幕库。
 * 视频暂停就整体冻住，往回拖就直接清屏重排。
 */
export function Danmaku({ art, items, enabled, opacity, area, fontSize, lineGap, speed }: Props): JSX.Element {
  const layerRef = useRef<HTMLDivElement>(null)
  const ptrRef = useRef(0)
  const lastRef = useRef(0)
  const lanesRef = useRef<number[]>([])

  // 换集/换片：从头开始
  useEffect(() => {
    ptrRef.current = 0
    lastRef.current = 0
    lanesRef.current = []
    layerRef.current?.replaceChildren()
  }, [items])

  useEffect(() => {
    const layer = layerRef.current
    if (!layer || !art || !enabled || items.length === 0) {
      if (layer) layer.replaceChildren()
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
    }

    const spawn = (item: DanmakuItem): void => {
      const el = document.createElement('span')
      el.className = 'dm-item'
      el.textContent = item.text
      el.style.fontSize = `${fontSize}px`
      if (item.color) el.style.color = item.color
      layer.appendChild(el)

      const width = el.offsetWidth
      // 顶部/底部弹幕也一起排队滚动，规则统一就不会叠在一起
      const lane = pickLane(width)
      el.style.top = `${lane * laneH}px`
      const span = layer.clientWidth + width
      el.style.setProperty('--from', `${layer.clientWidth}px`)
      el.style.setProperty('--to', `${-width}px`)
      el.style.animationDuration = `${Math.max(6, span / spd)}s`
      el.addEventListener('animationend', () => el.remove(), { once: true })
    }

    const pickLane = (width: number): number => {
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
      // 下一条要等前一条的尾巴离开右边缘，否则文字会叠在一起
      lanesRef.current[best] = Math.max(now, bestFree) + (width / spd) * 1000 + 260
      return best
    }

    const countLanes = (): number => {
      const h = layer.clientHeight
      return Math.max(1, Math.floor(h / laneH))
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
          if (spawnBudget <= 0) continue
          // 屏幕上同时飘的字别太多，糊住画面就没法看了
          if (layer.childElementCount > 42) continue
          spawnBudget--
          spawn(item)
        }
        if (spawnBudget < 8) spawnBudget += 0.08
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
  }, [art, items, enabled, fontSize, lineGap, speed])

  return (
    <div
      ref={layerRef}
      className="dm-layer"
      style={{ opacity, height: `${dmArea(area) * 74}%` }}
      aria-hidden
    />
  )
}
