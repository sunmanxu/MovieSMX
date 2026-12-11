import { useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { useStore, syncAll } from '@/store'
import { Icon } from './Icon'
import { UpdateDialog } from './UpdateDialog'

export function TopBar(): JSX.Element {
  const navigate = useNavigate()
  const location = useLocation()
  const info = useStore((s) => s.info)
  const syncing = useStore((s) => s.syncing)
  const [wd, setWd] = useState('')
  const [updOpen, setUpdOpen] = useState(false)
  const [hasNew, setHasNew] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)

  // 启动后悄悄查一次有没有新版，有就在按钮上点个红点
  useEffect(() => {
    const timer = setTimeout(() => {
      void window.api.update
        .check()
        .then((r) => setHasNew(Boolean(r.hasUpdate)))
        .catch(() => setHasNew(false))
    }, 4000)
    return () => clearTimeout(timer)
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

  return (
    <header className="topbar">
      <div className="search-box">
        <span className="search-icon">
          <Icon name="search" size={15} />
        </span>
        <input
          ref={inputRef}
          value={wd}
          placeholder="搜片名，回车同时问所有站点"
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
        className="btn btn-sm"
        disabled={syncing}
        onClick={() => void syncAll()}
        title="重新拉取所有订阅"
      >
        {syncing ? <span className="spin" /> : <Icon name="refresh" size={14} />}
        <span className="btn-label">同步</span>
      </button>

      <button
        type="button"
        className="btn btn-sm"
        onClick={() => setUpdOpen(true)}
        title="检查更新（从 GitHub 下载新版）"
      >
        <Icon name="download" size={14} />
        <span className="btn-label">更新</span>
        {hasNew ? <i className="upd-dot" /> : null}
      </button>

      <span className="ver-tag">v{info?.version ?? '0.1.0'}</span>

      {updOpen ? (
        <UpdateDialog
          onClose={() => {
            setUpdOpen(false)
            setHasNew(false)
          }}
        />
      ) : null}
    </header>
  )
}
