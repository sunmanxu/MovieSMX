/**
 * 4K 专区：按片源分类名做「内容类型」筛选。
 * 4K Python 源多数不返回年份、地区字段，但每个分类名相对稳定，
 * 可按分类名归到电影 / 剧集 / 动漫 / 综艺 / 纪录片 / 短剧。
 */
export const K4_KINDS = ['all', 'movie', 'tv', 'anime', 'show', 'doc', 'short'] as const
export type K4Kind = (typeof K4_KINDS)[number]
export type K4ContentKind = Exclude<K4Kind, 'all'>

export const K4_KIND_OPTIONS: { key: K4Kind; label: string }[] = [
  { key: 'all', label: '全部' },
  { key: 'movie', label: '电影' },
  { key: 'tv', label: '剧集' },
  { key: 'anime', label: '动漫' },
  { key: 'show', label: '综艺' },
  { key: 'doc', label: '纪录片' },
  { key: 'short', label: '短剧' }
]

/** 4K 专区的排序方式：默认混合 / 最新（年份、更新时间从新到旧） */
export const K4_SORTS = ['default', 'newest'] as const
export type K4Sort = (typeof K4_SORTS)[number]

export const K4_SORT_OPTIONS: { key: K4Sort; label: string; title: string }[] = [
  { key: 'default', label: '默认', title: '默认混合排序' },
  { key: 'newest', label: '最新', title: '按年份和更新时间从新到旧' }
]

const K4_KIND_SET = new Set<string>(K4_KINDS)
const K4_SORT_SET = new Set<string>(K4_SORTS)

export function isK4Kind(v: unknown): v is K4Kind {
  return typeof v === 'string' && K4_KIND_SET.has(v)
}

export function isK4Sort(v: unknown): v is K4Sort {
  return typeof v === 'string' && K4_SORT_SET.has(v)
}

/**
 * 4K 分类的更新新鲜度权重（越小越新）：
 * 「最新电影 / 新外语片 / 热播国剧」这类更新型分类排前面，
 * 「经典/老片/TOP250/蓝光原盘/动画大电影」这类盘点型分类排后面。
 */
export function k4FreshnessOfTypeName(name: string): number {
  const n = String(name ?? '').trim()
  if (!n) return 3
  if (/最新|新片|新剧|新番|新上|首发|^新/.test(n)) return 0
  if (/热播|热门|推荐/.test(n)) return 1
  if (/经典|老片|怀旧|TOP250|冷门|蓝光|原盘|家庭影院|合集|完结/i.test(n)) return 3
  return 2
}

/**
 * 从 Vod 的 year / remarks / name 里提取可用于「从新到旧」排序的年份与日期。
 * 4K 源大多不返回年份，有的在备注里写「更新至20261024」，有的只有片名里的年份，
 * 能拿到就按年份排；拿不到再由调用方按分类新鲜度和源内顺序兜底。
 */
export function k4RecencyOf(v: {
  name?: string
  remarks?: string
  year?: string
}): { year: number; date: number; hasYear: boolean } {
  const nowY = new Date().getFullYear()
  const maxY = nowY + 1
  const okYear = (n: number): boolean => n >= 1900 && n <= maxY
  let year = 0
  let month = 0
  let day = 0

  const yField = String(v.year ?? '').match(/(?:19|20)\d{2}/)?.[0]
  if (yField && okYear(Number(yField))) year = Number(yField)

  const text = `${String(v.remarks ?? '')} ${String(v.name ?? '')}`
  // 完整日期：2026-12-08 / 2026/12/08 / 2026年12月8日 / 20261208
  let m = /((?:19|20)\d{2})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})/.exec(text)
  if (m) {
    const y = Number(m[1])
    const mo = Number(m[2])
    const d = Number(m[3])
    if (okYear(y) && mo >= 1 && mo <= 12 && d >= 1 && d <= 31) {
      year = y
      month = mo
      day = d
    }
  }
  if (!month) {
    m = /(?:^|[^\d])((?:19|20)\d{2})(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])(?:[^\d]|$)/.exec(text)
    if (m) {
      const y = Number(m[1])
      const mo = Number(m[2])
      const d = Number(m[3])
      if (okYear(y)) {
        year = y
        month = mo
        day = d
      }
    }
  }
  if (!year) {
    const re = /(?:19|20)\d{2}/g
    let mm: RegExpExecArray | null
    while ((mm = re.exec(text))) {
      const y = Number(mm[0])
      if (okYear(y)) {
        year = y
        break
      }
    }
  }
  const date = year ? year * 10000 + month * 100 + day : 0
  return { year, date, hasYear: year > 0 }
}

/**
 * 按 4K 片源的分类名判定内容类型；识别不了（如「推荐」这种混合流）返回 null，
 * 这类分类只出现在「全部」里，不会塞进具体类型筛选。
 */
export function k4KindOfTypeName(name: string): K4ContentKind | null {
  const n = String(name ?? '').trim()
  if (!n) return null
  // 顺序有讲究：动画大电影会命中「动画」，先按动漫归；短剧别落到「剧」里
  if (/短剧|微短|小品剧/.test(n)) return 'short'
  if (/纪录|记录/.test(n)) return 'doc'
  if (/动漫|动画|番剧|国漫|漫画/.test(n)) return 'anime'
  if (/综艺|真人秀|脱口秀/.test(n)) return 'show'
  if (/剧|连续/.test(n)) return 'tv'
  if (/电影|片|好莱坞|华语热门|家庭影院|TOP250|蓝光原盘|原盘|港台经典|邵氏武侠|经典国产/.test(n)) {
    return 'movie'
  }
  return null
}