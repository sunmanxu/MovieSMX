interface Props {
  name:
    | 'home'
    | 'live'
    | 'star'
    | 'settings'
    | 'search'
    | 'play'
    | 'refresh'
    | 'left'
    | 'right'
    | 'close'
    | 'min'
    | 'max'
    | 'restore'
    | 'pin'
    | 'layers'
    | 'trash'
    | 'check'
    | 'download'
    | 'folder'
    | 'plus'
    | 'chat'
    | 'power'
  size?: number
}

/** 统一 1.6 描边的线性图标，24 网格，跟文字基线对齐 */
export function Icon({ name, size = 16 }: Props): JSX.Element {
  const p = {
    width: size,
    height: size,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.7,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    'aria-hidden': true
  }
  switch (name) {
    case 'home':
      return (
        <svg {...p}>
          <path d="M4 10.5 12 4l8 6.5V20a1 1 0 0 1-1 1h-4v-6H9v6H5a1 1 0 0 1-1-1z" />
        </svg>
      )
    case 'live':
      return (
        <svg {...p}>
          <rect x="3" y="5" width="18" height="13" rx="2.5" />
          <path d="M8 21h8M12 18v3M10 9l4.5 2.5L10 14z" />
        </svg>
      )
    case 'star':
      return (
        <svg {...p}>
          <path d="m12 4 2.4 5 5.6.8-4 3.9 1 5.5-5-2.7-5 2.7 1-5.5-4-3.9 5.6-.8z" />
        </svg>
      )
    case 'settings':
      return (
        <svg {...p}>
          <path d="M4 7h10M18 7h2M4 12h4M12 12h8M4 17h10M18 17h2" />
          <circle cx="16" cy="7" r="2" />
          <circle cx="10" cy="12" r="2" />
          <circle cx="16" cy="17" r="2" />
        </svg>
      )
    case 'search':
      return (
        <svg {...p}>
          <circle cx="11" cy="11" r="6.5" />
          <path d="m16 16 4 4" />
        </svg>
      )
    case 'play':
      return (
        <svg {...p} fill="currentColor" stroke="none">
          <path d="M8 5.5v13l11-6.5z" />
        </svg>
      )
    case 'refresh':
      return (
        <svg {...p}>
          <path d="M20 11a8 8 0 1 0-2.3 6" />
          <path d="M20 5v6h-6" />
        </svg>
      )
    case 'left':
      return (
        <svg {...p}>
          <path d="m14 5-7 7 7 7" />
        </svg>
      )
    case 'right':
      return (
        <svg {...p}>
          <path d="m10 5 7 7-7 7" />
        </svg>
      )
    case 'close':
      return (
        <svg {...p}>
          <path d="M6 6l12 12M18 6 6 18" />
        </svg>
      )
    case 'min':
      return (
        <svg {...p}>
          <path d="M5 12h14" />
        </svg>
      )
    case 'max':
      return (
        <svg {...p}>
          <rect x="5" y="5" width="14" height="14" rx="1.5" />
        </svg>
      )
    case 'restore':
      return (
        <svg {...p}>
          <rect x="4" y="8" width="12" height="12" rx="1.5" />
          <path d="M8 8V5h11v11h-3" />
        </svg>
      )
    case 'pin':
      return (
        <svg {...p}>
          <path d="M10 3.5h4l1.7 6.2H8.3z" />
          <path d="M4.5 9.7h15" />
          <path d="M12 9.7V20.5" />
        </svg>
      )
    case 'layers':
      return (
        <svg {...p}>
          <path d="m12 3 8 4.5-8 4.5-8-4.5z" />
          <path d="m4 12 8 4.5 8-4.5M4 16.5 12 21l8-4.5" />
        </svg>
      )
    case 'trash':
      return (
        <svg {...p}>
          <path d="M4 7h16M9 7V4.5h6V7M6 7l1 13h10l1-13" />
          <path d="M10 11v6M14 11v6" />
        </svg>
      )
    case 'check':
      return (
        <svg {...p}>
          <path d="m5 12.5 4.5 4.5L19 7" />
        </svg>
      )
    case 'download':
      return (
        <svg {...p}>
          <path d="M12 4v10.5" />
          <path d="m7.5 11 4.5 4.5 4.5-4.5" />
          <path d="M5 19.5h14" />
        </svg>
      )
    case 'folder':
      return (
        <svg {...p}>
          <path d="M3 7.5A1.5 1.5 0 0 1 4.5 6H9l2 2.5h8.5A1.5 1.5 0 0 1 21 10v8a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18z" />
        </svg>
      )
    case 'plus':
      return (
        <svg {...p}>
          <path d="M12 5v14M5 12h14" />
        </svg>
      )
    case 'chat':
      return (
        <svg {...p}>
          <path d="M20 12a7.5 7.5 0 0 1-7.5 7.5H8L4 22v-4.4A7.5 7.5 0 0 1 12.5 4.5 7.5 7.5 0 0 1 20 12z" />
          <path d="M9 11h6M9 14.5h4" />
        </svg>
      )
    case 'power':
      return (
        <svg {...p}>
          <path d="M12 3.5v7.5" />
          <path d="M7.2 6.4a7.5 7.5 0 1 0 9.6 0" />
        </svg>
      )
    default:
      return <svg {...p} />
  }
}
