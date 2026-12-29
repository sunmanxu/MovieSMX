import { useCallback, useEffect, useRef } from 'react'
import type { MutableRefObject } from 'react'
import type Artplayer from 'artplayer'

export const BRIGHT_MAX = 100

export type AdjustKind = 'video' | 'hw' | 'volume'

export interface HoldPillState {
  value: string
  text: string
  dir: 'up' | 'down' | 'none'
}

export interface HwBrightnessRefValue {
  supported: boolean
  value: number
  /** 本地手势刚设置过硬件亮度时递增，避免刷新请求的旧回包覆盖新值 */
  localSeq?: number
}

export interface BrightnessRefs {
  videoBrightRef: MutableRefObject<number>
  hwBrightRef: MutableRefObject<HwBrightnessRefValue>
  refreshHwBright: () => Promise<void>
}

/** 播放页可见时轻量同步一次显示器硬件亮度（还要和 HubSMX 共用同一块屏幕） */
const HW_BRIGHT_POLL_MS = 1500

/** 画面亮度用视频滤镜压暗，与显示器硬件亮度互不影响 */
export function applyVideoDim(video: HTMLVideoElement | null | undefined, percent: number): void {
  if (!video) return
  const p = Math.min(BRIGHT_MAX, Math.max(0, Math.round(percent)))
  video.style.filter = p >= 100 ? '' : `brightness(${(p / 100).toFixed(3)})`
}

export function readSavedVideoBright(): number {
  try {
    const raw = localStorage.getItem('smx.brightness.video') ?? localStorage.getItem('smx.brightness')
    const parsed = Number(raw ?? 100)
    if (Number.isFinite(parsed)) return Math.min(BRIGHT_MAX, Math.max(0, Math.round(parsed)))
  } catch {
    /* ignore */
  }
  return 100
}

/** 播放页共用：读取已保存的画面亮度 / 显示器亮度，并在播放器换实例时重新套用画面滤镜 */
export function usePlayerBrightness(art: Artplayer | null): BrightnessRefs {
  const videoBrightRef = useRef(readSavedVideoBright())
  const hwBrightRef = useRef<HwBrightnessRefValue>({ supported: false, value: 100, localSeq: 0 })
  const refreshSeqRef = useRef(0)
  const hwRefreshRef = useRef<{ seq: number; promise: Promise<void> } | null>(null)

  const refreshHwBright = useCallback((): Promise<void> => {
    const api = window.api?.display
    if (!api?.brightness) return Promise.resolve()
    const localSeq = hwBrightRef.current.localSeq ?? 0
    const existing = hwRefreshRef.current
    if (existing && existing.seq === localSeq) return existing.promise

    const prev = existing?.promise ?? Promise.resolve()
    const reqSeq = ++refreshSeqRef.current
    let p: Promise<void>
    p = prev
      .catch(() => undefined)
      .then(async () => {
        const seqAtStart = hwBrightRef.current.localSeq ?? 0
        const st = await api.brightness()
        // 等回包期间本地手势已经改过亮度，别用旧值盖掉
        if ((hwBrightRef.current.localSeq ?? 0) !== seqAtStart) return
        if (reqSeq !== refreshSeqRef.current) return
        hwBrightRef.current = {
          ...hwBrightRef.current,
          supported: Boolean(st.supported),
          value: Math.min(BRIGHT_MAX, Math.max(0, Math.round(st.value)))
        }
      })
      .catch(() => {
        /* 读不到硬件亮度时保留当前值，需要硬件亮度的操作自动回退到画面亮度 */
      })
      .finally(() => {
        if (hwRefreshRef.current?.promise === p) hwRefreshRef.current = null
      })
    hwRefreshRef.current = { seq: localSeq, promise: p }
    return p
  }, [])

  useEffect(() => {
    applyVideoDim(art?.video, videoBrightRef.current)
  }, [art])

  useEffect(() => {
    let alive = true
    void refreshHwBright()

    const onFocus = (): void => {
      if (alive) void refreshHwBright()
    }
    const onVisibility = (): void => {
      if (alive && document.visibilityState === 'visible') void refreshHwBright()
    }
    window.addEventListener('focus', onFocus)
    document.addEventListener('visibilitychange', onVisibility)
    const timer = window.setInterval(() => {
      if (alive && document.visibilityState === 'visible') void refreshHwBright()
    }, HW_BRIGHT_POLL_MS)

    return () => {
      alive = false
      window.removeEventListener('focus', onFocus)
      document.removeEventListener('visibilitychange', onVisibility)
      window.clearInterval(timer)
    }
  }, [refreshHwBright])

  return { videoBrightRef, hwBrightRef, refreshHwBright }
}

const DEFAULT_IGNORE =
  '.pb-btn, .pb-prog, .player-bar, .player-top, .pan-player-top, .local-top, .win-bar, .drawer, .ctx-menu, ' +
  '.rate-mask, .ps-panel, .rate-menu, .upscale-menu, .ai-up-overlay, .dms-mask, .dms-panel, .player-error, ' +
  '.local-toast, .player-hint, .shift-mask, .shift-menu, .pan-player-tip, .pan-player-toast, .art-bottom, ' +
  '.local-rail, .local-actions'

export interface AttachPlayerGesturesOptions {
  art: Artplayer
  stage: HTMLElement
  videoBrightRef: MutableRefObject<number>
  hwBrightRef: MutableRefObject<HwBrightnessRefValue>
  /** 开始硬件亮度手势前回读一次真实硬件亮度，避免从 HubSMX 改过的旧值起跳 */
  refreshHwBright?: () => Promise<void>
  getHoldRate: () => number
  onPill: (pill: HoldPillState | null) => void
  onZone: (zone: { kind: AdjustKind } | null) => void
  /** 在线播放页用它同步“每部剧单独记音量” */
  onRememberVolume?: (volume: number) => void
  ignoreSelector?: string
}

/**
 * 播放画面快捷操作（鼠标 / 触摸共用）：
 * - 滚轮：按鼠标所在区域调节，左侧 1/4 显示器亮度、中左 1/4 画面亮度、右半屏音量；
 *   每格 1%，高精度滚动累计折算；Ctrl + 滚轮固定画面亮度，Shift + 滚轮固定显示器亮度
 * - 右键按住左右拖：临时调速，点左键可固定倍率，松手恢复原速（未固定时）
 * - 左键 / 触摸长按约 350ms 后左右拖：临时调速，点右键可固定倍率，松手恢复原速（未固定时）
 * - 左键 / 触摸按画面上下拖：左侧 1/4 显示器亮度、中间 1/4 画面亮度、右半屏音量
 */
export function attachPlayerGestures(opts: AttachPlayerGesturesOptions): () => void {
  const {
    art,
    stage,
    videoBrightRef,
    hwBrightRef,
    refreshHwBright,
    getHoldRate,
    onPill,
    onZone,
    onRememberVolume
  } = opts
  const ignoreSelector = opts.ignoreSelector ?? DEFAULT_IGNORE

  const RATE_MIN = 0.1
  const RATE_MAX = 5
  /** 水平拖动每 240px 变化 1 倍速，左滑约 24px 对应 0.1×，方便微调到 0.8 / 0.9 */
  const RATE_DRAG_PX = 240
  let holdTimer = 0
  let pillHideTimer = 0
  let holding = false
  let rightHolding = false
  let restoreRate = 1
  let rateBase = 1
  let holdFromX = 0
  let lastHoldRate = 0
  let holdDir: 'up' | 'down' | 'none' = 'none'
  let holdSource: 'left' | 'right' = 'left'
  /** 刚刚结束一次手势：紧接着的那个 click 是尾巴，得拦掉 */
  let swallowClick = false
  let startX = 0
  let startY = 0
  /** 只有按下画面后才允许手势响应 pointermove，不然光标随便一晃就会触发调亮度/音量 */
  let pressed = false
  let activePointer: number | null = null
  let adjusting: AdjustKind | null = null
  let adjustStartVal = 0
  let adjustSpan = 400
  let adjustPct = 0
  let lastAppliedPct = -1
  let adjustDir: 'up' | 'down' | 'none' = 'none'
  /** 硬件亮度手势先刷新再定起点；用序号避免松手/下一次手势被旧异步回包干扰 */
  let gestureSeq = 0
  let hwAdjustReady = false
  let lastMoveEvent: PointerEvent | null = null
  let hwWheelRefresh: Promise<void> = Promise.resolve()
  let hwWheelActiveUntil = 0
  let zoneHideTimer = 0
  /** 滚轮按累计行程折算 1% 小步，避免高精度触控板一次跳太多 */
  let wheelKind: AdjustKind | null = null
  let wheelAccum = 0
  let wheelAccumTimer = 0
  /** 锁定倍率后的鼠标按下保护时间，拦掉同一次点击的尾巴 */
  let rateLockGuardUntil = 0
  /** 锁定倍率时按键还没松开，等真正松手后再放掉 click 拦截 */
  let lockedPointerPending = false

  const isIgnored = (target: EventTarget | null): boolean => {
    const el = target as HTMLElement | null
    return Boolean(el && typeof el.closest === 'function' && el.closest(ignoreSelector))
  }

  const refreshHw = (): Promise<void> => {
    if (!refreshHwBright) return Promise.resolve()
    return refreshHwBright().catch(() => undefined)
  }

  const adjustLabel = (kind: AdjustKind): string =>
    kind === 'hw'
      ? '显示器亮度（硬件，需与 HubSMX 同步）'
      : kind === 'video'
        ? '画面亮度（CSS 滤镜，仅本机播放画面，不同步）'
        : '音量'

  const clearPillTimer = (): void => {
    if (pillHideTimer) {
      window.clearTimeout(pillHideTimer)
      pillHideTimer = 0
    }
  }

  const showPill = (pill: HoldPillState, hideAfter = 0): void => {
    clearPillTimer()
    onPill(pill)
    if (hideAfter > 0) {
      pillHideTimer = window.setTimeout(() => {
        pillHideTimer = 0
        onPill(null)
      }, hideAfter)
    }
  }

  const putRate = (raw: number, initial = false, source: 'left' | 'right' = holdSource): void => {
    const v = art?.video
    if (!v) return
    const rate = Math.min(RATE_MAX, Math.max(RATE_MIN, Math.round(raw * 10) / 10))
    if (initial) {
      holdDir = 'none'
    } else if (rate > lastHoldRate + 0.001) {
      holdDir = 'up'
    } else if (rate < lastHoldRate - 0.001) {
      holdDir = 'down'
    }
    lastHoldRate = rate
    v.playbackRate = rate
    const lockHint = source === 'right' ? '点左键固定' : '点右键固定'
    const startText = source === 'right' ? `右键拖动调速 · ${lockHint}` : `长按拖动调速 · ${lockHint}`
    const text =
      holdDir === 'up'
        ? `加速 → · ${lockHint}`
        : holdDir === 'down'
          ? `← 减速 · ${lockHint}`
          : initial
            ? startText
            : rate >= RATE_MAX
              ? `已达最高倍速 · ${lockHint}`
              : rate <= RATE_MIN
                ? `已达最低倍速 · ${lockHint}`
                : `左右移动 · ${lockHint}`
    showPill({ value: `${rate.toFixed(1)}×`, text, dir: holdDir })
  }

  /** 调速拖动中点击另一侧按键：把当前倍率固定下来，松手也不再恢复原速 */
  const lockRate = (): void => {
    const v = art?.video
    if (!v) return
    const canLock = rightHolding || (holding && holdSource === 'left')
    if (!canLock) return
    const rate = Math.min(RATE_MAX, Math.max(RATE_MIN, Math.round((v.playbackRate || 1) * 10) / 10))
    v.playbackRate = rate
    window.clearTimeout(holdTimer)
    rightHolding = false
    holding = false
    pressed = false
    activePointer = null
    holdDir = 'none'
    lastMoveEvent = null
    try {
      localStorage.setItem('smx.rate', String(rate))
    } catch {
      /* 存不了就算了，本次播放仍保持固定后的倍率 */
    }
    swallowClick = true
    lockedPointerPending = true
    rateLockGuardUntil = Date.now() + 260
    showPill({ value: `${rate.toFixed(1)}×`, text: '已固定倍率', dir: 'none' }, 1300)
  }

  const applyAdjustValue = (kind: AdjustKind, rounded: number): void => {
    if (kind === 'hw') {
      const cur = hwBrightRef.current
      cur.value = rounded
      cur.localSeq = (cur.localSeq ?? 0) + 1
      void window.api.display.setBrightness(rounded).catch(() => undefined)
    } else if (kind === 'video') {
      videoBrightRef.current = rounded
      applyVideoDim(art?.video, rounded)
      try {
        localStorage.setItem('smx.brightness.video', String(rounded))
        localStorage.removeItem('smx.brightness')
      } catch {
        /* ignore */
      }
    } else {
      const nv = rounded / 100
      if (art) {
        art.volume = nv
        if (nv > 0 && art.muted) art.muted = false
      }
      try {
        localStorage.setItem('smx.volume', String(nv))
      } catch {
        /* ignore */
      }
      onRememberVolume?.(nv)
    }
  }

  const putAdjust = (kind: AdjustKind, raw: number): void => {
    const pct = Math.min(100, Math.max(0, raw))
    if (pct > adjustPct + 0.2) adjustDir = 'up'
    else if (pct < adjustPct - 0.2) adjustDir = 'down'
    adjustPct = pct
    const rounded = Math.round(pct)
    if (rounded !== lastAppliedPct) {
      lastAppliedPct = rounded
      applyAdjustValue(kind, rounded)
    }
    showPill({ value: `${rounded}%`, text: adjustLabel(kind), dir: adjustDir })
  }

  const flashWheelZone = (kind: AdjustKind): void => {
    if (zoneHideTimer) window.clearTimeout(zoneHideTimer)
    onZone({ kind })
    zoneHideTimer = window.setTimeout(() => {
      zoneHideTimer = 0
      if (!pressed && !holding && !adjusting && !rightHolding) onZone(null)
    }, 900)
  }

  const wheelAdjust = (kind: AdjustKind, step: number): void => {
    let effective = kind
    if (effective === 'hw' && !hwBrightRef.current.supported) effective = 'video'
    const cur =
      effective === 'hw'
        ? Math.round(hwBrightRef.current.value)
        : effective === 'video'
          ? Math.round(videoBrightRef.current)
          : Math.round((art.muted ? 0 : (art.video?.volume ?? 0.8)) * 100)
    const next = Math.min(100, Math.max(0, cur + step))
    if (next !== cur) applyAdjustValue(effective, next)
    flashWheelZone(effective)
    showPill(
      { value: `${next}%`, text: adjustLabel(effective), dir: step > 0 ? 'up' : 'down' },
      1100
    )
  }

  const startHold = (e: PointerEvent): void => {
    if (isIgnored(e.target)) return
    const v = art?.video
    if (!v) return

    if (e.pointerType === 'mouse' && e.button === 0 && rightHolding) {
      e.preventDefault()
      e.stopPropagation()
      lockRate()
      return
    }
    if (e.pointerType === 'mouse' && e.button === 2 && holding && holdSource === 'left') {
      e.preventDefault()
      e.stopPropagation()
      lockRate()
      return
    }

    if (e.pointerType === 'mouse' && e.button === 2) {
      e.preventDefault()
      lockedPointerPending = false
      clearPillTimer()
      activePointer = e.pointerId
      pressed = true
      rightHolding = true
      holdSource = 'right'
      holdFromX = e.clientX
      restoreRate = v.playbackRate || 1
      rateBase = restoreRate
      lastHoldRate = 0
      holdDir = 'none'
      putRate(rateBase, true, 'right')
      return
    }

    if (e.button !== 0) return
    lockedPointerPending = false
    gestureSeq += 1
    hwAdjustReady = false
    lastMoveEvent = null
    clearPillTimer()
    holdSource = 'left'
    pressed = true
    activePointer = e.pointerId
    startX = e.clientX
    startY = e.clientY
    holdFromX = e.clientX
    window.clearTimeout(holdTimer)
    holdTimer = window.setTimeout(() => {
      if (adjusting || holding || rightHolding) return
      const cur = art?.video
      // 暂停着的时候长按加速没有意义（也没有画面在动）
      if (!cur || cur.paused) return
      holding = true
      restoreRate = cur.playbackRate || 1
      rateBase = getHoldRate()
      lastHoldRate = 0
      holdDir = 'none'
      putRate(rateBase, true, 'left')
    }, 350)
  }

  const initAdjust = (e: PointerEvent): void => {
    const rect = stage.getBoundingClientRect()
    adjustSpan = Math.max(260, Math.min(520, rect.height * 0.45))
    if (adjusting === 'hw') {
      adjustStartVal = hwBrightRef.current.value
    } else if (adjusting === 'video') {
      adjustStartVal = videoBrightRef.current
    } else {
      const v = art?.video
      const curVol = v ? (art?.muted ? 0 : v.volume) : 0.8
      adjustStartVal = Math.round(Math.min(1, Math.max(0, curVol)) * 100)
    }
    adjustPct = adjustStartVal
    lastAppliedPct = Math.round(adjustStartVal)
    adjustDir = 'none'
    if (adjusting) {
      putAdjust(adjusting, adjustStartVal + ((startY - e.clientY) / adjustSpan) * 100)
    }
  }

  const moveHold = (e: PointerEvent): void => {
    if (activePointer !== null && e.pointerId !== activePointer) return
    if (!pressed && !holding && !adjusting && !rightHolding) return
    lastMoveEvent = e
    if (rightHolding) {
      if (adjusting) return
      putRate(rateBase + (e.clientX - holdFromX) / RATE_DRAG_PX, false, 'right')
      return
    }
    if (adjusting) {
      // 硬件亮度手势要先拿到最新硬件值再定起点，期间只记录指针位置
      if (adjusting === 'hw' && !hwAdjustReady) return
      const delta = ((startY - e.clientY) / adjustSpan) * 100
      putAdjust(adjusting, adjustStartVal + delta)
      return
    }
    if (holding) {
      putRate(rateBase + (e.clientX - holdFromX) / RATE_DRAG_PX, false, holdSource)
      return
    }
    const dx = e.clientX - startX
    const dy = e.clientY - startY
    // 还没到长按时间：明显是上下拖，就按按下位置分三个区域调画面亮度/显示器亮度/音量
    if (Math.abs(dy) >= 8 && Math.abs(dy) > Math.abs(dx) * 1.15) {
      window.clearTimeout(holdTimer)
      const rect = stage.getBoundingClientRect()
      const ratio = (startX - rect.left) / Math.max(1, rect.width)
      if (ratio < 0.25) {
        // 本机没有硬件调光时，最左这条也退回画面亮度，避免拖了没反应
        if (!hwBrightRef.current.supported) {
          adjusting = 'video'
          onZone({ kind: adjusting })
          initAdjust(e)
          return
        }
        adjusting = 'hw'
        hwAdjustReady = false
        onZone({ kind: 'hw' })
        const token = gestureSeq
        void refreshHw().then(() => {
          if (token !== gestureSeq || !pressed || adjusting !== 'hw' || hwAdjustReady) return
          hwAdjustReady = true
          initAdjust(lastMoveEvent ?? e)
        })
        return
      } else if (ratio < 0.5) {
        adjusting = 'video'
      } else {
        adjusting = 'volume'
      }
      onZone({ kind: adjusting })
      initAdjust(e)
    }
  }

  const endHold = (e?: PointerEvent): void => {
    if (e && activePointer !== null && e.pointerId !== activePointer) return
    window.clearTimeout(holdTimer)
    if (lockedPointerPending) {
      lockedPointerPending = false
      swallowClick = true
      window.setTimeout(() => {
        swallowClick = false
      }, 300)
      return
    }
    pressed = false
    activePointer = null
    const wasRight = rightHolding
    const wasHolding = holding
    const wasAdjusting = adjusting
    rightHolding = false
    holding = false
    adjusting = null
    hwAdjustReady = false
    lastMoveEvent = null
    if (wasRight) {
      const v = art?.video
      if (v) v.playbackRate = restoreRate
      onPill(null)
      return
    }
    if (!wasHolding && !wasAdjusting) return
    swallowClick = true
    if (wasHolding) {
      const v = art?.video
      if (v) v.playbackRate = restoreRate
    }
    onPill(null)
    onZone(null)
    // 松手后的 click 一般几十毫秒内就到，留一点余量再放开
    window.setTimeout(() => {
      swallowClick = false
    }, 300)
  }

  /** 捕获阶段拦住手势尾巴的点击：右键调速中左键点击直接锁定倍率，避免冒到 Artplayer 触发暂停 */
  const clickGuard = (e: MouseEvent): void => {
    if (e.button === 0 && rightHolding) {
      e.stopPropagation()
      e.preventDefault()
      lockRate()
      return
    }
    if (!swallowClick) return
    e.stopPropagation()
    e.preventDefault()
  }

  /** 鼠标和弦按键不一定派发第二个 pointerdown，用 mousedown 捕获兜底锁定倍率 */
  const onMouseDownCapture = (e: MouseEvent): void => {
    if (isIgnored(e.target)) return
    const lockingLeft = e.button === 0 && rightHolding
    const lockingRight = e.button === 2 && holding && holdSource === 'left'
    if (lockingLeft || lockingRight) {
      e.preventDefault()
      e.stopPropagation()
      lockRate()
      return
    }
    if (Date.now() < rateLockGuardUntil && (e.button === 0 || e.button === 2)) {
      e.preventDefault()
      e.stopPropagation()
    }
  }

  const onWheel = (e: WheelEvent): void => {
    if (isIgnored(e.target)) return
    if (!e.deltaY || Math.abs(e.deltaY) < 0.01) return
    e.preventDefault()
    const rect = stage.getBoundingClientRect()
    const ratio = (e.clientX - rect.left) / Math.max(1, rect.width)
    const kind: AdjustKind = e.ctrlKey
      ? 'video'
      : e.shiftKey
        ? 'hw'
        : ratio < 0.25
          ? 'hw'
          : ratio < 0.5
            ? 'video'
            : 'volume'
    const delta = e.deltaMode === 1 ? e.deltaY * (100 / 3) : e.deltaMode === 2 ? e.deltaY * 300 : e.deltaY
    if (kind !== wheelKind) {
      wheelKind = kind
      wheelAccum = 0
    }
    if (wheelAccumTimer) window.clearTimeout(wheelAccumTimer)
    wheelAccumTimer = window.setTimeout(() => {
      wheelAccum = 0
      wheelKind = null
      wheelAccumTimer = 0
    }, 280)
    // 向上滚增加、向下滚减少；普通滚轮一格约 100，正好走 1 个百分点
    wheelAccum -= delta
    const steps = Math.trunc(wheelAccum / 100)
    if (!steps) return
    wheelAccum -= steps * 100
    if (kind === 'hw') {
      const now = Date.now()
      if (now > hwWheelActiveUntil) {
        hwWheelActiveUntil = now + 500
        hwWheelRefresh = refreshHw()
      }
      const ready = hwWheelRefresh
      void ready.then(() => wheelAdjust('hw', steps))
    } else {
      wheelAdjust(kind, steps)
    }
  }

  /** 播放画面上右键只用于按住拖拽调速，不弹浏览器菜单；左键长按调速中右键点击直接锁定倍率 */
  const onContextMenu = (e: MouseEvent): void => {
    if (isIgnored(e.target)) return
    e.preventDefault()
    if (holding && holdSource === 'left') {
      e.stopPropagation()
      lockRate()
    }
  }

  const onWindowBlur = (): void => endHold()

  stage.addEventListener('pointerdown', startHold)
  stage.addEventListener('mousedown', onMouseDownCapture, true)
  window.addEventListener('pointermove', moveHold)
  window.addEventListener('pointerup', endHold)
  window.addEventListener('pointercancel', endHold)
  window.addEventListener('blur', onWindowBlur)
  stage.addEventListener('click', clickGuard, true)
  stage.addEventListener('wheel', onWheel, { passive: false })
  stage.addEventListener('contextmenu', onContextMenu)

  return () => {
    window.clearTimeout(holdTimer)
    if (wheelAccumTimer) window.clearTimeout(wheelAccumTimer)
    if (zoneHideTimer) window.clearTimeout(zoneHideTimer)
    clearPillTimer()
    stage.removeEventListener('pointerdown', startHold)
    stage.removeEventListener('mousedown', onMouseDownCapture, true)
    window.removeEventListener('pointermove', moveHold)
    window.removeEventListener('pointerup', endHold)
    window.removeEventListener('pointercancel', endHold)
    window.removeEventListener('blur', onWindowBlur)
    stage.removeEventListener('click', clickGuard, true)
    stage.removeEventListener('wheel', onWheel)
    stage.removeEventListener('contextmenu', onContextMenu)
    onPill(null)
    onZone(null)
  }
}