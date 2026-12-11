import { useEffect } from 'react'
import { HashRouter, Route, Routes, useLocation } from 'react-router-dom'
import { Sidebar } from '@/components/Sidebar'
import { TopBar } from '@/components/TopBar'
import { WinBar } from '@/components/WinBar'
import { CloseConfirm } from '@/components/CloseConfirm'
import { Detail } from '@/pages/Detail'
import { Categories } from '@/pages/Categories'
import { Continue } from '@/pages/Continue'
import { Library } from '@/pages/Library'
import { Live } from '@/pages/Live'
import { Player } from '@/pages/Player'
import { Search } from '@/pages/Search'
import { Settings } from '@/pages/Settings'
import { init, useStore } from '@/store'

function Layout(): JSX.Element {
  const location = useLocation()
  const toastText = useStore((s) => s.toast)
  const inPlayer = /^\/play\//.test(location.pathname)

  return (
    <div className={`app${inPlayer ? ' app-player' : ''}`}>
      {!inPlayer ? <Sidebar /> : null}
      <main className="app-main">
        {!inPlayer ? <TopBar /> : null}
        <div className="app-content">
          <Routes>
            <Route path="/" element={<Categories />} />
            <Route path="/categories" element={<Categories />} />
            <Route path="/continue" element={<Continue />} />
            <Route path="/search" element={<Search />} />
            <Route path="/detail/:siteId/:vodId" element={<Detail />} />
            <Route path="/play/:siteId/:vodId/:line/:ep" element={<Player />} />
            <Route path="/live" element={<Live />} />
            <Route path="/library" element={<Library />} />
            <Route path="/settings" element={<Settings />} />
          </Routes>
        </div>
      </main>
      <WinBar />
      <CloseConfirm />
      {toastText ? <div className="toast">{toastText}</div> : null}
    </div>
  )
}

export function App(): JSX.Element {
  useEffect(() => {
    void init()
  }, [])

  return (
    <HashRouter>
      <Layout />
    </HashRouter>
  )
}
