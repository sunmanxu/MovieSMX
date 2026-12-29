export interface WhatsNewEntry {
  /** 只在当前版本 >= 这个版本号、且还没看过时弹出 */
  version: string
  title: string
  subtitle?: string
  items: Array<{ title: string; text: string }>
}

/**
 * 版本更新公告：按版本从新到旧排。
 * 发版前把这一版真正想让用户知道的变化精简写在这里，用户更新后首次打开会弹一次。
 */
export const WHATS_NEW: WhatsNewEntry[] = [
  {
    version: '1.3.6',
    title: '播放页操作更顺手了',
    subtitle: '这次更新顺手补上了几个播放时的小操作：',
    items: [
      {
        title: '滚轮分区调节',
        text: '左侧调显示器亮度，中左调画面亮度，右半屏调音量；每格约 1%，滚动时高亮对应区域。'
      },
      {
        title: '左右拖动调速',
        text: '按住右键或左键长按后左右拖，从当前倍速开始微调；拖动时点另一侧按键可固定，松手不还原。'
      },
      {
        title: '倍速面板升级',
        text: '1.0× 居中滑轨，向左减速、向右加速；两侧新增 ±0.1× / ±0.5× 按钮，右键按钮或滑轨一键回到 1.0×。'
      },
      {
        title: '细节修复',
        text: '修正右键拖动调速时点左键会误暂停的问题，更容易微调到 0.8× / 0.9×。'
      }
    ]
  }
]

/** 上一个已经发布、且代码里还没有本弹窗的版本；没记录的用户按这个基线判断，保证老用户升级后也能看到公告 */
const BASELINE_VERSION = '1.3.5'

export function compareVersion(a: string, b: string): number {
  const pa = a.replace(/^v/i, '').split(/[.\-+]/).map((x) => Number.parseInt(x, 10) || 0)
  const pb = b.replace(/^v/i, '').split(/[.\-+]/).map((x) => Number.parseInt(x, 10) || 0)
  const n = Math.max(pa.length, pb.length)
  for (let i = 0; i < n; i++) {
    const x = pa[i] ?? 0
    const y = pb[i] ?? 0
    if (x !== y) return x > y ? 1 : -1
  }
  return 0
}

export function readWhatsNewSeen(): string {
  try {
    return localStorage.getItem('smx.whatsNewSeen') || BASELINE_VERSION
  } catch {
    return BASELINE_VERSION
  }
}

export function markWhatsNewSeen(version: string): void {
  try {
    localStorage.setItem('smx.whatsNewSeen', version)
  } catch {
    /* ignore */
  }
}

/** 当前版本首次打开时，找到还没看过的最新一条公告 */
export function pickWhatsNew(current: string, seen = readWhatsNewSeen()): WhatsNewEntry | null {
  for (const entry of WHATS_NEW) {
    if (compareVersion(current, entry.version) >= 0 && compareVersion(entry.version, seen) > 0) {
      return entry
    }
  }
  return null
}