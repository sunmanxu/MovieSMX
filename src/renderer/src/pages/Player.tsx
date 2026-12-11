import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import Artplayer from 'artplayer'
import Hls from 'hls.js'
import type { DanmakuResult, PlayPayload, Vod } from '@shared/types'
import { Icon } from '@/components/Icon'
import { Danmaku } from '@/components/Danmaku'
import { fmtTime, lineLabel } from '@/lib/format'
import { recordHistory, updateSettings, useStore } from '@/store'

/** m3u8 走 hls.js，并带上 Referer（不少 CDN 会校验来源） */
function hlsLoader(referer?: string) {
  return function play(video: HTMLVideoElement, url: string, art: Artplayer): void {
    const host = art as Artplayer & { __hls?: Hls }
    if (host.__hls) {
      host.__hls.destroy()
      host.__hls = undefined
    }
    if (!Hls.isSupported()) {
      if (video.canPlayType('application/vnd.apple.mpegurl')) video.src = url
      else art.notice.show = '这个环境不支持 HLS'
      return
    }
    const hls = new Hls({
      maxBufferLength: 30,
      manifestLoadingTimeOut: 15000,
      manifestLoadingMaxRetry: 3,
      levelLoadingMaxRetry: 4,
      fragLoadingMaxRetry: 4,
      abrEwmaDefaultEstimate: 4_000_000,
      xhrSetup: referer
        ? (xhr): void => {
            try {
              xhr.setRequestHeader('Referer', referer)
            } catch {
              /* 某些环境禁止设置，忽略 */
            }
          }
        : undefined
    })
    hls.loadSource(url)
    hls.attachMedia(video)
    host.__hls = hls

    // 多档清晰度直接挑最高的那档起播
    hls.on(Hls.Events.MANIFEST_PARSED, (_e, data) => {
      if (data.levels.length < 2) return
      let best = 0
      let score = -1
      data.levels.forEach((lv, i) => {
        const s = (lv.height ?? 0) * 1e6 + (lv.bitrate ?? 0)
        if (s > score) {
          score = s
          best = i
        }
      })
      hls.nextLevel = best
    })

    let recovered = 0
    hls.on(Hls.Events.ERROR, (_e, data) => {
      if (!data.fatal) return
      if (recovered < 2) {
        if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
          recovered++
          hls.startLoad()
          return
        }
        if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
          recovered++
          hls.recoverMediaError()
          return
        }
      }
      art.notice.show = `播放出错：${data.details}`
    })

    art.on('destroy', () => hls.destroy())
  }
}

/** 控制条图标：和 Icon 组件同一套 24 网格线性风格，直接内联成字符串给 Artplayer */
const ICON_PATH = {
  left: '<path d="m14 5-7 7 7 7"/>',
  right: '<path d="m10 5 7 7-7 7"/>',
  chat: '<path d="M20 12a7.5 7.5 0 0 1-7.5 7.5H8L4 22v-4.4A7.5 7.5 0 0 1 12.5 4.5 7.5 7.5 0 0 1 20 12z"/><path d="M9 11h6M9 14.5h4"/>',
  layers: '<path d="m12 3 8 4.5-8 4.5-8-4.5z"/><path d="m4 12 8 4.5 8-4.5M4 16.5 12 21l8-4.5"/>'
} as const

function ctlHtml(icon: keyof typeof ICON_PATH, label: string): string {
  const svg = `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${ICON_PATH[icon]}</svg>`
  return `<span class="mx-ctl">${svg}<span class="mx-ctl-txt">${label}</span></span>`
}

export function Player(): JSX.Element {
  const { siteId = '', vodId = '', line = '0', ep = '0' } = useParams()
  const lineIndex = Number(line) || 0
  const epIndex = Number(ep) || 0
  const navigate = useNavigate()

  const history = useStore((s) => s.history)
  const settings = useStore((s) => s.settings)
  const autoNext = settings.autoNext
  const dmOn = settings.danmaku

  const [payload, setPayload] = useState<PlayPayload | null>(null)
  const [others, setOthers] = useState<Vod[]>([])
  const [art, setArt] = useState<Artplayer | null>(null)
  const [dm, setDm] = useState<DanmakuResult | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [hint, setHint] = useState('')
  const [drawer, setDrawer] = useState(false)
  const [tab, setTab] = useState<'ep' | 'src'>('ep')
  const [dmPanel, setDmPanel] = useState(false)

  const stageRef = useRef<HTMLDivElement>(null)
  const artRef = useRef<Artplayer | null>(null)
  const lastSaveRef = useRef(0)
  /** 注入到 Artplayer 控制条里的四个按钮 */
  const ctlRef = useRef<Record<string, HTMLElement | undefined>>({})

  const detail = payload?.detail ?? null
  const lines = detail?.lines ?? []
  const currentLine = lines[lineIndex]
  const episode = currentLine?.episodes[epIndex]
  const prev = epIndex > 0 ? epIndex - 1 : -1
  const next = currentLine && epIndex < currentLine.episodes.length - 1 ? epIndex + 1 : -1

  /** 按钮的回调要读最新状态，闭包存不住 */
  const live = useRef({ prev: -1, next: -1, dmOn, dm, drawer })
  live.current = { prev, next, dmOn, dm, drawer }

  // 这次的进度记录（同一站点/影片/线路/集）
  const saved = useMemo(() => {
    for (const g of history) {
      const hit = g.items.find(
        (i) => i.siteId === siteId && i.vodId === vodId && i.lineIndex === lineIndex && i.epIndex === epIndex
      )
      if (hit) return hit
    }
    return null
  }, [history, siteId, vodId, lineIndex, epIndex])

  /* 取详情 + 同名片源 */
  useEffect(() => {
    let alive = true
    setLoading(true)
    setPayload(null)
    setOthers([])
    setDm(null)
    window.api
      .play(siteId, vodId)
      .then((p) => {
        if (!alive) return
        setPayload(p)
        if (p.error) setError(p.error)
        if (p.detail?.name) {
          void window.api.others(siteId, vodId, p.detail.name).then((list) => {
            if (alive) setOthers(list)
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

  /* 换片源过来时集数可能对不上（对面只有 12 集），越界就落到最后一集 */
  useEffect(() => {
    if (!detail) return
    if (lineIndex >= lines.length) {
      navigate(`/play/${encodeURIComponent(siteId)}/${encodeURIComponent(vodId)}/0/0`, { replace: true })
      return
    }
    const n = currentLine?.episodes.length ?? 0
    if (n && epIndex >= n) {
      navigate(`/play/${encodeURIComponent(siteId)}/${encodeURIComponent(vodId)}/${lineIndex}/${n - 1}`, {
        replace: true
      })
    }
  }, [detail, lines.length, lineIndex, currentLine, epIndex, navigate, siteId, vodId])

  /* 弹幕：跟着片名 + 集数去本机弹幕库找 */
  useEffect(() => {
    const name = detail?.name
    const epLabel = episode?.name
    if (!name || !epLabel) return
    let alive = true
    setDm(null)
    window.api
      .danmaku(name, epLabel, epIndex)
      .then((r) => {
        if (alive) setDm(r)
      })
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [detail?.name, episode?.name, epIndex])

  /* 切集之后把滚动位置拉回顶部并收起抽屉 */
  useEffect(() => {
    setDrawer(false)
    document.body.classList.add('cinema')
    return () => document.body.classList.remove('cinema')
  }, [lineIndex, epIndex])

  /* Esc：先收弹幕设置，再收抽屉，最后退回上一页 */
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      if (document.fullscreenElement) return
      if (dmPanel) {
        setDmPanel(false)
        return
      }
      if (drawer) {
        setDrawer(false)
        return
      }
      navigate(-1)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [dmPanel, drawer, navigate])

  /* 点空白处收掉弹幕设置 */
  useEffect(() => {
    if (!dmPanel) return
    const onDown = (e: MouseEvent): void => {
      const el = e.target as HTMLElement
      if (el.closest('.dm-panel') || el.closest('.dm-btn')) return
      setDmPanel(false)
    }
    window.addEventListener('mousedown', onDown)
    return () => window.removeEventListener('mousedown', onDown)
  }, [dmPanel])

  const goTo = useCallback(
    (li: number, ei: number): void => {
      navigate(
        `/play/${encodeURIComponent(siteId)}/${encodeURIComponent(vodId)}/${li}/${ei}`
      )
    },
    [navigate, siteId, vodId]
  )

  /* 控制条按钮的开关态：首/末集变暗，弹幕、选集开着时高亮 */
  useEffect(() => {
    const mark = (el: HTMLElement | undefined, on: boolean, off: boolean): void => {
      if (!el) return
      el.classList.toggle('mx-on', on)
      el.classList.toggle('mx-off', off)
    }
    mark(ctlRef.current.mxPrev, false, prev < 0)
    mark(ctlRef.current.mxNext, false, next < 0)
    mark(ctlRef.current.mxDm, dmOn, false)
    mark(ctlRef.current.mxEp, drawer, false)
    const txt = ctlRef.current.mxDm?.querySelector('.mx-ctl-txt')
    if (txt) txt.textContent = dm ? (dm.ok ? `弹幕 ${dm.count}` : '无弹幕') : '弹幕'
  }, [art, prev, next, dmOn, drawer, dm])

  /* 接着上次的进度播：历史是异步来的，等它到了再 seek */
  const seekedRef = useRef(false)
  useEffect(() => {
    seekedRef.current = false
  }, [siteId, vodId, lineIndex, epIndex])

  useEffect(() => {
    if (!art || !saved || seekedRef.current) return
    const pos = saved.position
    if (!pos || pos <= 5) return
    const trySeek = (): boolean => {
      const d = art.video.duration
      if (!Number.isFinite(d) || d <= 0) return false
      if (pos >= d - 15) return true // 已经看到尾巴了，从头放
      art.currentTime = pos
      seekedRef.current = true
      setHint(`已从 ${fmtTime(pos)} 继续播放`)
      window.setTimeout(() => setHint(''), 4000)
      return true
    }
    if (trySeek()) return
    const onMeta = (): void => {
      if (trySeek()) art.off('video:loadedmetadata', onMeta)
    }
    art.on('video:loadedmetadata', onMeta)
    const timer = window.setTimeout(onMeta, 3000)
    return () => {
      art.off('video:loadedmetadata', onMeta)
      window.clearTimeout(timer)
    }
  }, [art, saved])

  /* 起播放器 */
  useEffect(() => {
    if (!episode || !stageRef.current) return
    const stage = stageRef.current
    let alive = true
    let art: Artplayer | null = null
    setError('')
    setHint('')

    const referer = (() => {
      const api = payload?.siteApi ?? ''
      try {
        return api ? `${new URL(api).origin}/` : undefined
      } catch {
        return undefined
      }
    })()

    const save = (force = false): void => {
      if (!art) return
      const { currentTime, duration } = art.video
      // 元数据还没来、或者还停在第 0 秒，别把之前的进度覆盖成 0
      if (!Number.isFinite(currentTime) || !Number.isFinite(duration) || duration <= 0) return
      if (currentTime < 1) return
      const now = Date.now()
      if (!force && now - lastSaveRef.current < 5000) return
      lastSaveRef.current = now
      void recordHistory({
        siteId,
        siteName: detail?.siteName ?? '',
        vodId,
        name: detail?.name ?? '',
        pic: detail?.pic ?? '',
        lineIndex,
        epIndex,
        epName: episode.name,
        position: Math.floor(currentTime),
        duration: Number.isFinite(duration) ? Math.floor(duration) : 0,
        updatedAt: now
      })
    }

    const mount = (url: string): void => {
      const isHls = /\.m3u8(\?|$)/i.test(url)
      art = new Artplayer({
        container: stage,
        url,
        ...(isHls ? { type: 'm3u8' as const, customType: { m3u8: hlsLoader(referer) } } : {}),
        autoplay: true,
        volume: Number(localStorage.getItem('smx.volume') ?? 0.8) || 0.8,
        pip: true,
        fullscreen: true,
        fullscreenWeb: true,
        setting: true,
        hotkey: true,
        playbackRate: true,
        aspectRatio: true,
        miniProgressBar: true,
        theme: '#3b82f6',
        lang: 'zh-CN',
        moreVideoAttr: referer ? { crossOrigin: 'anonymous' } : {}
      })
      artRef.current = art
      setArt(art)

      /*
       * 上一集 / 下一集 / 弹幕 / 选集直接挂进 Artplayer 自己的控制条（left 区，
       * 排在播放键、音量、时间之后），高度自动跟播放键/设置键一致，也会跟着
       * 控制条一起淡出。样式见 .mx-ctl：透明底，只有图标和文字。
       */
      const ctl = art.controls
      ctlRef.current = {}
      const mountCtl = (
        name: string,
        index: number,
        icon: keyof typeof ICON_PATH,
        label: string,
        tooltip: string,
        onClick: () => void
      ): void => {
        const el = ctl.add({
          name,
          position: 'left',
          index,
          html: ctlHtml(icon, label),
          tooltip,
          click: () => onClick()
        })
        if (el) ctlRef.current[name] = el
      }
      mountCtl('mxPrev', 40, 'left', '上一集', '上一集', () => {
        if (live.current.prev >= 0) goTo(lineIndex, live.current.prev)
      })
      mountCtl('mxNext', 41, 'right', '下一集', '下一集', () => {
        if (live.current.next >= 0) goTo(lineIndex, live.current.next)
      })
      mountCtl('mxDm', 42, 'chat', '弹幕', '弹幕：左键开关，右键设置', () => {
        updateSettings({ danmaku: !live.current.dmOn })
      })
      mountCtl('mxEp', 43, 'layers', '选集', '选集', () => setDrawer((v) => !v))

      // 弹幕按钮要能被右键点出设置面板（Artplayer 自己不吃这个事件）
      const dmEl = ctlRef.current.mxDm
      if (dmEl) {
        dmEl.addEventListener('contextmenu', (e) => {
          e.preventDefault()
          e.stopPropagation()
          setDmPanel((v) => !v)
        })
      }

      art.on('video:timeupdate', () => save())
      art.on('video:pause', () => save(true))
      art.on('video:error', () => setError('视频加载失败：地址可能失效、需要 Referer，或者需要解析接口'))
      art.on('volumeChange', () => {
        try {
          localStorage.setItem('smx.volume', String(art?.volume ?? 0.8))
        } catch {
          /* ignore */
        }
      })
      art.on('video:ended', () => {
        save(true)
        if (autoNext && next >= 0) {
          setHint('本集播完，2 秒后自动下一集')
          window.setTimeout(() => {
            if (alive) goTo(lineIndex, next)
          }, 2000)
        }
      })
    }

    window.api
      .resolve(episode.url, referer)
      .then((r) => {
        if (!alive) return
        if (r.ok && r.url) mount(r.url)
        else setError(r.error ?? '这个地址没能解析出可播地址')
      })
      .catch((err: Error) => {
        if (alive) setError(err.message)
      })

    return () => {
      alive = false
      save(true)
      artRef.current = null
      setArt(null)
      if (art) {
        try {
          art.destroy()
        } catch {
          /* 已经销毁过 */
        }
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [episode?.url])

  if (loading && !payload) {
    return (
      <div className="player-page">
        <div className="notice">正在准备播放…</div>
      </div>
    )
  }

  return (
    <div className="player-page">
      <div className="player-stage" ref={stageRef} />
      <Danmaku
        art={art}
        items={dm?.comments ?? []}
        enabled={dmOn && Boolean(dm?.ok)}
        opacity={settings.danmakuOpacity ?? 0.85}
        area={settings.danmakuArea ?? 'half'}
      />

      <div className="player-top">
        <button type="button" className="player-back" title="返回（Esc）" onClick={() => navigate(-1)}>
          <Icon name="left" size={20} />
        </button>
        <div className="player-title">
          <span className="pt-name">{detail?.name ?? '加载中'}</span>
          <span className="pt-sub">{episode?.name ?? ''}</span>
        </div>
      </div>

      {dmPanel ? (
        <div className="dm-panel" role="dialog" aria-label="弹幕设置">
          <div className="dm-head">
            <span>弹幕设置</span>
            <button type="button" className="dm-close" onClick={() => setDmPanel(false)} title="关闭">
              <Icon name="close" size={13} />
            </button>
          </div>

          <label className="dm-row dm-toggle">
            <span>显示弹幕</span>
            <button
              type="button"
              className={`toggle${dmOn ? ' on' : ''}`}
              onClick={() => updateSettings({ danmaku: !dmOn })}
              aria-pressed={dmOn}
            >
              <span />
            </button>
          </label>

          <div className="dm-row">
            <span>不透明度</span>
            <input
              type="range"
              min={20}
              max={100}
              step={5}
              value={Math.round((settings.danmakuOpacity ?? 0.85) * 100)}
              onChange={(e) => updateSettings({ danmakuOpacity: Number(e.target.value) / 100 })}
            />
            <b>{Math.round((settings.danmakuOpacity ?? 0.85) * 100)}%</b>
          </div>

          <div className="dm-row">
            <span>显示区域</span>
            <div className="seg">
              {(
                [
                  { k: 'full' as const, label: '全屏' },
                  { k: 'half' as const, label: '半屏' },
                  { k: 'quarter' as const, label: '1/4' }
                ]
              ).map((a) => (
                <button
                  type="button"
                  key={a.k}
                  className={`seg-item${(settings.danmakuArea ?? 'half') === a.k ? ' on' : ''}`}
                  onClick={() => updateSettings({ danmakuArea: a.k })}
                >
                  {a.label}
                </button>
              ))}
            </div>
          </div>

          <div className="dm-foot muted">
            {dm?.ok ? `本集共 ${dm.count} 条弹幕` : dm?.error || '这一集没找到弹幕'}
          </div>
        </div>
      ) : null}

      {hint ? <div className="player-hint">{hint}</div> : null}
      {error ? <div className="player-error">{error}</div> : null}

      <aside className={`drawer${drawer ? ' open' : ''}`}>
        <div className="drawer-tabs">
          <button
            type="button"
            className={tab === 'ep' ? 'on' : ''}
            onClick={() => setTab('ep')}
          >
            选集
          </button>
          <button
            type="button"
            className={tab === 'src' ? 'on' : ''}
            onClick={() => setTab('src')}
          >
            换片源
          </button>
        </div>

        {tab === 'ep' ? (
          <div className="drawer-body">
            <div className="drawer-label">线路</div>
            <div className="chip-row">
              {lines.map((l, i) => (
                <button
                  type="button"
                  key={`${l.name}-${i}`}
                  className={`chip${i === lineIndex ? ' active' : ''}`}
                  onClick={() => goTo(i, 0)}
                >
                  {lineLabel(l.name, i)}
                </button>
              ))}
            </div>
            <div className="drawer-label">共 {currentLine?.episodes.length ?? 0} 集</div>
            <div className="episode-grid">
              {currentLine?.episodes.map((e, i) => (
                <button
                  type="button"
                  key={`${e.url}-${i}`}
                  className={`episode${i === epIndex ? ' active' : ''}`}
                  onClick={() => goTo(lineIndex, i)}
                >
                  {e.name}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div className="drawer-body">
            <div className="drawer-label">同一部片 · {1 + others.length} 个站点</div>
            <div className="source-list">
              <div className="source-item active">
                <div>
                  <div className="source-name">{detail?.siteName}</div>
                  <div className="source-sub">当前正在播</div>
                </div>
                <Icon name="check" size={15} />
              </div>
              {others.map((o) => (
                <button
                  type="button"
                  className="source-item"
                  key={`${o.siteId}-${o.vodId}`}
                  onClick={() =>
                    navigate(
                      `/play/${encodeURIComponent(o.siteId)}/${encodeURIComponent(o.vodId)}/0/${epIndex}`
                    )
                  }
                >
                  <div>
                    <div className="source-name">{o.siteName}</div>
                    <div className="source-sub">{o.remarks || '换这个站点播'}</div>
                  </div>
                  <Icon name="right" size={15} />
                </button>
              ))}
            </div>
            <p className="muted fs-12" style={{ marginTop: 14 }}>
              换源会尽量停在同一集；每个站点的进度分开记，换过去播过的集数接着播。
            </p>
          </div>
        )}
      </aside>

      {drawer ? <div className="drawer-mask" onClick={() => setDrawer(false)} /> : null}
    </div>
  )
}
