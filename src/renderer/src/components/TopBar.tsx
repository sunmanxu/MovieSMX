import { useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { useStore } from '@/store'
import { Icon } from './Icon'
import { UpdateDialog } from './UpdateDialog'

export function TopBar(): JSX.Element {
  const navigate = useNavigate()
  const location = useLocation()
  const info = useStore((s) => s.info)
  const [wd, setWd] = useState('')
  const [updOpen, setUpdOpen] = useState(false)
  /** idle 还没查 / checking 查着 / new 有新版本 / latest 已经最新 / fail 查不到 */
  const [upd, setUpd] = useState<'idle' | 'checking' | 'new' | 'latest' | 'fail'>('idle')
  const [latest, setLatest] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)

  // 每次开软件都先查一遍，界面不用点
  useEffect(() => {
    let alive = true
    setUpd('checking')
    const timer = setTimeout(() => {
      void window.api.update
        .check()
        .then((r) => {
          if (!alive) return
          if (r.hasUpdate) {
            setLatest(r.latest ?? '')
            setUpd('new')
          } else {
            setUpd(r.ok ? 'latest' : 'fail')
          }
        })
        .catch(() => {
          if (alive) setUpd('fail')
        })
    }, 900)
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [])

  useEffect(() => {
    if (location.pathname === '/search') {
      setWd(new URLSearchParams(location.search).get('wd') ?? '')
    }
  }, [location])

  // / 直接进搜索框
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const el = e.target as HTMLElement | null
      const typing = el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)
      if (typing || e.key !== '/') return
      e.preventDefault()
      inputRef.current?.focus()
      inputRef.current?.select()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  function submit(): void {
    const q = wd.trim()
    if (!q) return
    navigate(`/search?wd=${encodeURIComponent(q)}`)
  }

  const updLabel =
    upd === 'checking' ? '检查中…' : upd === 'new' ? '有新版本' : '检查更新'

  return (
    <header className="topbar">
      <div className="search-box">
        <span className="search-icon">
          <Icon name="search" size={15} />
        </span>
        <input
          ref={inputRef}
          value={wd}
          placeholder="搜片名"
          onChange={(e) => setWd(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') submit()
            if (e.key === 'Escape') {
              setWd('')
              e.currentTarget.blur()
            }
          }}
        />
        <span className="search-kbd">/</span>
      </div>

      <div className="topbar-spacer" />

      <button
        type="button"
        className={`upd-btn${upd === 'new' ? ' is-new' : ''}`}
        title={
          upd === 'new'
            ? `发现新版本${latest ? ` v${latest}` : ''}，点开看更新内容`
            : '检查更新（从 GitHub 下载新版）'
        }
        onClick={() => setUpdOpen(true)}
      >
        <Icon name="download" size={13} />
        <span>{updLabel}</span>
      </button>

      <span className="ver-tag">v{info?.version ?? '0.1.0'}</span>
      {upd === 'latest' ? (
        <span className="ver-ok" title="已经是最新版本">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="m5 12.5 4.5 4.5L19 7" />
          </svg>
          已是最新
        </span>
      ) : null}
      {upd === 'new' && latest ? <span className="ver-new">→ v{latest}</span> : null}

      {updOpen ? (
        <UpdateDialog
          onClose={() => {
            setUpdOpen(false)
          }}
        />
      ) : null}
    </header>
  )
}
