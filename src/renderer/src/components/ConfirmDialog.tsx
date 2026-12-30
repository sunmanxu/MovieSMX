import type { ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Icon } from './Icon'

export function ConfirmDialog({
  open,
  title,
  icon = 'alert',
  children,
  confirmText = '确认',
  cancelText = '取消',
  extraText,
  busy = false,
  onConfirm,
  onExtra,
  onCancel
}: {
  open: boolean
  title: string
  icon?: string
  children: ReactNode
  confirmText?: string
  cancelText?: string
  extraText?: string
  busy?: boolean
  onConfirm: () => void
  onExtra?: () => void
  onCancel: () => void
}): JSX.Element | null {
  if (!open) return null
  return createPortal(
    <div
      className="confirm-mask"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onClick={() => {
        if (!busy) onCancel()
      }}
    >
      <div className="confirm-box" onClick={(e) => e.stopPropagation()}>
        <div className="confirm-icon">
          <Icon name={icon} size={18} />
        </div>
        <div className="confirm-copy">
          <h3 className="confirm-title">{title}</h3>
          {children}
        </div>
        <div className="confirm-actions">
          <button type="button" className="btn" disabled={busy} onClick={onCancel}>
            {cancelText}
          </button>
          {extraText && onExtra ? (
            <button type="button" className="btn" disabled={busy} onClick={onExtra}>
              {extraText}
            </button>
          ) : null}
          <button type="button" className="btn btn-primary" disabled={busy} onClick={onConfirm}>
            {busy ? '处理中…' : confirmText}
          </button>
        </div>
      </div>
    </div>,
    document.body
  )
}