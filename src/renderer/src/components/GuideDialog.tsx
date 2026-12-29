import { useEffect } from 'react'
import { createPortal } from 'react-dom'
import { Icon } from './Icon'

interface GuideRow {
  key: string
  text: string
}

interface GuideSection {
  title: string
  hint?: string
  rows: GuideRow[]
}

const SECTIONS: GuideSection[] = [
  {
    title: '播放画面',
    hint: '在线、本地、网盘播放通用',
    rows: [
      {
        key: '滚轮',
        text: '鼠标放在画面哪里就调什么：左侧 1/4 调显示器亮度，中左 1/4 调画面亮度，右半屏调音量；每格约 1%，滚动时会高亮对应区域。'
      },
      {
        key: 'Ctrl / Shift + 滚轮',
        text: 'Ctrl + 滚轮固定调画面亮度，Shift + 滚轮固定调显示器亮度，不受鼠标位置影响。'
      },
      {
        key: '左键上下拖',
        text: '同样按左 / 中左 / 右三个区域拖动，分别调显示器亮度、画面亮度、音量。'
      },
      {
        key: '右键左右拖',
        text: '按住右键左右拖可调速，松手恢复原速；拖动时点左键可固定当前倍率，微调到 0.8× / 0.9× 也很跟手。'
      },
      {
        key: '左键长按 + 左右拖',
        text: '长按约 0.35 秒后左右拖调速，拖动时点右键可固定倍率；没固定时松手恢复原速。'
      },
      {
        key: '单击 / 双击',
        text: '单击画面暂停或继续，双击画面切换全屏。控制条静置会自动收起，动一下鼠标再出来。'
      }
    ]
  },
  {
    title: '播放底栏',
    rows: [
      {
        key: '倍速面板',
        text: '1.0× 居中，向左减速、向右加速；滑轨步进 0.05×，两侧按钮 ±0.1× / ±0.5×；右键任意倍速按钮或滑轨回到 1.0×。'
      },
      {
        key: '快进 80 秒（右键）',
        text: '右键快进 80 秒按钮，把当前时间设为片头结束点或片尾开始点；设好后本剧每集自动跳过，也会按剧记住音量。'
      },
      {
        key: '弹幕按钮（右键）',
        text: '打开弹幕设置；底栏里还有弹幕时间校准，片头有偏移时可提前 / 延后 2 秒。'
      },
      {
        key: '下移（右键）',
        text: '选择画面下方是否留一条独立黑条放进度条和按钮；默认不留，底栏透明浮在画面上。'
      },
      {
        key: '下载按钮（右键）',
        text: '直接打开下载列表；选集抽屉里右键某一集可勾选 / 取消，配合「全选」批量下载。'
      },
      {
        key: '进度条',
        text: '鼠标悬停可预览对应时间点的画面，拖动时也能看到时间。'
      }
    ]
  },
  {
    title: '其他小技巧',
    rows: [
      {
        key: '鼠标侧键',
        text: '上侧键后退、下侧键前进；网盘目录里会按进入顺序逐层返回。'
      },
      {
        key: '/ 键',
        text: '任意页面按 / 直接聚焦顶栏搜索框；搜索框右键可粘贴或清空。'
      },
      {
        key: '拖入文件',
        text: '把本地视频或整个文件夹拖到窗口任意位置就能播，同目录视频会自动排成播放列表。'
      },
      {
        key: '本地列表（右键）',
        text: '右键文件名可改名、定位文件、复制文件名或完整路径。'
      },
      {
        key: '卡片右键',
        text: '豆瓣 / 追番卡片右键可标记想看、在看、看过，Bangumi 还支持搁置和抛弃。'
      }
    ]
  }
]

export function GuideDialog({ onClose }: { onClose: () => void }): JSX.Element {
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  return createPortal(
    <div className="upd-mask guide-mask" onClick={onClose}>
      <div
        className="upd-panel guide-panel"
        role="dialog"
        aria-modal="true"
        aria-label="使用说明书"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="upd-head guide-head">
          <div className="guide-title-row">
            <span className="guide-badge">
              <Icon name="info" size={14} />
            </span>
            <div>
              <h3>使用说明书</h3>
              <p>几个不常注意到、但很好用的操作</p>
            </div>
          </div>
          <button type="button" className="upd-x" aria-label="关闭" onClick={onClose}>
            <Icon name="close" size={14} />
          </button>
        </header>

        <div className="upd-body guide-body">
          {SECTIONS.map((sec) => (
            <section key={sec.title} className="guide-sec">
              <div className="guide-sec-head">
                <h4>{sec.title}</h4>
                {sec.hint ? <span>{sec.hint}</span> : null}
              </div>
              <div className="guide-rows">
                {sec.rows.map((row) => (
                  <div key={row.key} className="guide-row">
                    <span className="guide-key">{row.key}</span>
                    <span className="guide-text">{row.text}</span>
                  </div>
                ))}
              </div>
            </section>
          ))}
        </div>

        <footer className="upd-foot guide-foot">
          <span className="guide-foot-tip">更多设置可在左侧「设置」里调整</span>
          <button type="button" className="btn btn-primary guide-ok" onClick={onClose}>
            知道了
          </button>
        </footer>
      </div>
    </div>,
    document.body
  )
}