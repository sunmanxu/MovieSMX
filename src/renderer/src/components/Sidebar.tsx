import { NavLink, useLocation } from 'react-router-dom'
import { useStore } from '@/store'
import { Icon } from './Icon'

const NAV = [
  { to: '/', label: '首页', icon: 'home' as const, end: true },
  { to: '/live', label: '电视直播', icon: 'live' as const },
  { to: '/library', label: '收藏与历史', icon: 'star' as const },
  { to: '/settings', label: '设置', icon: 'settings' as const }
]

/** 详情页、搜索结果算「首页」那一路，导航别丢了选中态 */
const AS_HOME = [/^\/detail\//, /^\/search/, /^\/play\//]

export function Sidebar(): JSX.Element {
  const subs = useStore((s) => s.subs)
  const favorites = useStore((s) => s.favorites)
  const path = useLocation().pathname
  const siteCount = subs.filter((s) => s.enabled).reduce((n, s) => n + s.sites.length, 0)

  return (
    <aside className="sidebar">
      <div className="sidebar-brand">
        <span className="logo">M</span>
        <div className="brand-text">
          <div className="brand-name">MovieSMX</div>
          <div className="brand-sub">{siteCount} 个站点在线</div>
        </div>
      </div>

      <nav className="sidebar-nav">
        {NAV.map((item) => (
          <NavLink
            key={item.to}
            to={item.to}
            end={item.end}
            className={({ isActive }) => {
              const hit = isActive || (item.to === '/' && AS_HOME.some((re) => re.test(path)))
              return `nav-item${hit ? ' active' : ''}`
            }}
          >
            <Icon name={item.icon} size={17} />
            <span>{item.label}</span>
            {item.to === '/library' && favorites.length ? (
              <span className="nav-count">{favorites.length}</span>
            ) : null}
          </NavLink>
        ))}
      </nav>

      <div className="sidebar-foot">自研版 · 只做搜片 / 播片 / 续播</div>
    </aside>
  )
}
