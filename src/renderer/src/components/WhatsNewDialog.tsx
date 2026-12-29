import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { useStore } from '@/store'
import { Icon } from './Icon'
import { markWhatsNewSeen, pickWhatsNew, type WhatsNewEntry } from '@/lib/whatsNew'

/** 更新后首次打开弹一次的本版亮点，不挡住首次打开太久 */
export function WhatsNewDialog(): JSX.Element | null {
  const ready = useStore((s) => s.ready)
  const version = useStore((s) => s.info?.version ?? '')
  const [entry, setEntry] = useState<WhatsNewEntry | null>(null)

  useEffect(() => {
    if (!ready || !version) return
    let timer = 0
    const hit = pickWhatsNew(version)
    if (!hit) return
    // 等首屏和底图先出来一点再弹，免得和启动瞬间抢注意力
    timer = window.setTimeout(() => setEntry(hit), 650)
    return () => window.clearTimeout(timer)
  }, [ready, version])

  useEffect(() => {
    if (!entry) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' && e.key !== 'Enter') return
      e.preventDefault()
      markWhatsNewSeen(version)
      setEntry(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [entry, version])

  if (!entry) return null

  const close = (): void => {
    markWhatsNewSeen(version)
    setEntry(null)
  }

  return createPortal(
    <div className="upd-mask wn-mask" onClick={close}>
      <div className="upd-panel wn-panel" role="dialog" aria-modal="true" aria-label="版本更新内容" onClick={(e) => e.stopPropagation()}>
        <header className="upd-head wn-head">
          <div className="wn-title-row">
            <span className="wn-badge">
              <Icon name="star" size={13} />
              新版本
            </span>
            <h3>{entry.title}</h3>
          </div>
          <button type="button" className="upd-x" aria-label="关闭" onClick={close}>
            <Icon name="close" size={14} />
          </button>
        </header>

        <div className="upd-body wn-body">
          <div className="wn-version">v{version.replace(/^v/i, '')}</div>
          {entry.subtitle ? <p className="wn-sub">{entry.subtitle}</p> : null}
          <ul className="wn-list">
            {entry.items.map((item, i) => (
              <li key={item.title} className="wn-item">
                <span className="wn-num">{i + 1}</span>
                <div className="wn-item-text">
                  <b>{item.title}</b>
                  <span>{item.text}</span>
                </div>
              </li>
            ))}
          </ul>
        </div>

        <footer className="upd-foot wn-foot">
          <button type="button" className="btn btn-primary wn-ok" onClick={close}>
            知道了
          </button>
        </footer>
      </div>
    </div>,
    document.body
  )
}