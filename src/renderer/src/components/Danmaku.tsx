import { useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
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
  /** 防重叠：一条轨道的上一条尾巴进了画面才接新的，不去糊成一坨 */
  noOverlap: boolean
  /** 弹幕整体延后秒数（正数=比视频时间轴晚），片头带广告时用来对齐 */
  delay?: number
  /** 画面贴底后顶部黑带的高度（px）；给了就整层挪进黑带，只占画面之外 */
  band?: number | null
}

interface Live {
  text: string
  color: string
  /** 当前左缘 x（px，相对弹幕层） */
  x: number
  /** 宽度 */
  w: number
  lane: number
}

/**
 * 迟到超过这个秒数的弹幕直接丢，不再排队补放。
 * 拖动进度条、卡顿、后台切回来都会一次性涌进一堆"该在几秒前出现"的弹幕，
 * 补放的结果就是它们在当前时刻挤成一坨、并且一直往后排，时间轴越拖越长。
 */
const LATE_WINDOW = 1.2
/** 一帧最多放几条，避免跳转瞬间把整屏轨道一次塞满 */
const MAX_PER_TICK = 6
/** 首尾之间留一点缝，贴着边也算糊在一起 */
const MIN_GAP = 30
/** 同屏上限：和 TV / 安卓保持一致，超过就先不放了 */
const MAX_ON_SCREEN = 80
/** PC 端按 60fps 封顶，高刷屏不至于空转 */
const TARGET_FPS = 60
const FRAME_SEC = 1 / TARGET_FPS
const DM_FONT =
  "'PingFang SC', 'Microsoft YaHei UI', 'Microsoft YaHei', system-ui, sans-serif"

/** 从待放里随机抽 n 条（保持原有时间顺序）：轨道不够时按用户要的「拥挤就随机丢一部分」 */
function sampleKeepOrder<T>(arr: T[], n: number): T[] {
  if (arr.length <= n) return arr
  const idx = new Set<number>()
  while (idx.size < n) idx.add(Math.floor(Math.random() * arr.length))
  return [...idx].sort((a, b) => a - b).map((i) => arr[i])
}

/**
 * 弹幕层（Canvas 单层渲染）。
 *
 * 不再为每条弹幕创建 DOM span / 合成层：所有弹幕只存在数组里，由一张 canvas 统一绘制。
 * 位置自己算、位置自己推（rAF 驱动），这样「每条弹幕此刻在哪儿、尾巴到没到边界」
 * 都是可读的真值，排轨道不用靠估算时长，不会出现「全屏只剩一条」或者「一堆糊在同一行」。
 *
 * 不重叠的判定：同一轨道里最靠右那条的尾巴离开了右边界（留 MIN_GAP），
 * 新的一条才从右边进场。所有弹幕速度一致，进场后间距恒定，不会追尾。
 * 轨道全占着就把这条挂起，等空出来再放（最多等 4 秒）。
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
  noOverlap,
  delay = 0,
  band
}: Props): JSX.Element {
  const layerRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const ptrRef = useRef(0)
  const liveRef = useRef<Live[]>([])

  // 换集/换片：从头开始
  useEffect(() => {
    ptrRef.current = 0
    liveRef.current = []
  }, [items])

  useEffect(() => {
    const layer = layerRef.current
    const canvas = canvasRef.current
    if (!layer || !canvas) return
    const ctx = canvas.getContext('2d', { alpha: true })
    if (!ctx) return

    liveRef.current = []
    ptrRef.current = 0
    if (!art || !enabled || items.length === 0) {
      canvas.width = 0
      canvas.height = 0
      return
    }

    const wantLaneH = Math.max(14, Math.round(fontSize * lineGap))
    /*
     * 贴底模式下弹幕区就是画面上方那条黑带，行距要看黑带高度自己定：
     * 先按期望行距算能放几行，再把黑带均分下去，最后一行刚好贴到黑带底边 ——
     * 窗口拉方、拉扁、拉宽，弹幕都能把这块塞满，不受「显示区域」那个百分比影响。
     * 均分后如果比「字不叠在一起」的下限还窄，就把行数减一档再均分，
     * 保证既不重叠、也不在底边留一条空。
     */
    const bandH = band && band > 0 ? band : 0
    let bandLanes = 0
    let laneH = wantLaneH
    if (bandH > 0) {
      bandLanes = Math.max(3, Math.floor(bandH / Math.min(wantLaneH, 44)))
      const minLane = Math.max(14, Math.round(fontSize * 1.15))
      if (bandH / bandLanes < minLane) bandLanes = Math.max(1, Math.floor(bandH / minLane))
      laneH = Math.max(14, Math.round(bandH / bandLanes))
    }
    const spd = Math.max(40, speed)
    const font = `600 ${fontSize}px ${DM_FONT}`
    const strokeWidth = Math.max(2, Math.round(fontSize * 0.16))
    /** 每条轨道上一次被用到的时刻，挑轨道时优先最久没用过的 */
    const laneUse: number[] = []
    const widthCache = new Map<string, number>()
    let raf = 0
    let alive = true
    let lastProcess = performance.now()
    let acc = 0
    let prevT = -1
    let layoutDirty = true
    let needDraw = true
    let hasPainted = false
    let curH = 0
    let dpr = 1

    const clearAll = (): void => {
      liveRef.current = []
      laneUse.length = 0
      needDraw = true
    }

    /** 显示区的基准高度：按父容器高度 × 显示区域算，窗口缩放会跟着变，只用来定轨道数 */
    const baseH = (): number => {
      // 贴底模式整层就占那条黑带，不参与撑高
      if (band) return Math.round(layer.getBoundingClientRect().height)
      const ph = layer.parentElement?.getBoundingClientRect().height ?? 0
      const raw =
        ph > 0 ? Math.round(ph * dmArea(area) * 0.74) : Math.round(layer.getBoundingClientRect().height)
      // 显示区域再小也要装下完整一行字；但顶部起始位置到画面底部之外放不下，最多到 100%-起始位置
      const minH = fontSize + 8
      const maxH = ph > 0 ? Math.max(1, Math.round(ph - 56)) : raw
      return Math.max(1, Math.round(Math.min(Math.max(raw, minH), maxH)))
    }

    const availH = (): number => baseH()

    const laneCount = (): number => {
      const h = availH()
      if (band) {
        // 贴底黑带的行数已经由黑带高度均分好了，按原方式取
        return Math.max(1, Math.floor(h / laneH))
      }
      // 最后一条轨道只要字本身放得下就算可用，不能按 floor(h/laneH) 少算一行
      const n = Math.floor((h - fontSize * 1.12) / laneH) + 1
      return Math.max(1, n)
    }

    /** 某条轨道上最靠右的那条弹幕的尾巴位置；空轨道返回 -Infinity */
    const laneTail = (lane: number): number => {
      let tail = -Infinity
      for (const l of liveRef.current) {
        if (l.lane !== lane) continue
        const r = l.x + l.w
        if (r > tail) tail = r
      }
      return tail
    }

    /** 现在能接新弹幕的轨道，按「最久没用过」排在前面 */
    const freeLanes = (): number[] => {
      const n = laneCount()
      const cw = layer.clientWidth
      const out: number[] = []
      for (let i = 0; i < n; i++) {
        if (laneTail(i) <= cw - MIN_GAP) out.push(i)
      }
      out.sort((a, b) => (laneUse[a] ?? 0) - (laneUse[b] ?? 0))
      return out
    }

    /** 把一条弹幕钉在指定轨道上；量不出宽度（字体没就绪）就当失败 */
    const spawnOn = (item: DanmakuItem, lane: number): boolean => {
      if (liveRef.current.length >= MAX_ON_SCREEN) return false
      let w = widthCache.get(item.text)
      if (w === undefined) {
        ctx.font = font
        w = ctx.measureText(item.text).width
        widthCache.set(item.text, w)
      }
      if (w <= 0) return false

      const x = layer.clientWidth + 2
      laneUse[lane] = performance.now()
      liveRef.current.push({
        text: item.text,
        color: item.color || '#ffffff',
        x,
        w,
        lane
      })
      needDraw = true
      return true
    }

    const advance = (dt: number): void => {
      const live = liveRef.current
      let n = 0
      for (let i = 0; i < live.length; i++) {
        const l = live[i]
        l.x -= spd * dt
        if (l.x + l.w < -8) {
          needDraw = true
          continue
        }
        live[n++] = l
      }
      live.length = n
    }

    /**
     * 弹幕优先于画面：窗口拉矮时轨道数会跟着变少，但屏幕上的弹幕一条都不许被裁掉。
     * 层高按「基准高」和「最下面那条弹幕的底边」取大的那个 —— 窗口缩小时层自己长高，
     * 撑到已有弹幕都露出来为止，代价是往下多压一点画面（这正是要的优先级）。
     */
    const fitLayer = (): void => {
      if (band) return
      let deep = 0
      for (const l of liveRef.current) {
        const bottom = (l.lane + 1) * laneH
        if (bottom > deep) deep = bottom
      }
      const want = Math.max(baseH(), deep)
      if (want !== curH) {
        layer.style.height = `${want}px`
        curH = want
      }
    }

    /** 画布尺寸跟着容器 + DPR 走；尺寸变了 canvas 会自动清空，所以要重画 */
    const syncCanvas = (): void => {
      const nextDpr = Math.min(2, window.devicePixelRatio || 1)
      const w = Math.max(1, Math.round(layer.clientWidth))
      const h = Math.max(1, Math.round(layer.clientHeight))
      const bw = Math.max(1, Math.round(w * nextDpr))
      const bh = Math.max(1, Math.round(h * nextDpr))
      if (canvas.width !== bw || canvas.height !== bh) {
        canvas.width = bw
        canvas.height = bh
        hasPainted = false
      }
      dpr = nextDpr
    }

    const clearCanvas = (): void => {
      ctx.setTransform(1, 0, 0, 1, 0, 0)
      ctx.clearRect(0, 0, canvas.width, canvas.height)
    }

    const draw = (): void => {
      syncCanvas()
      const live = liveRef.current
      // 空画面不空刷：只有之前画过才清一次
      if (live.length === 0) {
        if (hasPainted) {
          clearCanvas()
          hasPainted = false
        }
        needDraw = false
        layer.dataset.stat = `${laneCount()}|0|${noOverlap ? 'n' : 'f'}`
        return
      }

      clearCanvas()
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      ctx.font = font
      ctx.textAlign = 'left'
      ctx.textBaseline = 'middle'
      ctx.lineJoin = 'round'
      ctx.miterLimit = 2
      ctx.lineWidth = strokeWidth
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.92)'

      const layerH = layer.clientHeight || curH || 1
      const half = fontSize * 0.55
      const maxY = Math.max(half, layerH - half)
      for (let i = 0; i < live.length; i++) {
        const l = live[i]
        const x = Math.round(l.x * dpr) / dpr
        const centerY = Math.min(Math.max(l.lane * laneH + laneH / 2, half), maxY)
        const y = Math.round(centerY * dpr) / dpr
        ctx.strokeText(l.text, x, y)
        ctx.fillStyle = l.color
        ctx.fillText(l.text, x, y)
      }
      hasPainted = true
      needDraw = false
      layer.dataset.stat = `${laneCount()}|${live.length}|${noOverlap ? 'n' : 'f'}`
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

    const tick = (ts: number): void => {
      if (!alive) return
      raf = requestAnimationFrame(tick)

      const v = art.video
      const playing = !v.paused && !v.ended
      const t = v.currentTime - delay

      if (prevT < 0 || t < prevT - 1.5 || t > prevT + 3) {
        // 拖进度：清屏，从新位置往后接（不把跳过区间的弹幕补放出来）
        ptrRef.current = seekIndex(t)
        clearAll()
        prevT = t
        fitLayer()
        draw()
        layoutDirty = false
        acc = 0
        lastProcess = ts
        return
      }

      if (!playing) {
        // 暂停 / 缓冲：不推进、不空刷；只有窗口尺寸变化或需要重画时才动一次
        if (layoutDirty || needDraw) {
          if (layoutDirty) {
            fitLayer()
            layoutDirty = false
          }
          draw()
        }
        prevT = t
        lastProcess = ts
        acc = 0
        return
      }

      const elapsed = Math.max(0, (ts - lastProcess) / 1000)
      lastProcess = ts
      acc += elapsed
      if (acc < FRAME_SEC) return
      const dt = Math.min(0.12, acc)
      // 消费掉一帧的预算，剩余的留到下一帧；切后台回来时别一次补太多
      acc = Math.min(acc - FRAME_SEC, FRAME_SEC)

      /*
       * 把这一帧「已经到点」的弹幕收出来：
       * 迟太多的直接扔，不排队；剩下的按轨道空位放，放不下的随机丢一部分。
       * 这样拖进度、卡顿、切后台回来都不会出现「一堆弹幕在当前位置挤成一团、
       * 还一直往后排」—— 该出现的那几秒放完就翻篇。
       */
      const due: DanmakuItem[] = []
      while (ptrRef.current < items.length && items[ptrRef.current].time <= t) {
        const item = items[ptrRef.current]
        ptrRef.current++
        if (item.time < t - LATE_WINDOW) continue
        due.push(item)
      }

      if (due.length) {
        let lanes = freeLanes()
        // 关掉防重叠时，轨道全满也允许硬塞一条到最空的那条
        if (!noOverlap && lanes.length === 0) {
          let best = 0
          let bestTail = Infinity
          for (let i = 0; i < laneCount(); i++) {
            const tl = laneTail(i)
            if (tl < bestTail) {
              bestTail = tl
              best = i
            }
          }
          lanes = [best]
        }
        const cap = Math.min(MAX_PER_TICK, lanes.length)
        if (cap > 0) {
          const chosen = sampleKeepOrder(due, cap)
          for (let i = 0; i < chosen.length; i++) {
            const lane = lanes[i]
            if (lane === undefined) break
            if (!spawnOn(chosen[i], lane)) break
          }
        }
      }

      advance(dt)
      if (layoutDirty) {
        layoutDirty = false
      }
      fitLayer()
      draw()

      prevT = t
    }

    // 窗口 / 全屏 / 缩放变化时重算轨道和画布尺寸
    const onResize = (): void => {
      layoutDirty = true
      needDraw = true
    }
    const ro = new ResizeObserver(onResize)
    if (layer.parentElement) ro.observe(layer.parentElement)
    window.addEventListener('resize', onResize)

    fitLayer()
    draw()
    lastProcess = performance.now()
    acc = 0
    raf = requestAnimationFrame(tick)

    return () => {
      alive = false
      cancelAnimationFrame(raf)
      ro.disconnect()
      window.removeEventListener('resize', onResize)
      liveRef.current = []
      canvas.width = 0
      canvas.height = 0
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [art, items, enabled, fontSize, lineGap, speed, noOverlap, area, delay, band])

  /*
   * 弹幕层必须和 PlayerBar 一样挂进 .art-video-player：
   * 全屏是对播放器根节点 requestFullscreen 的，浏览器只渲染全屏元素自己的子树，
   * 弹幕层留在外面的 .player-page 下，一点全屏就被挡在顶层后面，看起来就是弹幕全没了。
   */
  const host: Element | null = art
    ? ((art as unknown as { template?: { $player?: HTMLElement | null } }).template?.$player ?? null)
    : null

  const layer = (
    <div
      ref={layerRef}
      className={`dm-layer${band ? ' is-band' : ''}`}
      style={
        band
          ? { opacity, top: 0, height: `${band}px` }
          : { opacity, height: `${dmArea(area) * 74}%` }
      }
      // 留个口子给排查用：on:条数 = 正在放，off:条数 = 没开或没取到
      data-dm={`${enabled ? 'on' : 'off'}:${items.length}`}
      aria-hidden
    >
      <canvas ref={canvasRef} className="dm-canvas" aria-hidden />
    </div>
  )

  return host ? createPortal(layer, host) : <></>
}