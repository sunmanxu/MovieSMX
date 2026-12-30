import { useCallback, useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import type { PanEntry, PanAccount, PanProvider } from '@shared/types'
import { Icon } from '@/components/Icon'
import { CatBarPortal } from '@/components/CatBarPortal'
import { PanPlayer } from '@/components/PanPlayer'
import panBaiduLogo from '@/assets/pan-baidu.png'
import panQuarkLogo from '@/assets/pan-quark.png'
import pan115Logo from '@/assets/pan-115.png'
import panAliyunLogo from '@/assets/pan-aliyun.png'

const PAN_PROVIDERS: PanProvider[] = ['baidu', 'quark', '115', 'aliyun']

const PAN_META: Record<
  PanProvider,
  { name: string; en: string; desc: string; feats: string[]; lead: string; appName: string }
> = {
  baidu: {
    name: '百度网盘',
    en: 'BAIDU NETDISK',
    appName: '百度网盘 App',
    desc: '扫码登录后浏览网盘里的视频，在线播放支持超分、倍速和弹幕。',
    feats: ['在线播放', '超分', '弹幕'],
    lead: '打开手机上的百度网盘 App，扫一扫右侧二维码并确认登录。'
  },
  quark: {
    name: '夸克网盘',
    en: 'QUARK CLOUD DRIVE',
    appName: '夸克 App',
    desc: '扫码登录后浏览夸克网盘目录，视频直接走本机播放器播放。',
    feats: ['在线播放', '超分', '弹幕'],
    lead: '打开手机上的夸克 App，扫一扫右侧二维码并确认登录。'
  },
  '115': {
    name: '115 网盘',
    en: '115 CLOUD',
    appName: '115 网盘 App',
    desc: '扫码登录 115 网盘，目录和播放体验与百度网盘保持一致。',
    feats: ['在线播放', '超分', '弹幕'],
    lead: '打开手机上的 115 网盘 App，扫一扫右侧二维码并确认登录。'
  },
  aliyun: {
    name: '阿里云盘',
    en: 'ALIYUN DRIVE',
    appName: '阿里云盘 App',
    desc: '扫码登录阿里云盘，浏览网盘目录里的视频并直接在线播放。',
    feats: ['在线播放', '超分', '弹幕'],
    lead: '打开手机上的阿里云盘 App，扫一扫右侧二维码并确认登录。'
  }
}

function providerFromSearch(search: string): PanProvider | null {
  const params = new URLSearchParams(search)
  const p = params.get('p')
  if (p === 'baidu' || p === 'quark' || p === '115' || p === 'aliyun') return p
  return params.get('dir') !== null ? 'baidu' : null
}

function friendlyError(e: unknown, fallback: string): string {
  const raw = (e as Error)?.message || ''
  return raw.replace(/^Error invoking remote method '[^']+':\s*(Error:\s*)?/i, '') || fallback
}

function fmtBytes(n?: number): string {
  if (!n || !Number.isFinite(n)) return '0 B'
  if (n >= 1024 ** 4) return `${(n / 1024 ** 4).toFixed(2)} TB`
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(2)} GB`
  if (n >= 1024 ** 2) return `${Math.round(n / 1024 ** 2)} MB`
  if (n >= 1024) return `${Math.round(n / 1024)} KB`
  return `${Math.round(n)} B`
}

function fmtDate(ts?: number): string {
  if (!ts || !Number.isFinite(ts)) return '—'
  const d = new Date(ts)
  if (Number.isNaN(d.getTime())) return '—'
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}/${p(d.getMonth() + 1)}/${p(d.getDate())}`
}

type QrStatus = 'idle' | 'loading' | 'waiting' | 'scanned' | 'expired' | 'error'
type PanView = PanProvider | null

function stackFromPath(path: string): { path: string; name: string }[] {
  if (!path || path === '/') return []
  const out: { path: string; name: string }[] = []
  let cur = ''
  for (const seg of path.split('/').filter(Boolean)) {
    cur += `/${seg}`
    out.push({ path: cur, name: seg })
  }
  return out
}

function panHref(provider: PanProvider, dir: string): string {
  return `/pan?p=${provider}&dir=${encodeURIComponent(dir)}`
}

const PAN_LOGOS: Record<PanProvider, string> = {
  baidu: panBaiduLogo,
  quark: panQuarkLogo,
  '115': pan115Logo,
  aliyun: panAliyunLogo
}

function BrandMark({ kind, size = 44 }: { kind: PanProvider; size?: number }): JSX.Element {
  return (
    <span className={`pan-brand-mark is-${kind}`} style={{ width: size, height: size }}>
      <img src={PAN_LOGOS[kind]} alt="" draggable={false} />
    </span>
  )
}

export function Pan(): JSX.Element {
  const location = useLocation()
  const navigate = useNavigate()
  const urlDir = new URLSearchParams(location.search).get('dir')
  const urlProvider = providerFromSearch(location.search)
  const [view, setView] = useState<PanView>(urlProvider)
  const [accounts, setAccounts] = useState<Partial<Record<PanProvider, PanAccount>>>({})
  const account = view ? accounts[view] : undefined
  const [initBusy, setInitBusy] = useState(true)
  const [logoutBusy, setLogoutBusy] = useState(false)

  const setAccountFor = useCallback((provider: PanProvider, acct: PanAccount): void => {
    setAccounts((prev) => ({ ...prev, [provider]: acct }))
  }, [])

  const [qrStatus, setQrStatus] = useState<QrStatus>('idle')
  const [qrToken, setQrToken] = useState<string | null>(null)
  const [qrImage, setQrImage] = useState('')
  const [qrError, setQrError] = useState('')
  const pollSeq = useRef(0)

  const [dir, setDir] = useState(urlDir ?? '/')
  const [stack, setStack] = useState<{ path: string; name: string }[]>(() =>
    stackFromPath(urlDir ?? '/')
  )
  const [entries, setEntries] = useState<PanEntry[]>([])
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const listSeq = useRef(0)
  const loadedKey = useRef('')

  const [playing, setPlaying] = useState<{ url: string; name: string } | null>(null)

  const browseDir = useCallback(
    async (provider: PanProvider, nextDir: string, nextStack?: { path: string; name: string }[]) => {
      const seq = ++listSeq.current
      const meta = PAN_META[provider]
      setBusy(true)
      setErr('')
      try {
        const r = await window.api.pan.list(provider, nextDir)
        if (seq !== listSeq.current) return
        if (r.ok) {
          setEntries(r.entries)
          setDir(nextDir)
          if (nextStack) setStack(nextStack)
        } else {
          setEntries([])
          setErr(r.error ?? `读取${meta.name}目录失败`)
          if (/登录已失效|请先扫码/.test(r.error ?? '')) {
            setAccountFor(provider, { loggedIn: false, provider })
            setQrToken(null)
            setQrImage('')
            setQrError('')
            setQrStatus('idle')
          }
        }
      } catch (e) {
        if (seq === listSeq.current) {
          setEntries([])
          setErr(friendlyError(e, `读取${meta.name}目录失败，请稍后重试`))
        }
      } finally {
        if (seq === listSeq.current) setBusy(false)
      }
    },
    [setAccountFor]
  )

  const startQr = useCallback(
    async (providerArg?: PanProvider) => {
      const provider = providerArg ?? view
      if (!provider) return
      const meta = PAN_META[provider]
      const seq = ++pollSeq.current
      setQrStatus('loading')
      setQrError('')
      setQrImage('')
      setQrToken(null)
      try {
        const r = await window.api.pan.qrStart(provider)
        if (seq !== pollSeq.current) return
        if (!r.ok || !r.token || !r.qr) {
          setQrStatus('error')
          setQrError(r.error ?? `生成${meta.name}登录二维码失败`)
          return
        }
        setQrToken(r.token)
        setQrImage(r.qr)
        setQrStatus('waiting')
      } catch (e) {
        if (seq === pollSeq.current) {
          setQrStatus('error')
          setQrError(friendlyError(e, `获取${meta.name}登录二维码失败`))
        }
      }
    },
    [view]
  )

  useEffect(() => {
    let alive = true
    ;(async () => {
      try {
        const results = await Promise.all(
          PAN_PROVIDERS.map(async (provider) => {
            try {
              const a = await window.api.pan.status(provider)
              return [provider, a] as const
            } catch {
              return [provider, { loggedIn: false, provider } as PanAccount] as const
            }
          })
        )
        if (!alive) return
        const next: Partial<Record<PanProvider, PanAccount>> = {}
        for (const [provider, a] of results) next[provider] = a
        setAccounts(next)
        setQrStatus('idle')
      } finally {
        if (alive) setInitBusy(false)
      }
    })()
    return () => {
      alive = false
      listSeq.current += 1
      pollSeq.current += 1
    }
  }, [])

  useEffect(() => {
    if (view && account && !account.loggedIn && qrStatus === 'idle') void startQr(view)
  }, [account, qrStatus, startQr, view])

  const enterProvider = useCallback(
    (provider: PanProvider) => {
      setView(provider)
      setErr('')
      setEntries([])
      setDir('/')
      setStack([])
      setQrToken(null)
      setQrImage('')
      setQrError('')
      setQrStatus('idle')
      setBusy(false)
      loadedKey.current = ''
      navigate(panHref(provider, '/'), { replace: true })
    },
    [navigate]
  )

  const leaveHub = useCallback(() => {
    pollSeq.current += 1
    listSeq.current += 1
    loadedKey.current = ''
    setView(null)
    setBusy(false)
    setEntries([])
    setPlaying(null)
    setQrToken(null)
    setQrStatus('idle')
    setQrError('')
    navigate('/pan', { replace: true })
  }, [navigate])

  useEffect(() => {
    if (!qrToken) return
    let stopped = false
    let timer = 0
    const tick = async (): Promise<void> => {
      if (stopped) return
      try {
        const r = await window.api.pan.qrPoll(qrToken)
        if (stopped) return
        if (r.status === 'confirmed') {
          stopped = true
          setQrToken(null)
          setQrImage('')
          setQrError('')
          setQrStatus('idle')
          if (r.account) {
            const provider = r.account.provider ?? view
            if (provider) setAccountFor(provider, r.account)
          }
          return
        }
        if (r.status === 'scanned') {
          setQrStatus('scanned')
          timer = window.setTimeout(() => void tick(), 1500)
          return
        }
        if (r.status === 'expired') {
          stopped = true
          setQrToken(null)
          setQrStatus('expired')
          setQrError(r.error ?? '二维码已过期，请刷新')
          return
        }
        if (r.status === 'error') {
          stopped = true
          setQrToken(null)
          setQrStatus('error')
          setQrError(r.error ?? '登录失败，请刷新二维码重试')
          return
        }
        setQrStatus('waiting')
      } catch {
        if (stopped) return
      }
      timer = window.setTimeout(() => void tick(), 1200)
    }
    void tick()
    return () => {
      stopped = true
      window.clearTimeout(timer)
    }
  }, [qrToken, browseDir, setAccountFor, view])

  const logout = useCallback(async () => {
    if (!view) return
    const provider = view
    const meta = PAN_META[provider]
    if (!window.confirm(`退出${meta.name}登录？`)) return
    setLogoutBusy(true)
    try {
      await window.api.pan.logout(provider)
    } catch {
      /* ignore */
    } finally {
      setLogoutBusy(false)
    }
    listSeq.current += 1
    setAccountFor(provider, { loggedIn: false, provider })
    setEntries([])
    setDir('/')
    setStack([])
    loadedKey.current = ''
    setErr('')
    setQrToken(null)
    setQrImage('')
    setQrError('')
    setQrStatus('idle')
  }, [setAccountFor, view])

  const openEntry = (e: PanEntry): void => {
    if (!view) return
    if (e.type === 'folder') {
      const nextPath = e.path || (dir === '/' ? `/${e.name}` : `${dir}/${e.name}`)
      navigate(panHref(view, nextPath))
    } else if (e.url) {
      setPlaying({ url: e.url, name: e.name })
    }
  }

  const goUp = (): void => {
    if (!view || !stack.length || busy) return
    const nextStack = stack.slice(0, -1)
    const target = nextStack.length ? nextStack[nextStack.length - 1]!.path : '/'
    navigate(panHref(view, target))
  }

  const openCrumb = (idx: number): void => {
    if (!view) return
    if (idx < 0) {
      navigate(panHref(view, '/'))
      return
    }
    navigate(panHref(view, stack[idx]!.path))
  }

  // 每次进目录都往浏览器历史里压一条，系统/鼠标侧键的后退前进就能在网盘目录栈里走。
  useEffect(() => {
    if (initBusy) return
    const provider = providerFromSearch(location.search)
    if (!provider) {
      if (view !== null) setView(null)
      return
    }
    if (view !== provider) setView(provider)
    const target = new URLSearchParams(location.search).get('dir') ?? '/'
    if (provider !== view) return
    if (!accounts[provider]?.loggedIn) return
    const key = location.key || `${provider}:${target}`
    if (loadedKey.current === key) return
    loadedKey.current = key
    const nextStack = stackFromPath(target)
    void browseDir(provider, target, nextStack)
  }, [location.search, location.key, initBusy, accounts, view, browseDir])

  const quotaPct =
    account?.quotaTotal && account.quotaTotal > 0
      ? Math.max(0, Math.min(100, Math.round(((account.quotaUsed ?? 0) / account.quotaTotal) * 100)))
      : 0

  const folderCount = entries.filter((e) => e.type === 'folder').length
  const videoCount = entries.length - folderCount
  const viewMeta = view ? PAN_META[view] : null

  return (
    <div className="page page-cat pan-page">
      <CatBarPortal className="pan-catbar">
        <div className="pan-head-title">
          <h1 className="page-title">{viewMeta ? viewMeta.name : '网盘'}</h1>
          <p className="page-sub">
            {viewMeta
              ? '浏览网盘里的视频，在线播放支持超分、倍速与弹幕'
              : '选择一个网盘，登录后即可浏览并播放里面的视频'}
          </p>
        </div>
        {view && account && account.loggedIn ? (
          <>
            <div className="pan-head-account" title={account.userName || `${viewMeta?.name ?? '网盘'}用户`}>
              <span className="pan-account-user">{account.userName || `${viewMeta?.name ?? '网盘'}用户`}</span>
            </div>
            <div className="pan-head-quota">
              {account.quotaTotal ? (
                <div className="pan-quota-card">
                  <div className="pan-quota-head">
                    <span>存储空间</span>
                    <b>{quotaPct}%</b>
                  </div>
                  <div className="pan-quota-track">
                    <span style={{ width: `${quotaPct}%` }} />
                  </div>
                  <div className="pan-quota-text">
                    已用 {fmtBytes(account.quotaUsed)} / {fmtBytes(account.quotaTotal)}
                  </div>
                </div>
              ) : null}
              <div className="pan-account-stats">
                <span className="pan-stat">
                  <b>{folderCount}</b>
                  <em>文件夹</em>
                </span>
                <span className="pan-stat">
                  <b>{videoCount}</b>
                  <em>视频</em>
                </span>
              </div>
            </div>
          </>
        ) : null}
        {view ? (
          <div className="head-actions">
            <button type="button" className="btn" onClick={leaveHub}>
              <Icon name="layers" size={14} /> 切换网盘
            </button>
            {account?.loggedIn ? (
              <>
                <button
                  type="button"
                  className="btn"
                  disabled={busy}
                  onClick={() => view && void browseDir(view, dir, stack)}
                >
                  {busy ? <span className="spin" /> : <Icon name="refresh" size={14} />} 刷新目录
                </button>
                <button type="button" className="btn" disabled={logoutBusy} onClick={() => void logout()}>
                  退出登录
                </button>
              </>
            ) : null}
          </div>
        ) : null}
      </CatBarPortal>

      {view === null ? (
        <div className="pan-hub-page">
          <div className="pan-hub-bar">
            <div className="pan-hub-summary">
              <span>已接入</span>
              <b>{PAN_PROVIDERS.length}</b>
              <span>个网盘</span>
            </div>
          </div>

          <div className="pan-hub">
            {PAN_PROVIDERS.map((provider) => {
              const meta = PAN_META[provider]
              const acct = accounts[provider]
              return (
                <button
                  type="button"
                  key={provider}
                  className={`pan-hub-card is-${provider}`}
                  onClick={() => enterProvider(provider)}
                >
                  <span className="pan-hub-glow" aria-hidden />
                  <span className="pan-hub-top">
                    <span className="pan-hub-logo">
                      <BrandMark kind={provider} size={54} />
                    </span>
                    <span className={`pan-hub-state${acct?.loggedIn ? ' is-on' : ''}`}>
                      {initBusy ? '检查登录状态…' : acct?.loggedIn ? '已登录' : '未登录'}
                    </span>
                  </span>
                  <span className="pan-hub-name">{meta.name}</span>
                  <span className="pan-hub-desc">{meta.desc}</span>
                  <span className="pan-hub-feats">
                    {meta.feats.map((f) => (
                      <span key={f}>{f}</span>
                    ))}
                  </span>
                  <span className="pan-hub-enter">
                    进入网盘 <Icon name="chevron-right" size={15} />
                  </span>
                </button>
              )
            })}
          </div>
        </div>
      ) : initBusy ? (
        <div className="empty">
          <span className="spin" />
          <p>正在检查网盘登录状态…</p>
        </div>
      ) : !account ? null : !account.loggedIn ? (
        <div className="pan-login-wrap">
          <div className="pan-login-card">
            <div className="pan-login-side">
              <span className="pan-login-brand">
                <span className="pan-login-logo">
                  <BrandMark kind={view} size={46} />
                </span>
                <span>
                  <b>{viewMeta?.name}</b>
                  <em>{viewMeta?.en}</em>
                </span>
              </span>
              <h2>扫码登录</h2>
              <p className="pan-login-lead">{viewMeta?.lead}</p>
              <ul className="pan-login-points">
                <li>登录后直接浏览网盘目录里的视频</li>
                <li>点开视频即可在线播放，支持超分、倍速和弹幕</li>
                <li>登录 Cookie 只保存在本机并加密存储</li>
              </ul>
            </div>
            <div className="pan-qr-col">
              <div className={`pan-qr-box${qrStatus === 'scanned' ? ' is-scanned' : ''}`}>
                {qrStatus === 'loading' ? (
                  <span className="spin" />
                ) : qrStatus === 'error' || qrStatus === 'expired' ? (
                  <div className="pan-qr-state">
                    <Icon name={qrStatus === 'expired' ? 'clock' : 'alert'} size={28} />
                    <span>{qrStatus === 'expired' ? '二维码已过期' : '生成失败'}</span>
                  </div>
                ) : qrImage ? (
                  <img src={qrImage} alt={`${viewMeta?.name ?? '网盘'}登录二维码`} draggable={false} />
                ) : (
                  <div className="pan-qr-state">
                    <Icon name="qr" size={28} />
                    <span>暂无二维码</span>
                  </div>
                )}
                {qrStatus === 'scanned' ? (
                  <div className="pan-qr-mask">
                    <Icon name="check-circle" size={26} />
                    <span>已扫码</span>
                    <small>请在手机上确认登录</small>
                  </div>
                ) : null}
              </div>
              <div className="pan-qr-status">
                {qrStatus === 'loading'
                  ? '正在生成登录二维码…'
                  : qrStatus === 'waiting'
                    ? `请用${viewMeta?.appName ?? '网盘 App'}扫码`
                    : qrStatus === 'scanned'
                      ? '已扫码，请在手机上确认登录'
                      : qrStatus === 'expired' || qrStatus === 'error'
                        ? qrError || (qrStatus === 'expired' ? '二维码已过期，请刷新' : '生成二维码失败')
                        : ''}
              </div>
              <button
                type="button"
                className="btn btn-primary"
                disabled={qrStatus === 'loading'}
                onClick={() => view && void startQr(view)}
              >
                {qrStatus === 'loading' ? <span className="spin" /> : <Icon name="refresh" size={14} />}{' '}
                {qrStatus === 'loading' ? '生成中…' : '刷新二维码'}
              </button>
            </div>
          </div>
        </div>
      ) : (
        <>
          <div className="pan-panel">
            <div className="pan-bar">
            <div className="pan-nav">
              <button
                type="button"
                className="pan-icon-btn"
                disabled={!stack.length || busy}
                title="上一级"
                aria-label="上一级"
                onClick={goUp}
              >
                <Icon name="chevron-left" size={16} />
              </button>
              <div className="pan-crumbs">
                <button
                  type="button"
                  className={`pan-crumb-btn${stack.length === 0 ? ' current' : ''}`}
                  disabled={busy}
                  onClick={() => openCrumb(-1)}
                >
                  全部文件
                </button>
                {stack.map((s, idx) => (
                  <span className="pan-crumb-seg" key={s.path}>
                    <Icon name="chevron-right" size={12} />
                    <button
                      type="button"
                      className={`pan-crumb-btn${idx === stack.length - 1 ? ' current' : ''}`}
                      title={s.path}
                      disabled={busy}
                      onClick={() => openCrumb(idx)}
                    >
                      {s.name}
                    </button>
                  </span>
                ))}
              </div>
            </div>
            <div className="pan-tools">
              <button
                type="button"
                className="pan-icon-btn"
                disabled={busy}
                title="刷新目录"
                aria-label="刷新目录"
                onClick={() => view && void browseDir(view, dir, stack)}
              >
                {busy ? <span className="spin" /> : <Icon name="refresh" size={15} />}
              </button>
            </div>
          </div>

          {err ? <div className="pan-err">{err}</div> : null}

          {busy && !entries.length ? (
            <div className="empty">
              <span className="spin" />
              <p>正在读取网盘目录…</p>
            </div>
          ) : entries.length ? (
            <>
              <div className="pan-list-head" aria-hidden="true">
                <span />
                <span>名称</span>
                <span>类型</span>
                <span>大小</span>
                <span>修改时间</span>
                <span />
              </div>
              <div className="pan-entries pan-list">
                {entries.map((e) => (
                  <button
                    type="button"
                    key={`${e.type}-${e.id}`}
                    className={`pan-row ${e.type}`}
                    title={e.path || e.name}
                    onClick={() => openEntry(e)}
                  >
                    <span className="pan-row-thumb">
                      {e.type === 'video' && e.thumb ? (
                        <>
                          <span className="pan-row-fallback">
                            <Icon name="play-circle" size={14} />
                          </span>
                          <img
                            src={e.thumb}
                            alt=""
                            loading="lazy"
                            draggable={false}
                            onError={(ev) => {
                              ev.currentTarget.style.display = 'none'
                            }}
                          />
                        </>
                      ) : (
                        <span className="pan-row-fallback">
                          <Icon
                            name={e.type === 'folder' ? 'folder' : 'play-circle'}
                            size={e.type === 'folder' ? 15 : 14}
                          />
                        </span>
                      )}
                    </span>
                    <span className="pan-row-name">{e.name}</span>
                    <span className="pan-row-type">{e.type === 'folder' ? '文件夹' : '视频'}</span>
                    <span className="pan-row-size">
                      {e.type === 'folder' ? '—' : fmtBytes(e.size)}
                    </span>
                    <span className="pan-row-date">{fmtDate(e.mtime)}</span>
                    <span className="pan-row-go">
                      <Icon name={e.type === 'folder' ? 'chevron-right' : 'play'} size={13} />
                    </span>
                  </button>
                ))}
              </div>
            </>
          ) : !busy ? (
            <div className="empty">
              <Icon name="folder" size={24} />
              <p>{err ? '这个目录没读出来' : '这个目录里没有能播的视频或子文件夹'}</p>
            </div>
          ) : null}
          </div>
        </>
      )}

      {playing ? (
        <PanPlayer
          url={playing.url}
          name={playing.name}
          backLabel="返回网盘"
          errorHint="这个视频播放失败：可能是网盘直链过期或编码不支持，返回重试即可刷新直链"
          onClose={() => setPlaying(null)}
        />
      ) : null}
    </div>
  )
}