import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import Artplayer from 'artplayer'
import type { DanmakuResult } from '@shared/types'
import { Icon } from '@/components/Icon'
import { PlayerBar, rememberTitleVolume } from '@/components/PlayerBar'
import { Danmaku } from '@/components/Danmaku'
import { AiUpscaleOverlay } from '@/components/AiUpscaleOverlay'
import { PlayerGestureHud } from '@/components/PlayerGestureHud'
import { attachPlayerGestures, usePlayerBrightness } from '@/lib/playerGestures'
import type { AdjustKind, HoldPillState } from '@/lib/playerGestures'
import { useAnime4kUpscale } from '@/lib/anime4k/useUpscale'
import { normalizeUpscaleTier } from '@/lib/anime4k/options'
import { useAiUpscale } from '@/lib/anime4k/useAiUpscale'
import { updateSettings, useStore } from '@/store'

const VOL_KEY = 'smx.volume'
const posKey = (url: string): string => `smx.panPos.${url}`

function readPos(url: string): { pos: number; dur: number } {
  try {
    const v = JSON.parse(localStorage.getItem(posKey(url)) ?? 'null') as { pos: number; dur: number } | null
    return v && Number.isFinite(v.pos) ? v : { pos: 0, dur: 0 }
  } catch {
    return { pos: 0, dur: 0 }
  }
}

/** 从网盘文件名里拆出片名和集数，用来匹配弹幕；私人视频匹配不到就自然关掉 */
function parsePanName(raw: string): { title: string; epLabel: string; epIndex: number } {
  const base = raw
    .replace(/\.[a-z0-9]{2,5}$/i, '')
    .replace(/[._]+/g, ' ')
    .trim()
  let epIndex = 1
  let epLabel = ''
  const m1 = base.match(/第\s*0*(\d+)\s*[集话話期回]/)
  const m2 = base.match(/[Ss](\d{1,2})\s*[Ee][Pp]?(\d{1,4})/)
  const m3 = base.match(/(?:^|\s)[Ee][Pp]?(\d{1,4})(?=\s|$)/)
  if (m1) {
    epIndex = Number(m1[1])
    epLabel = m1[0]
  } else if (m2) {
    epIndex = Number(m2[2])
    epLabel = `S${m2[1]}E${String(m2[2]).padStart(2, '0')}`
  } else if (m3) {
    epIndex = Number(m3[1])
    epLabel = `第${epIndex}集`
  }
  const title = base
    .replace(/[\[【(（][^\]】)）]{0,60}[\]】)）]/g, ' ')
    .replace(/第\s*0*\d+\s*[集话話期回]/g, ' ')
    .replace(/[Ss]\d{1,2}\s*[Ee][Pp]?\d{1,4}/g, ' ')
    .replace(/\b(?:4k|2160p|1080p|720p|480p|hdr|web-?dl|webrip|bluray|bdrip|remux|x264|x265|h\.?264|h\.?265|hevc|aac|dts|10bit|8bit|国语|粤语|中字|双语|无水印)\b/gi, ' ')
    .replace(/[._\-·]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return { title: title || base.trim(), epLabel, epIndex }
}

export function PanPlayer({
  url,
  name,
  onClose,
  backLabel = '返回网盘',
  errorHint = '这个视频播放失败：可能是网盘直链过期或编码不支持，返回重试即可刷新直链'
}: {
  url: string
  name: string
  onClose: () => void
  backLabel?: string
  errorHint?: string
}): JSX.Element {
  const settings = useStore((s) => s.settings)
  const upscaleTier = normalizeUpscaleTier(settings.upscale)
  const stageRef = useRef<HTMLDivElement>(null)
  const artRef = useRef<Artplayer | null>(null)
  const [art, setArt] = useState<Artplayer | null>(null)
  const [err, setErr] = useState('')
  const [started, setStarted] = useState(false)
  const [tip, setTip] = useState('')
  const tipTimer = useRef(0)
  const lastSave = useRef(0)
  const [holdPill, setHoldPill] = useState<HoldPillState | null>(null)
  const [zoneHint, setZoneHint] = useState<{ kind: AdjustKind } | null>(null)
  const { videoBrightRef, hwBrightRef, refreshHwBright } = usePlayerBrightness(art)
  const nameRef = useRef(name)
  nameRef.current = name
  const holdRateRef = useRef(settings.holdRate ?? 2)
  holdRateRef.current = settings.holdRate ?? 2

  const parsed = useMemo(() => parsePanName(name), [name])
  const dmOn = settings.danmaku
  const [dm, setDm] = useState<DanmakuResult | null>(null)

  const flash = useCallback((msg: string): void => {
    setTip(msg)
    window.clearTimeout(tipTimer.current)
    tipTimer.current = window.setTimeout(() => setTip(''), 3200)
  }, [])

  useEffect(() => {
    const el = stageRef.current
    if (!el) return
    setErr('')
    setStarted(false)
    setTip('')
    Artplayer.CONTEXTMENU = false
    const player = new Artplayer({
      container: el,
      url,
      autoplay: true,
      volume: Number(localStorage.getItem(VOL_KEY) ?? 0.8) || 0.8,
      pip: false,
      fullscreen: true,
      fullscreenWeb: false,
      moreVideoAttr: { crossOrigin: 'anonymous' },
      setting: false,
      hotkey: true,
      playbackRate: true,
      miniProgressBar: true,
      theme: '#3b82f6',
      lang: 'zh-CN',
      type: 'auto'
    })
    artRef.current = player
    setArt(player)

    /* 网盘播放器也接同一套画面快捷操作：滚轮音量/亮度、右键拖动调速、长按加速、上下拖亮度/音量 */
    const detachGestures = attachPlayerGestures({
      art: player,
      stage: el,
      videoBrightRef,
      hwBrightRef,
      refreshHwBright,
      getHoldRate: () => holdRateRef.current,
      onPill: setHoldPill,
      onZone: setZoneHint,
      onRememberVolume: (nv) => rememberTitleVolume(nameRef.current, nv)
    })

    /* 网盘视频也按链接记住看到哪，退出再进接着看 */
    const saved = readPos(url)
    let probeTimer = 0
    player.on('video:loadedmetadata', () => {
      const dur = Number(player.video.duration) || 0
      if (saved.pos > 5 && (!dur || saved.pos < dur - 10)) player.currentTime = saved.pos
      window.clearTimeout(probeTimer)
      probeTimer = window.setTimeout(() => {
        if (artRef.current !== player) return
        if (player.video.videoWidth === 0 && !player.video.error) {
          setErr('这个视频只出来声音、画面解不开：可能是网盘里的编码浏览器不支持，换一个视频试试。')
        }
      }, 2500)
    })
    player.on('video:playing', () => {
      setStarted(true)
      setErr('')
    })
    player.on('video:canplay', () => setStarted(true))
    player.on('video:error', () => setErr(errorHint))
    player.on('error', () => setErr(errorHint))
    player.on('volumeChange', () => {
      try {
        localStorage.setItem(VOL_KEY, String(player.volume ?? 0.8))
      } catch {
        /* ignore */
      }
    })
    const remember = (force = false): void => {
      const { currentTime, duration } = player.video
      if (!Number.isFinite(currentTime) || currentTime < 1) return
      const now = Date.now()
      if (!force && now - lastSave.current < 5000) return
      lastSave.current = now
      try {
        localStorage.setItem(
          posKey(url),
          JSON.stringify({
            pos: Math.floor(currentTime),
            dur: Number.isFinite(duration) ? Math.floor(duration) : 0
          })
        )
      } catch {
        /* ignore */
      }
    }
    player.on('video:timeupdate', () => remember())
    player.on('video:pause', () => remember(true))
    player.on('video:ended', () => remember(true))

    return () => {
      remember(true)
      window.clearTimeout(probeTimer)
      detachGestures()
      try {
        player.destroy(false)
      } catch {
        /* ignore */
      }
      artRef.current = null
      setArt(null)
    }
  }, [url, errorHint])

  /* 静置收起顶栏和底栏，动一下鼠标回来 */
  useEffect(() => {
    let timer = 0
    let lastX = -1
    let lastY = -1
    const IDLE = 2800
    const overUi = (): boolean => {
      if (lastX < 0) return false
      const el = document.elementFromPoint(lastX, lastY)
      return Boolean(
        el?.closest('.pb-btn, .pb-prog, .player-bar, .pan-player-top, .win-bar, .rate-menu, .upscale-menu, .ai-up-overlay')
      )
    }
    const hide = (): void => {
      if (document.querySelector('.player-bar.is-menu-open')) {
        timer = window.setTimeout(hide, 800)
        return
      }
      if (overUi()) {
        timer = window.setTimeout(hide, 800)
        return
      }
      document.body.classList.add('mx-idle')
    }
    const wake = (e?: MouseEvent): void => {
      if (e && e.clientX >= 0) {
        lastX = e.clientX
        lastY = e.clientY
      }
      document.body.classList.remove('mx-idle')
      window.clearTimeout(timer)
      timer = window.setTimeout(hide, IDLE)
    }
    const leave = (): void => {
      lastX = -1
      lastY = -1
      wake()
    }
    wake()
    const onMove = (e: Event): void => wake(e as MouseEvent)
    const onAny = (): void => wake()
    window.addEventListener('mousemove', onMove)
    window.addEventListener('pointerdown', onAny)
    window.addEventListener('wheel', onAny, { passive: true })
    window.addEventListener('keydown', onAny)
    document.addEventListener('mouseleave', leave)
    document.addEventListener('play', onAny, true)
    document.addEventListener('pause', onAny, true)
    return () => {
      window.clearTimeout(timer)
      document.body.classList.remove('mx-idle')
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('pointerdown', onAny)
      window.removeEventListener('wheel', onAny)
      window.removeEventListener('keydown', onAny)
      document.removeEventListener('mouseleave', leave)
      document.removeEventListener('play', onAny, true)
      document.removeEventListener('pause', onAny, true)
    }
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  /* 4K 超分 / 当前帧 AI 超分，和在线、本地播放共用同一套引擎 */
  const { busy: upscaleBusy } = useAnime4kUpscale(art, upscaleTier, flash)
  const aiUpscale = useAiUpscale(art, flash)

  /* 画面缩放/比例，和在线播放页保持同一套几何变量 */
  useEffect(() => {
    const a = art
    if (!a) return
    const box = (a as unknown as { template?: { $player?: HTMLElement | null } }).template?.$player ?? null
    const v = a.video as HTMLVideoElement | undefined
    if (!box || !v) return
    const apply = (): void => {
      const zoom = settings.videoZoom ?? 'default'
      const areaW = box.clientWidth
      const areaH = box.clientHeight
      const vw = v.videoWidth
      const vh = v.videoHeight
      let left = 0
      let top = 0
      let w = areaW
      let h = areaH
      let fit: 'contain' | 'fill' | 'cover' = 'contain'
      if (zoom === 'fill') fit = 'fill'
      else if (zoom === 'crop') fit = 'cover'
      else if (zoom === 'original' && vw > 0 && vh > 0) {
        w = vw
        h = vh
        left = (areaW - w) / 2
        top = (areaH - h) / 2
        fit = 'fill'
      }
      box.classList.add('mx-geom')
      box.style.setProperty('--mx-video-top', `${top}px`)
      box.style.setProperty('--mx-video-left', `${left}px`)
      box.style.setProperty('--mx-video-w', `${w}px`)
      box.style.setProperty('--mx-video-h', `${h}px`)
      box.style.setProperty('--mx-video-fit', fit)
    }
    apply()
    a.on('resize', apply)
    a.on('fullscreen', apply)
    a.on('webFullscreen', apply)
    v.addEventListener('loadedmetadata', apply)
    return () => {
      a.off('resize', apply)
      a.off('fullscreen', apply)
      a.off('webFullscreen', apply)
      v.removeEventListener('loadedmetadata', apply)
    }
  }, [art, settings.videoZoom])

  /* 网盘视频弹幕：按文件名里的片名和集数自动匹配，匹配不到就正常提示无弹幕源 */
  useEffect(() => {
    let alive = true
    if (!dmOn || !parsed.title) {
      setDm(null)
      return
    }
    setDm(null)
    window.api
      .danmaku(parsed.title, parsed.epLabel, parsed.epIndex, settings.danmakuMerge !== false, settings.danmakuOnlyDandan === true)
      .then((r) => {
        if (alive) setDm(r)
      })
      .catch(() => {
        if (alive) setDm({ ok: false, count: 0, comments: [] })
      })
    return () => {
      alive = false
    }
  }, [dmOn, parsed.title, parsed.epLabel, parsed.epIndex, settings.danmakuMerge, settings.danmakuOnlyDandan])

  const dmText = !dmOn
    ? ''
    : !dm
      ? '弹幕加载中…'
      : dm.ok && dm.count > 0
        ? `本片共 ${dm.count} 条弹幕`
        : '本片无弹幕源'

  const playerRoot = art
    ? ((art as unknown as { template?: { $player?: HTMLElement | null } }).template?.$player ?? null)
    : null

  return createPortal(
    <div className="pan-player-overlay">
      <div className="pan-player-stage" ref={stageRef} />
      <PlayerGestureHud root={playerRoot} zone={zoneHint} pill={holdPill} />
      <div className="pan-player-top">
        <button type="button" className="lb-btn" title={backLabel} onClick={onClose}>
          <Icon name="left" size={18} />
        </button>
        <div className="pan-player-title" title={name}>
          {name}
        </div>
      </div>

      {!started && !err ? <div className="pan-player-tip">正在加载网盘视频…</div> : null}
      {err ? (
        <div className="pan-player-tip err">
          <div>{err}</div>
          <button type="button" className="btn btn-sm" onClick={onClose}>
            返回网盘
          </button>
        </div>
      ) : null}

      <Danmaku
        art={art}
        items={dm?.comments ?? []}
        enabled={dmOn && Boolean(dm?.ok)}
        opacity={settings.danmakuOpacity ?? 0.85}
        area={settings.danmakuArea ?? 0.25}
        fontSize={settings.danmakuFontSize ?? 20}
        lineGap={settings.danmakuLineGap ?? 1.6}
        speed={settings.danmakuSpeed ?? 150}
        noOverlap={settings.danmakuNoOverlap ?? true}
        band={null}
      />

      <PlayerBar
        art={art}
        dock={false}
        shift={false}
        dmOn={dmOn}
        dmText={dmText}
        prev={-1}
        next={-1}
        epOpen={false}
        onPrev={() => undefined}
        onNext={() => undefined}
        hideNav
        onToggleDm={() => updateSettings({ danmaku: !dmOn })}
        upscale={upscaleTier}
        upscaleBusy={upscaleBusy}
        onUpscale={(tier) => updateSettings({ upscale: tier })}
        onAiUpscale={(model) => void aiUpscale.run(model)}
        aiUpscaleBusy={aiUpscale.busy}
        zoom={settings.videoZoom ?? 'default'}
        onZoom={(mode) => updateSettings({ videoZoom: mode })}
        decodeMode={settings.decodeMode ?? 'hard'}
        onDecodeMode={(mode) => updateSettings({ decodeMode: mode })}
        titleKey={name}
      />

      {tip ? <div className="pan-player-toast">{tip}</div> : null}
      <AiUpscaleOverlay state={aiUpscale.state} onClose={aiUpscale.close} />
    </div>,
    document.body
  )
}