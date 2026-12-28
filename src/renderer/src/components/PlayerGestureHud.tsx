import { createPortal } from 'react-dom'
import type { AdjustKind, HoldPillState } from '@/lib/playerGestures'

/** 拖动调亮度/音量分区框 + 手势提示胶囊：挂进播放器根节点，原生全屏时也不会消失 */
export function PlayerGestureHud({
  root,
  zone,
  pill
}: {
  root: HTMLElement | null
  zone: { kind: AdjustKind } | null
  pill: HoldPillState | null
}): JSX.Element | null {
  if (!root || (!zone && !pill)) return null
  return createPortal(
    <>
      {zone ? (
        <div
          className={`zone-hint is-${zone.kind}`}
          style={{
            left: `${zone.kind === 'hw' ? 0 : zone.kind === 'video' ? 25 : 50}%`,
            width: `${zone.kind === 'volume' ? 50 : 25}%`
          }}
          aria-hidden="true"
        />
      ) : null}
      {pill ? (
        <div
          className={`hold-rate-pill${pill.dir === 'up' ? ' is-up' : pill.dir === 'down' ? ' is-down' : ''}`}
          aria-live="polite"
        >
          <b>{pill.value}</b>
          <i>{pill.text}</i>
        </div>
      ) : null}
    </>,
    root
  )
}