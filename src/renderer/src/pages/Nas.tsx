import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import type { NasEntry, NasKind, NasSource, NasSourceInput } from '@shared/types'
import { Icon } from '@/components/Icon'
import { CatBarPortal } from '@/components/CatBarPortal'
import { PanPlayer } from '@/components/PanPlayer'
import { LibraryModeDialogs, useLibraryModeControl } from '@/components/LibraryModeControl'

const KINDS: NasKind[] = ['openlist', 'smb', 'webdav', 'emby', 'jellyfin', 'plex']

const KIND_LABEL: Record<NasKind, string> = {
  smb: 'SMB',
  webdav: 'WebDAV',
  openlist: 'OpenList',
  emby: 'Emby',
  jellyfin: 'Jellyfin',
  plex: 'Plex'
}

const KIND_META: Record<
  NasKind,
  { name: string; en: string; desc: string; feats: string[]; points: string[]; glyph: string }
> = {
  smb: {
    name: 'SMB / 共享文件夹',
    en: 'SMB SHARE',
    desc: '接入局域网里的共享文件夹，像本地视频一样直接浏览和播放。',
    feats: ['局域网', '直连播放', '免转码'],
    points: ['自动扫描主机上的共享文件夹', '支持子目录与视频直连播放', '账号密码只保存在本机并加密存储'],
    glyph: 'S'
  },
  webdav: {
    name: 'WebDAV',
    en: 'WEBDAV',
    desc: '连接 NAS 或网盘提供的 WebDAV 服务，目录清晰，点开即播。',
    feats: ['远程目录', '在线播放', '支持 Range'],
    points: ['适配坚果云、群晖、Alist 等 WebDAV', '大文件分段读取，拖动进度条更快', '凭据只保存在本机并加密存储'],
    glyph: 'W'
  },
  openlist: {
    name: 'OpenList / AList',
    en: 'OPENLIST / ALIST',
    desc: '先在 OpenList 后台挂载网盘，这里登录后直接浏览并播放里面的视频。',
    feats: ['聚合网盘', 'WebDAV', '在线播放'],
    points: ['支持阿里云盘、百度网盘、115、夸克等挂载', '填后台地址和账号密码即可接入', '播放统一走本机代理，不暴露账号'],
    glyph: 'O'
  },
  emby: {
    name: 'Emby',
    en: 'EMBY MEDIA SERVER',
    desc: '连接 Emby 媒体库，按目录浏览电影和剧集并在线播放。',
    feats: ['媒体库', '目录浏览', '在线播放'],
    points: ['支持用户名密码或 API Key 登录', '按 Emby 的目录结构展示文件夹和视频', '自动携带认证头播放，支持进度拖动'],
    glyph: 'E'
  },
  jellyfin: {
    name: 'Jellyfin',
    en: 'JELLYFIN',
    desc: '连接自建 Jellyfin 媒体库，直接播放其中的视频。',
    feats: ['开源媒体库', '在线播放', 'API 直连'],
    points: ['支持用户名密码或 API Key 登录', '读取 Jellyfin 的媒体库目录', '通过本机代理播放，支持 Range'],
    glyph: 'J'
  },
  plex: {
    name: 'Plex',
    en: 'PLEX MEDIA SERVER',
    desc: '填 Plex 地址和 Token，浏览媒体库并在线播放。',
    feats: ['媒体库', 'Token 认证', '在线播放'],
    points: ['支持 Plex Token 认证', '按媒体库展示电影与剧集', '视频经本机代理播放，支持进度拖动'],
    glyph: 'P'
  }
}

interface Crumb {
  id: string
  name: string
}

interface RouteState {
  sourceId: string
  folderId: string
  stack: Crumb[]
}

function parseRoute(search: string): RouteState {
  const p = new URLSearchParams(search)
  const sourceId = p.get('s')?.trim() ?? ''
  const folderId = p.get('f')?.trim() ?? ''
  let stack: Crumb[] = []
  const raw = p.get('p')
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as unknown
      if (Array.isArray(parsed)) {
        stack = parsed
          .filter((x): x is Crumb => !!x && typeof x === 'object' && typeof (x as Crumb).id === 'string')
          .map((x) => ({ id: x.id, name: String(x.name ?? '文件夹') }))
      }
    } catch {
      stack = []
    }
  }
  return { sourceId, folderId, stack }
}

function nasHref(sourceId: string, folderId = '', stack: Crumb[] = []): string {
  const p = new URLSearchParams()
  p.set('s', sourceId)
  if (folderId) p.set('f', folderId)
  if (stack.length) p.set('p', JSON.stringify(stack))
  return `/nas?${p.toString()}`
}

function sourceAddress(s: NasSource): string {
  if (s.kind === 'smb') {
    const host = s.host?.replace(/^[\\/]+|[\\/]+$/g, '') ?? ''
    const share = s.share?.replace(/^[\\/]+|[\\/]+$/g, '') ?? ''
    const sub = s.path?.replace(/^[\\/]+|[\\/]+$/g, '') ?? ''
    const base = host ? `\\\\${host}${share ? `\\${share}` : ''}` : ''
    return sub ? `${base}${base ? '\\' : ''}${sub}` : base
  }
  return s.url ?? ''
}

function fmtBytes(n?: number): string {
  if (!n || !Number.isFinite(n)) return '—'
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

function formError(e: unknown, fallback: string): string {
  const raw = (e as Error)?.message || ''
  return raw.replace(/^Error invoking remote method '[^']+':\s*(Error:\s*)?/i, '') || fallback
}

function splitHostInput(raw: string): { host: string; share?: string } {
  const v = (raw ?? '').trim().replace(/^smb:\/\//i, '').replace(/^[\\/]+/, '')
  const m = /^([^\\/]+)[\\/](.+)$/.exec(v)
  if (m) {
    const share = m[2]!.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
    return { host: m[1]!.trim(), share: share || undefined }
  }
  return { host: v }
}

interface FormState {
  id?: string
  kind: NasKind
  name: string
  host: string
  share: string
  path: string
  url: string
  username: string
  password: string
  hasSecret?: boolean
}

const EMPTY_FORM: FormState = {
  kind: 'webdav',
  name: '',
  host: '',
  share: '',
  path: '',
  url: '',
  username: '',
  password: ''
}

function KindMark({ kind, size = 44 }: { kind: NasKind | 'add'; size?: number }): JSX.Element {
  if (kind === 'add') {
    return (
      <span className="pan-brand-mark nas-brand-mark is-add" style={{ width: size, height: size }}>
        <Icon name="plus" size={Math.round(size * 0.46)} />
      </span>
    )
  }
  const meta = KIND_META[kind]
  return (
    <span className={`pan-brand-mark nas-brand-mark is-${kind}`} style={{ width: size, height: size }}>
      {kind === 'smb' ? (
        <Icon name="nas" size={Math.round(size * 0.48)} />
      ) : (
        <span className="nas-brand-glyph" style={{ fontSize: Math.max(11, Math.round(size * 0.38)) }}>
          {meta.glyph}
        </span>
      )}
    </span>
  )
}

export function Nas(): JSX.Element {
  const location = useLocation()
  const navigate = useNavigate()
  const libraryMode = useLibraryModeControl()
  const route = useMemo(() => parseRoute(location.search), [location.search])

  const [sources, setSources] = useState<NasSource[]>([])
  const [initBusy, setInitBusy] = useState(true)
  const [entries, setEntries] = useState<NasEntry[]>([])
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const browseSeq = useRef(0)
  const loadedKey = useRef('')

  const [formOpen, setFormOpen] = useState(false)
  const [form, setForm] = useState<FormState>(EMPTY_FORM)
  const [formBusy, setFormBusy] = useState<'' | 'test' | 'save'>('')
  const [formNote, setFormNote] = useState('')
  const [shares, setShares] = useState<{ name: string; comment?: string }[]>([])
  const [sharesBusy, setSharesBusy] = useState(false)
  const [sharesNote, setSharesNote] = useState('')
  const [hostState, setHostState] = useState<
    | { status: 'idle' }
    | { status: 'checking'; host: string }
    | { status: 'ok'; host: string; count: number }
    | { status: 'fail'; host: string; error: string }
  >({ status: 'idle' })
  const checkSeq = useRef(0)
  const [playing, setPlaying] = useState<{ url: string; name: string } | null>(null)

  const loadSources = useCallback(async (): Promise<NasSource[]> => {
    try {
      const list = await window.api.nas.list()
      const arr = Array.isArray(list) ? list : []
      setSources(arr)
      return arr
    } catch {
      setSources([])
      return []
    } finally {
      setInitBusy(false)
    }
  }, [])

  useEffect(() => {
    document.title = 'NAS 片库 · MovieSMX'
    void loadSources()
    const onFocus = (): void => void loadSources()
    window.addEventListener('focus', onFocus)
    return () => {
      document.title = 'MovieSMX'
      window.removeEventListener('focus', onFocus)
      browseSeq.current += 1
      checkSeq.current += 1
    }
  }, [loadSources])

  const activeSource = useMemo(
    () => (route.sourceId ? sources.find((s) => s.id === route.sourceId) ?? null : null),
    [route.sourceId, sources]
  )

  const browse = useCallback(
    async (sourceId: string, folderId: string): Promise<void> => {
      const seq = ++browseSeq.current
      setBusy(true)
      setErr('')
      try {
        const r = await window.api.nas.browse(sourceId, folderId)
        if (seq !== browseSeq.current) return
        if (r.ok) {
          setEntries(Array.isArray(r.entries) ? r.entries : [])
        } else {
          setEntries([])
          setErr(r.error ?? '读取失败')
        }
        void loadSources()
      } catch (e) {
        if (seq !== browseSeq.current) return
        setEntries([])
        setErr(formError(e, '读取失败'))
      } finally {
        if (seq === browseSeq.current) setBusy(false)
      }
    },
    [loadSources]
  )

  // 地址栏变了（进入片库、切换目录、前进后退）就按 URL 重新拉目录，行为跟网盘页一致。
  // 外部跳转（如点侧栏「NAS 片库」）时顺手关掉编辑/添加表单，避免表单盖住目标页面。
  useEffect(() => {
    checkSeq.current++
    setFormOpen(false)
    setHostState({ status: 'idle' })
    setSharesBusy(false)
  }, [location.key])

  useEffect(() => {
    if (initBusy) return
    if (!route.sourceId) {
      browseSeq.current += 1
      loadedKey.current = ''
      setEntries([])
      setErr('')
      setBusy(false)
      return
    }
    if (formOpen) return
    if (!activeSource) {
      browseSeq.current += 1
      loadedKey.current = ''
      setEntries([])
      setErr('这个 NAS 连接不存在或已被删除')
      setBusy(false)
      return
    }
    const key = location.key || `${route.sourceId}:${route.folderId}`
    if (loadedKey.current === key) return
    loadedKey.current = key
    void browse(route.sourceId, route.folderId)
  }, [activeSource, browse, formOpen, initBusy, location.key, route.folderId, route.sourceId])

  function openSource(s: NasSource): void {
    setFormOpen(false)
    loadedKey.current = ''
    setEntries([])
    setErr('')
    navigate(nasHref(s.id))
  }

  function openFolder(e: NasEntry): void {
    if (!activeSource) return
    const nextStack = [...route.stack, { id: e.id, name: e.name }]
    navigate(nasHref(activeSource.id, e.id, nextStack))
  }

  function goUp(): void {
    if (!activeSource || !route.stack.length || busy) return
    const nextStack = route.stack.slice(0, -1)
    const target = nextStack.length ? nextStack[nextStack.length - 1]!.id : ''
    navigate(nasHref(activeSource.id, target, nextStack))
  }

  function openCrumb(idx: number): void {
    if (!activeSource || busy) return
    if (idx < 0) {
      navigate(nasHref(activeSource.id))
      return
    }
    const nextStack = route.stack.slice(0, idx + 1)
    navigate(nasHref(activeSource.id, nextStack[nextStack.length - 1]!.id, nextStack))
  }

  function leaveToHub(): void {
    browseSeq.current += 1
    loadedKey.current = ''
    setEntries([])
    setErr('')
    setBusy(false)
    setFormOpen(false)
    setPlaying(null)
    navigate('/nas')
  }

  function startAdd(): void {
    checkSeq.current++
    setForm({ ...EMPTY_FORM })
    setFormNote('')
    setShares([])
    setSharesNote('')
    setHostState({ status: 'idle' })
    setSharesBusy(false)
    setFormOpen(true)
  }

  function startEdit(s: NasSource): void {
    checkSeq.current++
    setForm({
      id: s.id,
      kind: s.kind,
      name: s.name,
      host: s.host ?? '',
      share: s.share ?? '',
      path: s.path ?? '',
      url: s.url ?? '',
      username: s.username ?? '',
      password: '',
      hasSecret: s.hasSecret
    })
    setFormNote('')
    setShares([])
    setSharesNote('')
    setHostState({ status: 'idle' })
    setSharesBusy(false)
    setFormOpen(true)
  }

  function closeForm(): void {
    checkSeq.current++
    setHostState({ status: 'idle' })
    setSharesBusy(false)
    setFormNote('')
    setFormOpen(false)
  }

  function patchForm(patch: Partial<FormState>): void {
    setForm((prev) => ({ ...prev, ...patch }))
  }

  function changeKind(kind: NasKind): void {
    if (form.kind === kind) return
    checkSeq.current++
    patchForm({ kind })
    setShares([])
    setSharesNote('')
    setSharesBusy(false)
    setHostState({ status: 'idle' })
  }

  const applyHostCheck = useCallback(async (host: string, seq: number): Promise<void> => {
    setSharesBusy(true)
    try {
      const r = await window.api.nas.shares(host)
      if (seq !== checkSeq.current) return
      if (r.ok && r.shares.length) {
        setHostState({ status: 'ok', host, count: r.shares.length })
        setShares(r.shares)
        setSharesNote(`已连接，发现 ${r.shares.length} 个共享文件夹，点一个填入；也可手填`)
        if (r.shares.length === 1) {
          const one = r.shares[0]!.name
          setForm((prev) => (prev.share.trim() ? prev : { ...prev, share: one }))
        }
      } else {
        setHostState({ status: 'fail', host, error: r.error || '无法连接该主机' })
        setShares([])
        setSharesNote('')
      }
    } catch (e) {
      if (seq !== checkSeq.current) return
      setHostState({ status: 'fail', host, error: formError(e, '无法连接该主机') })
      setShares([])
      setSharesNote('')
    } finally {
      if (seq === checkSeq.current) setSharesBusy(false)
    }
  }, [])

  // 输入主机时自动防抖检测：能连上就显示绿色对勾，并自动带出共享文件夹
  useEffect(() => {
    if (!formOpen || form.kind !== 'smb') {
      setHostState({ status: 'idle' })
      return
    }
    const seq = ++checkSeq.current
    const parsed = splitHostInput(form.host)
    const host = parsed.host.trim()
    if (!host || /[\s\\/]/.test(host)) {
      setHostState({ status: 'idle' })
      setSharesBusy(false)
      return
    }
    setHostState({ status: 'checking', host })
    const timer = window.setTimeout(() => {
      void applyHostCheck(host, seq)
    }, 600)
    return () => window.clearTimeout(timer)
  }, [formOpen, form.kind, form.host, applyHostCheck])

  function loadShares(): void {
    const parsed = splitHostInput(form.host)
    if (parsed.share && !form.share.trim()) patchForm({ host: parsed.host, share: parsed.share })
    const host = parsed.host.trim()
    if (!host) {
      setShares([])
      setSharesNote('先填主机地址，例如 192.168.31.92')
      return
    }
    const seq = ++checkSeq.current
    setHostState({ status: 'checking', host })
    void applyHostCheck(host, seq)
  }

  function handleHostChange(raw: string): void {
    patchForm({ host: raw })
    if (shares.length) setShares([])
    if (sharesNote) setSharesNote('')
  }

  function handleHostBlur(): void {
    if (form.kind !== 'smb') return
    const parsed = splitHostInput(form.host)
    if (parsed.share && !form.share.trim()) patchForm({ host: parsed.host, share: parsed.share })
  }

  function missingRequired(): string[] {
    const list: string[] = []
    if (form.kind === 'smb') {
      if (!splitHostInput(form.host).host.trim()) list.push('主机')
      if (!form.share.trim()) list.push('共享文件夹')
    } else if (!form.url.trim()) {
      list.push('服务地址')
    }
    if (form.kind === 'openlist' && !form.username.trim()) list.push('OpenList 用户名')
    if (
      (form.kind === 'plex' || form.kind === 'emby' || form.kind === 'jellyfin' || form.kind === 'openlist') &&
      !form.hasSecret &&
      !form.password.trim()
    ) {
      list.push(form.kind === 'plex' ? 'Plex Token' : form.kind === 'openlist' ? 'OpenList 密码' : '密码 / API Key')
    }
    return list
  }

  function toInput(): NasSourceInput {
    const base: NasSourceInput = {
      id: form.id,
      kind: form.kind,
      name: form.name,
      host: form.host,
      share: form.share,
      path: form.path,
      url: form.url,
      username: form.username
    }
    if (form.password.trim()) {
      if (form.kind === 'plex') base.token = form.password.trim()
      else base.password = form.password.trim()
    }
    return base
  }

  async function testAndSave(): Promise<void> {
    const miss = missingRequired()
    if (miss.length) {
      setFormNote(`请先填写必填项：${miss.join('、')}`)
      return
    }
    setFormBusy('test')
    setFormNote('')
    try {
      const beforeIds = new Set(sources.map((s) => s.id))
      const r = await window.api.nas.test(toInput())
      if (r.ok) {
        setFormNote('连接成功，已保存')
        const list = await loadSources()
        const target = list.find((s) => !beforeIds.has(s.id)) ?? list.find((s) => s.id === form.id)
        setFormOpen(false)
        if (target) openSource(target)
      } else {
        setFormNote(r.error ?? '连接失败')
      }
    } catch (e) {
      setFormNote(formError(e, '连接失败'))
    } finally {
      setFormBusy('')
    }
  }

  async function saveOnly(): Promise<void> {
    const miss = missingRequired()
    if (miss.length) {
      setFormNote(`请先填写必填项：${miss.join('、')}`)
      return
    }
    setFormBusy('save')
    setFormNote('')
    try {
      const s = await window.api.nas.save(toInput())
      await loadSources()
      setFormOpen(false)
      openSource(s)
    } catch (e) {
      setFormNote(formError(e, '保存失败'))
    } finally {
      setFormBusy('')
    }
  }

  async function removeSource(s: NasSource): Promise<void> {
    if (!window.confirm(`删除 NAS 连接「${s.name}」？`)) return
    try {
      const list = await window.api.nas.remove(s.id)
      setSources(Array.isArray(list) ? list : [])
      if (route.sourceId === s.id) leaveToHub()
    } catch (e) {
      setErr(formError(e, '删除连接失败'))
    }
  }

  const meta = KIND_META[form.kind]
  const smbHost = splitHostInput(form.host).host.trim()
  const hostStatus =
    hostState.status === 'idle'
      ? 'idle'
      : hostState.host === smbHost
        ? hostState.status
        : smbHost
          ? 'checking'
          : 'idle'
  const hostError = hostState.status === 'fail' && hostState.host === smbHost ? hostState.error : ''
  const hostInvalid = form.kind === 'smb' && (!smbHost || hostStatus === 'fail')
  const shareInvalid = form.kind === 'smb' && !form.share.trim()
  const urlInvalid = form.kind !== 'smb' && !form.url.trim()
  const usernameInvalid = form.kind === 'openlist' && !form.username.trim()
  const secretNeeded =
    (form.kind === 'plex' || form.kind === 'emby' || form.kind === 'jellyfin' || form.kind === 'openlist') &&
    !form.hasSecret
  const secretInvalid = secretNeeded && !form.password.trim()

  const folderCount = entries.filter((e) => e.type === 'folder').length
  const videoCount = entries.length - folderCount
  const activeMeta = activeSource ? KIND_META[activeSource.kind] : null

  const pageTitle = formOpen
    ? form.id
      ? '编辑 NAS 连接'
      : '添加 NAS 连接'
    : activeSource
      ? activeSource.name
      : 'NAS 片库'
  const pageSub = formOpen
    ? '填写连接信息，测试通过后即可浏览播放'
    : activeSource && activeMeta
      ? `${activeMeta.name} · ${sourceAddress(activeSource) || '已保存连接'}`
      : '接入 SMB / WebDAV / OpenList / Emby / Jellyfin / Plex，连接后直接浏览并播放'

  return (
    <div className="page page-cat pan-page nas-page">
      <CatBarPortal className="pan-catbar">
        <div className="pan-head-title">
          <h1 className="page-title">{pageTitle}</h1>
          <p className="page-sub">{pageSub}</p>
        </div>
        {activeSource && !formOpen ? (
          <>
            <div className="pan-head-account" title={`${KIND_LABEL[activeSource.kind]} · 已保存连接`}>
              <span className="pan-account-user">{KIND_LABEL[activeSource.kind]}</span>
            </div>
            <div className="pan-head-quota">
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
        <div className="head-actions">
          {formOpen ? (
            <button type="button" className="btn" onClick={closeForm}>
              <Icon name="close" size={14} /> 取消
            </button>
          ) : activeSource ? (
            <>
              <button type="button" className="btn" onClick={leaveToHub}>
                <Icon name="layers" size={14} /> 切换片库
              </button>
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={() => void browse(activeSource.id, route.folderId)}
              >
                {busy ? <span className="spin" /> : <Icon name="refresh" size={14} />} 刷新目录
              </button>
              <button type="button" className="btn" onClick={() => startEdit(activeSource)}>
                <Icon name="edit" size={14} /> 编辑连接
              </button>
              <button type="button" className="btn" onClick={() => void removeSource(activeSource)}>
                <Icon name="trash" size={14} /> 删除连接
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                className={`btn${libraryMode.on ? ' nas-mode-on' : ''}`}
                title={
                  libraryMode.on
                    ? '退出空壳模式，恢复在线找片'
                    : '开启空壳模式：首页只显示本地视频和 NAS 片库'
                }
                onClick={() => {
                  if (libraryMode.on) void libraryMode.exitLibraryMode()
                  else libraryMode.setStage(1)
                }}
              >
                <Icon name={libraryMode.on ? 'home' : 'layers'} size={14} />{' '}
                {libraryMode.on ? '退出空壳模式' : '空壳模式'}
              </button>
              <button type="button" className="btn btn-primary" onClick={startAdd}>
                <Icon name="plus" size={14} /> 添加连接
              </button>
            </>
          )}
        </div>
      </CatBarPortal>

      {formOpen ? (
        <div className="pan-login-wrap nas-form-wrap">
          <div className="pan-login-card nas-form-card">
            <div className="pan-login-side">
              <span className="pan-login-brand">
                <span className="pan-login-logo">
                  <KindMark kind={form.kind} size={46} />
                </span>
                <span>
                  <b>{form.id ? '编辑连接' : '添加连接'}</b>
                  <em>{meta.en}</em>
                </span>
              </span>
              <h2>{meta.name}</h2>
              <p className="pan-login-lead">{meta.desc}</p>
              <ul className="pan-login-points">
                {meta.points.map((p) => (
                  <li key={p}>{p}</li>
                ))}
              </ul>
            </div>

            <div className="nas-form-fields">
              <div className="nas-kind-picks" role="tablist" aria-label="接入方式">
                {KINDS.map((k) => (
                  <button
                    type="button"
                    key={k}
                    role="tab"
                    aria-selected={form.kind === k}
                    className={`nas-kind-pick${form.kind === k ? ' on' : ''}`}
                    onClick={() => changeKind(k)}
                  >
                    <KindMark kind={k} size={22} />
                    <span>{KIND_LABEL[k]}</span>
                  </button>
                ))}
              </div>

              <div className="form-row">
                <label className="field grow">
                  <span className="field-label">显示名称（可选）</span>
                  <input
                    autoComplete="off"
                    spellCheck={false}
                    value={form.name}
                    placeholder="例如 家里 NAS"
                    onChange={(e) => patchForm({ name: e.target.value })}
                  />
                </label>
              </div>

              {form.kind === 'smb' ? (
                <>
                  <div className="form-row nas-smb-row">
                    <label className={`field field-required${hostInvalid ? ' is-invalid' : ''}`} style={{ flex: '1 1 200px' }}>
                      <span className="field-label">
                        主机 <span className="req-tag">必填</span>
                      </span>
                      <div className="nas-host-row">
                        <input
                          autoComplete="off"
                          spellCheck={false}
                          value={form.host}
                          placeholder="192.168.31.92 或 nas.local"
                          onChange={(e) => handleHostChange(e.target.value)}
                          onBlur={handleHostBlur}
                        />
                        <span
                          className={`nas-host-state ${hostStatus}`}
                          title={
                            hostStatus === 'ok'
                              ? '可访问'
                              : hostStatus === 'fail'
                                ? hostError || '无法连接'
                                : hostStatus === 'checking'
                                  ? '正在检测连接…'
                                  : ''
                          }
                        >
                          {hostStatus === 'checking' ? (
                            <span className="spin" />
                          ) : hostStatus === 'ok' ? (
                            <Icon name="check-circle" size={17} />
                          ) : hostStatus === 'fail' ? (
                            <Icon name="alert" size={16} />
                          ) : null}
                        </span>
                      </div>
                      {hostStatus === 'ok' ? (
                        <span className="field-hint is-ok">当前主机可访问</span>
                      ) : hostStatus === 'fail' ? (
                        <span className="field-hint is-error">{hostError || '无法连接该主机'}</span>
                      ) : hostStatus === 'checking' ? (
                        <span className="field-hint">正在检测连接…</span>
                      ) : null}
                    </label>
                    <div className={`field nas-share-field field-required${shareInvalid ? ' is-invalid' : ''}`} style={{ flex: '1 1 240px' }}>
                      <span className="field-label">
                        共享文件夹 <span className="req-tag">必填</span>
                      </span>
                      <div className="nas-share-row">
                        <input
                          autoComplete="off"
                          spellCheck={false}
                          value={form.share}
                          placeholder="自动读取，或手填共享名"
                          onChange={(e) => patchForm({ share: e.target.value })}
                        />
                        <button
                          type="button"
                          className="btn btn-sm"
                          disabled={sharesBusy || formBusy !== ''}
                          onClick={() => loadShares()}
                        >
                          {sharesBusy ? <span className="spin" /> : <Icon name="folder" size={13} />} 读取共享
                        </button>
                      </div>
                      {shares.length ? (
                        <div className="nas-share-picks">
                          {shares.map((s) => (
                            <button
                              type="button"
                              key={s.name}
                              title={s.comment || s.name}
                              className={`nas-share-pick${form.share === s.name ? ' on' : ''}`}
                              onClick={() => patchForm({ share: s.name })}
                            >
                              {s.name}
                            </button>
                          ))}
                        </div>
                      ) : null}
                      {sharesNote ? <span className="field-hint">{sharesNote}</span> : null}
                    </div>
                  </div>
                  <div className="form-row">
                    <label className="field grow">
                      <span className="field-label">子目录（可选）</span>
                      <input
                        autoComplete="off"
                        spellCheck={false}
                        value={form.path}
                        placeholder="电影/4K"
                        onChange={(e) => patchForm({ path: e.target.value })}
                      />
                    </label>
                  </div>
                </>
              ) : (
                <div className="form-row">
                  <label className={`field grow field-required${urlInvalid ? ' is-invalid' : ''}`}>
                    <span className="field-label">
                      服务地址 <span className="req-tag">必填</span>
                    </span>
                    <input
                      autoComplete="off"
                      spellCheck={false}
                      value={form.url}
                      placeholder={
                        form.kind === 'webdav'
                          ? 'http://192.168.1.10:5005'
                          : form.kind === 'openlist'
                            ? 'http://127.0.0.1:5244'
                            : form.kind === 'plex'
                              ? 'http://192.168.1.10:32400'
                              : 'http://192.168.1.10:8096'
                      }
                      onChange={(e) => patchForm({ url: e.target.value })}
                    />
                    {form.kind === 'openlist' ? (
                      <span className="field-hint">填 OpenList / AList 后台首页地址即可，不用带 /dav</span>
                    ) : null}
                  </label>
                </div>
              )}

              {form.kind === 'openlist' ? (
                <div className="nas-openlist-tip">
                  先在 OpenList 后台的「存储」里登录并挂载阿里云盘、百度网盘、115、夸克等网盘，这里填 OpenList 后台的账号密码；
                  并到「用户 → 权限」打开「WebDAV 读取」。如果个别网盘点播放没画面，把该存储的「WebDAV 策略」改成「本机代理」即可。
                  {form.url.trim() ? (
                    <>
                      {' '}
                      <button type="button" className="link-btn" onClick={() => void window.api.openExternal(form.url.trim())}>
                        打开 OpenList 后台
                      </button>
                    </>
                  ) : null}
                </div>
              ) : null}

              <div className="form-row">
                {form.kind !== 'plex' ? (
                  <label className={`field${usernameInvalid ? ' is-invalid field-required' : ''}`} style={{ flex: '0 1 190px' }}>
                    <span className="field-label">
                      {form.kind === 'openlist'
                        ? 'OpenList 用户名'
                        : form.kind === 'emby' || form.kind === 'jellyfin'
                          ? '用户名（用 API Key 可留空）'
                          : '用户名'}
                      {form.kind === 'openlist' ? <span className="req-tag">必填</span> : null}
                    </span>
                    <input
                      autoComplete="off"
                      spellCheck={false}
                      value={form.username}
                      placeholder={form.kind === 'openlist' ? 'admin' : '可选'}
                      onChange={(e) => patchForm({ username: e.target.value })}
                    />
                  </label>
                ) : null}
                <label className={`field grow${secretInvalid ? ' is-invalid field-required' : ''}`}>
                  <span className="field-label">
                    {form.kind === 'plex'
                      ? 'Plex Token'
                      : form.kind === 'openlist'
                        ? 'OpenList 密码'
                        : form.kind === 'emby' || form.kind === 'jellyfin'
                          ? '密码 / API Key'
                          : '密码'}
                    {secretNeeded ? <span className="req-tag">必填</span> : null}
                  </span>
                  <input
                    type="password"
                    autoComplete="new-password"
                    spellCheck={false}
                    value={form.password}
                    placeholder={
                      form.hasSecret
                        ? '留空沿用已保存的密码 / Token'
                        : form.kind === 'openlist'
                          ? '输入 OpenList 后台密码'
                          : '输入密码或 Token'
                    }
                    onChange={(e) => patchForm({ password: e.target.value })}
                  />
                </label>
              </div>

              {formNote ? <div className="bk-note selectable">{formNote}</div> : null}
              <div className="nas-form-actions">
                <button type="button" className="btn" disabled={formBusy !== ''} onClick={() => void testAndSave()}>
                  {formBusy === 'test' ? <span className="spin" /> : <Icon name="check-circle" size={13} />} 测试并保存
                </button>
                <button type="button" className="btn btn-primary" disabled={formBusy !== ''} onClick={() => void saveOnly()}>
                  {formBusy === 'save' ? <span className="spin" /> : <Icon name="check" size={13} />} 直接保存
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : !route.sourceId ? (
        <div className="pan-hub-page">
          <div className="pan-hub-bar">
            <div className="pan-hub-summary">
              <span>已接入</span>
              <b>{sources.length}</b>
              <span>个片库</span>
            </div>
          </div>

          <div className="pan-hub">
            {sources.map((s) => {
              const meta = KIND_META[s.kind]
              return (
                <button
                  type="button"
                  key={s.id}
                  className={`pan-hub-card is-nas is-nas-${s.kind}`}
                  onClick={() => openSource(s)}
                  title={sourceAddress(s) || s.name}
                >
                  <span className="pan-hub-glow" aria-hidden />
                  <span className="pan-hub-top">
                    <span className="pan-hub-logo">
                      <KindMark kind={s.kind} size={54} />
                    </span>
                    <span className={`pan-hub-state${s.connected ? ' is-on' : ''}`}>
                      {initBusy ? '读取连接…' : s.connected ? '已连接' : s.lastError ? '待检查' : '待连接'}
                    </span>
                  </span>
                  <span className="pan-hub-name">{s.name}</span>
                  <span className="pan-hub-desc">
                    {meta.name}
                    {sourceAddress(s) ? ` · ${sourceAddress(s)}` : ''}
                    {s.lastError ? `（${s.lastError}）` : ''}
                  </span>
                  <span className="pan-hub-feats">
                    {meta.feats.map((f) => (
                      <span key={f}>{f}</span>
                    ))}
                  </span>
                  <span className="pan-hub-enter">
                    进入片库 <Icon name="chevron-right" size={15} />
                  </span>
                </button>
              )
            })}

            <button type="button" className="pan-hub-card nas-add-card" onClick={startAdd}>
              <span className="pan-hub-glow" aria-hidden />
              <span className="pan-hub-top">
                <span className="pan-hub-logo">
                  <KindMark kind="add" size={54} />
                </span>
                <span className="pan-hub-state">支持 6 种协议</span>
              </span>
              <span className="pan-hub-name">添加 NAS / 片库连接</span>
              <span className="pan-hub-desc">
                接入 SMB、WebDAV、OpenList、Emby、Jellyfin、Plex，连接后会一直留在这里。
              </span>
              <span className="pan-hub-feats">
                <span>SMB</span>
                <span>WebDAV</span>
                <span>Emby</span>
                <span>Jellyfin</span>
                <span>Plex</span>
              </span>
              <span className="pan-hub-enter">
                <Icon name="plus" size={14} /> 新建连接
              </span>
            </button>
          </div>
        </div>
      ) : initBusy && !activeSource ? (
        <div className="empty">
          <span className="spin" />
          <p>正在读取 NAS 连接…</p>
        </div>
      ) : !activeSource ? (
        <div className="empty">
          <Icon name="nas" size={26} />
          <p>{err || '这个 NAS 连接不存在或已被删除'}</p>
          <button type="button" className="btn btn-sm" onClick={leaveToHub}>
            <Icon name="layers" size={13} /> 返回 NAS 片库
          </button>
        </div>
      ) : (
        <div className="pan-panel">
          <div className="pan-bar">
            <div className="pan-nav">
              <button
                type="button"
                className="pan-icon-btn"
                disabled={!route.stack.length || busy}
                title="上一级"
                aria-label="上一级"
                onClick={goUp}
              >
                <Icon name="chevron-left" size={16} />
              </button>
              <div className="pan-crumbs">
                <button
                  type="button"
                  className={`pan-crumb-btn${route.stack.length === 0 ? ' current' : ''}`}
                  disabled={busy}
                  onClick={() => openCrumb(-1)}
                >
                  全部文件
                </button>
                {route.stack.map((s, idx) => (
                  <span className="pan-crumb-seg" key={`${s.id}-${idx}`}>
                    <Icon name="chevron-right" size={12} />
                    <button
                      type="button"
                      className={`pan-crumb-btn${idx === route.stack.length - 1 ? ' current' : ''}`}
                      title={s.name}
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
                onClick={() => void browse(activeSource.id, route.folderId)}
              >
                {busy ? <span className="spin" /> : <Icon name="refresh" size={15} />}
              </button>
            </div>
          </div>

          {err ? <div className="pan-err">{err}</div> : null}

          {busy && !entries.length ? (
            <div className="empty">
              <span className="spin" />
              <p>正在读取 NAS 目录…</p>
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
                    title={e.name}
                    onClick={() => {
                      if (e.type === 'folder') openFolder(e)
                      else if (e.url) setPlaying({ url: e.url, name: e.name })
                    }}
                  >
                    <span className="pan-row-thumb">
                      <span className="pan-row-fallback">
                        <Icon
                          name={e.type === 'folder' ? 'folder' : 'play-circle'}
                          size={e.type === 'folder' ? 15 : 14}
                        />
                      </span>
                    </span>
                    <span className="pan-row-name">{e.name}</span>
                    <span className="pan-row-type">{e.type === 'folder' ? '文件夹' : '视频'}</span>
                    <span className="pan-row-size">{e.type === 'folder' ? '—' : fmtBytes(e.size)}</span>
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
      )}

      {playing ? <NasPlayer url={playing.url} name={playing.name} onClose={() => setPlaying(null)} /> : null}

      <LibraryModeDialogs
        stage={libraryMode.stage}
        busy={libraryMode.busy}
        onCancel={() => libraryMode.setStage(0)}
        onBack={() => libraryMode.setStage(1)}
        onNext={() => libraryMode.setStage(2)}
        onConfirm={() => void libraryMode.enterLibraryMode()}
      />
    </div>
  )
}

export function NasPlayer({ url, name, onClose }: { url: string; name: string; onClose: () => void }): JSX.Element {
  return (
    <PanPlayer
      url={url}
      name={name}
      onClose={onClose}
      backLabel="返回 NAS"
      errorHint="这个视频播放失败：可能是 NAS 连接断开或编码不支持，返回重试即可"
    />
  )
}