import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'

/**
 * 全局拖拽层：把本地视频拖到窗口任意位置就能播。
 * 只在拖的是「文件」时才亮出来，页面内部拖动（图片、卡片）不打扰。
 */
export function DropZone(): JSX.Element | null {
  const navigate = useNavigate()
  const [over, setOver] = useState(false)
  const [pyDrag, setPyDrag] = useState(false)
  const depth = useRef(0)

  useEffect(() => {
    const isFiles = (e: DragEvent): boolean =>
      Array.from(e.dataTransfer?.types ?? []).includes('Files')
    const hasPy = (e: DragEvent): boolean => {
      const items = e.dataTransfer?.items
      if (!items) return false
      for (let i = 0; i < items.length; i++) {
        const it = items[i]
        if (it.kind !== 'file') continue
        const f = it.getAsFile()
        if (f && /\.py$/i.test(f.name)) return true
      }
      return false
    }
    // 设置页「添加订阅」区域自己接文件和路径；拖到那里时不铺全屏「松手就播」
    const inSubDrop = (e: DragEvent): boolean =>
      e.target instanceof Element && Boolean(e.target.closest('[data-sub-drop]'))

    const onEnter = (e: DragEvent): void => {
      if (!isFiles(e)) return
      e.preventDefault()
      if (inSubDrop(e)) {
        depth.current = 0
        setOver(false)
        setPyDrag(false)
        return
      }
      depth.current += 1
      setPyDrag(hasPy(e))
      setOver(true)
    }
    const onOver = (e: DragEvent): void => {
      if (!isFiles(e)) return
      e.preventDefault()
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'
      if (inSubDrop(e)) return
      setPyDrag(hasPy(e))
    }
    const onLeave = (e: DragEvent): void => {
      // 拖出窗口时 relatedTarget 为空，直接收；否则按进入层级递减，避免遮罩卡住
      if (e.relatedTarget === null) {
        depth.current = 0
        setOver(false)
        setPyDrag(false)
        return
      }
      if (!isFiles(e)) return
      depth.current = Math.max(0, depth.current - 1)
      if (depth.current === 0) {
        setOver(false)
        setPyDrag(false)
      }
    }
    const onEnd = (): void => {
      depth.current = 0
      setOver(false)
      setPyDrag(false)
    }
    const onDrop = (e: DragEvent): void => {
      if (!isFiles(e)) return
      e.preventDefault()
      depth.current = 0
      setOver(false)
      setPyDrag(false)
      if (inSubDrop(e)) return
      const list = Array.from(e.dataTransfer?.files ?? [])
      if (!list.length) return
      const paths = list.map((f) => window.api.local.pathOf(f)).filter(Boolean)
      if (!paths.length) return
      // 拖进来的是 Python 片源文件：识别后跳到 设置 → 片源与数据 → 添加订阅 并填入路径，等用户手动点「添加」
      const pyPaths = paths.filter((p) => /\.py$/i.test(p))
      if (pyPaths.length) {
        navigate('/settings', { state: { addSubPaths: pyPaths, addSubNonce: Date.now() } })
        return
      }
      // 其他文件仍按本地视频处理，只认第一个：拖多个文件也按第一个所在目录铺播放列表
      navigate(`/local?p=${encodeURIComponent(paths[0])}`)
    }

    window.addEventListener('dragenter', onEnter)
    window.addEventListener('dragover', onOver)
    window.addEventListener('dragleave', onLeave)
    window.addEventListener('dragend', onEnd)
    window.addEventListener('drop', onDrop)
    return () => {
      window.removeEventListener('dragenter', onEnter)
      window.removeEventListener('dragover', onOver)
      window.removeEventListener('dragleave', onLeave)
      window.removeEventListener('dragend', onEnd)
      window.removeEventListener('drop', onDrop)
    }
  }, [navigate])

  if (!over) return null
  return (
    <div className="drop-veil">
      <div className="drop-card">
        <div className="drop-title">{pyDrag ? '松手填入 Python 源' : '松手就播 / 导入源'}</div>
        <div className="drop-sub">
          {pyDrag
            ? '自动跳到 设置 → 片源与数据 → 添加订阅 并填入 .py 路径，确认后点「添加」导入（支持一次拖多个）'
            : '本地视频或整个文件夹（mp4 / mkv / mov / webm / flv / ts…）直接播放；拖入 .py 片源文件会自动跳到 设置 → 添加订阅 并填入路径，确认后手动添加'}
        </div>
      </div>
    </div>
  )
}