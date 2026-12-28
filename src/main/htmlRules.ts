import * as cheerio from 'cheerio'
import type { AnyNode } from 'domhandler'
import type { Episode, Site, Vod, VodDetail } from '@shared/types'
import { fetchText, normalizePicUrl, toVod, type RawVod } from './cms'

/**
 * TVBox 网页规则站（type: 1 + rules 字段）。
 * 规则里用的是 CSS 选择器 + `&&` 取属性，和 TVBox 的写法兼容；
 * 列表/搜索页能直接解析，详情页解析出播放页链接后交给 resolve.ts 抓直链。
 */

export interface HtmlRules {
  list?: string
  name?: string
  link?: string
  pic?: string
  remarks?: string
  search?: string
  detailName?: string
  detailContent?: string
  playList?: string
  playItem?: string
}

export function normalizeHtmlRules(raw: unknown): HtmlRules | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const r = raw as Record<string, unknown>
  const pick = (...keys: string[]): string | undefined => {
    for (const k of keys) {
      const v = r[k]
      if (typeof v === 'string' && v.trim()) return v.trim()
    }
    return undefined
  }
  const rules: HtmlRules = {
    list: pick('list', 'vodList', 'listRule'),
    name: pick('name', 'vodName', 'title'),
    link: pick('link', 'vodLink', 'href'),
    pic: pick('pic', 'vodPic', 'image'),
    remarks: pick('remarks', 'vodRemarks', 'note'),
    search: pick('search', 'searchUrl'),
    detailName: pick('detailName'),
    detailContent: pick('detailContent', 'content'),
    playList: pick('playList', 'playFrom'),
    playItem: pick('playItem', 'playUrl')
  }
  const cleaned = Object.fromEntries(Object.entries(rules).filter(([, v]) => typeof v === 'string' && v))
  return Object.keys(cleaned).length ? (cleaned as HtmlRules) : undefined
}

function rulesOf(site: Site): HtmlRules {
  if (!site.rules) return {}
  try {
    return (JSON.parse(site.rules) as HtmlRules) || {}
  } catch {
    return {}
  }
}

function headersOf(site: Site): Record<string, string> | undefined {
  if (!site.header) return undefined
  try {
    const parsed = JSON.parse(site.header) as Record<string, unknown>
    const out: Record<string, string> = {}
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === 'string' && v) out[k] = v
    }
    return Object.keys(out).length ? out : undefined
  } catch {
    return undefined
  }
}

function parseRule(rule: string | undefined): { selector: string; args: string[] }[] {
  if (!rule) return []
  return rule
    .split('||')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((part) => {
      const segs = part
        .split('&&')
        .map((s) => s.trim())
        .filter(Boolean)
      const selector = segs[0] ?? ''
      const args: string[] = []
      for (const seg of segs.slice(1)) {
        for (const a of seg.split(',')) {
          const t = a.trim()
          if (t) args.push(t)
        }
      }
      return { selector, args }
    })
}

function ruleSelector(rule: string | undefined): string {
  return parseRule(rule)[0]?.selector ?? ''
}

function absolutize(url: string, base: string): string {
  const value = (url ?? '').trim()
  if (!value) return ''
  if (/^https?:\/\//i.test(value)) return value
  if (/^data:/i.test(value)) return value
  if (value.startsWith('//')) return `https:${value}`
  try {
    return new URL(value, base).toString()
  } catch {
    return value
  }
}

function readArg(
  $: cheerio.CheerioAPI,
  el: cheerio.Cheerio<AnyNode>,
  arg: string,
  base: string
): string {
  const key = arg.trim()
  const lower = key.toLowerCase()
  if (lower === 'text' || lower === 'textnodes') {
    return el.text().replace(/\s+/g, ' ').trim()
  }
  if (lower === 'html' || lower === 'innerhtml') {
    return el.html()?.trim() ?? ''
  }
  if (lower === 'outerhtml') {
    return $.html(el)?.trim() ?? ''
  }
  const raw = el.attr(key) ?? el.attr(lower) ?? ''
  const value = raw.trim()
  if (!value) return ''
  if (lower === 'href' || lower === 'src' || lower.endsWith('src') || lower.endsWith('-url')) {
    return absolutize(value, base)
  }
  return value
}

function extract(
  $: cheerio.CheerioAPI,
  el: cheerio.Cheerio<AnyNode>,
  rule: string | undefined,
  base: string,
  fallback: string[] = ['Text']
): string {
  const parts = parseRule(rule)
  const branches = parts.length ? parts : [{ selector: '', args: fallback }]
  for (const part of branches) {
    const target = part.selector ? el.find(part.selector).first() : el
    if (!target.length) continue
    const args = part.args.length ? part.args : fallback
    for (const arg of args) {
      const value = readArg($, target, arg, base)
      if (value) return value
    }
  }
  return ''
}

function searchUrlOf(site: Site, wd: string): string {
  const rules = rulesOf(site)
  const template = (rules.search || site.api || '').trim()
  if (!/^https?:\/\//i.test(template)) throw new Error('网页规则站需要一个 http(s) 搜索地址')
  return template.replace(/\{(wd|kw|key|keyword)\}/gi, encodeURIComponent(wd))
}

export async function htmlSearch(site: Site, wd: string, timeout = 12000): Promise<Vod[]> {
  const target = searchUrlOf(site, wd)
  const headers = headersOf(site)
  const text = await fetchText(target, undefined, timeout, 1, headers)
  const $ = cheerio.load(text)
  const rules = rulesOf(site)
  const selector = (rules.list || '').trim()
  const nodes = selector ? $(selector) : $('a')
  if (!nodes.length) throw new Error('列表选择器没有匹配到节点，规则可能已失效')
  const out: Vod[] = []
  nodes.slice(0, 30).each((_i, el) => {
    const node = $(el)
    const link = extract($, node, rules.link, target, ['href', 'Text'])
    const name = extract($, node, rules.name, target, ['Text'])
    if (!name) return
    const raw: RawVod = {
      vod_id: link || name,
      vod_name: name,
      vod_pic: extract($, node, rules.pic, target, ['data-src', 'data-original', 'src']),
      vod_remarks: extract($, node, rules.remarks, target, ['Text'])
    }
    const v = toVod(raw, site.id, site.name)
    if (v.pic) v.pic = normalizePicUrl(v.pic) || v.pic
    out.push(v)
  })
  return out
}

export async function htmlDetail(site: Site, vodId: string): Promise<VodDetail | null> {
  if (!/^https?:\/\//i.test(vodId)) throw new Error('该网页规则站没有解析出可用的详情页地址')
  const headers = headersOf(site)
  const text = await fetchText(vodId, undefined, 15000, 1, headers)
  const $ = cheerio.load(text)
  const rules = rulesOf(site)
  const scope: cheerio.Cheerio<AnyNode> = ($('body').length ? $('body') : $.root()) as cheerio.Cheerio<AnyNode>
  const name =
    extract($, scope, rules.detailName, vodId, ['Text']) ||
    $('h1').first().text().trim() ||
    $('title').first().text().trim()
  const content = extract($, scope, rules.detailContent, vodId, ['Text']).replace(/\s+/g, ' ').trim()
  const pic = extract($, scope, rules.pic, vodId, ['data-src', 'data-original', 'src'])
  const lines: { name: string; episodes: Episode[] }[] = []
  const collect = (root: cheerio.Cheerio<AnyNode>): Episode[] => {
    const eps: Episode[] = []
    root.find(ruleSelector(rules.playItem)).each((_j, a) => {
      const anchor = $(a)
      const href = (anchor.attr('href') ?? '').trim()
      if (!href || /^javascript:/i.test(href)) return
      const url = absolutize(href, vodId)
      const label = anchor.text().replace(/\s+/g, ' ').trim()
      eps.push({ name: label || `第${eps.length + 1}集`, url })
    })
    return eps
  }
  const listSelector = ruleSelector(rules.playList)
  const containers = listSelector ? scope.find(listSelector) : $()
  if (containers.length && rules.playItem) {
    containers.each((i, el) => {
      const node = $(el)
      const episodes = collect(node)
      if (!episodes.length) return
      const label =
        (node.attr('data-name') ?? '').trim() ||
        node.find('h3,h2,.title,.name').first().text().trim() ||
        `线路${i + 1}`
      lines.push({ name: label, episodes })
    })
  }
  if (!lines.length && rules.playItem) {
    const episodes = collect(scope)
    if (episodes.length) lines.push({ name: '默认线路', episodes })
  }
  if (!name && !lines.length) throw new Error('详情页没有解析出内容，规则可能已失效')
  const raw: RawVod = {
    vod_id: vodId,
    vod_name: name || vodId,
    vod_pic: pic,
    vod_content: content
  }
  const base = toVod(raw, site.id, site.name)
  if (base.pic) base.pic = normalizePicUrl(base.pic) || base.pic
  return { ...base, lines }
}

export async function probeHtmlSite(site: Site, timeout = 8000): Promise<{ ok: boolean; ms: number; error?: string }> {
  const t0 = Date.now()
  try {
    const target = searchUrlOf(site, '测试')
    const headers = headersOf(site)
    const text = await fetchText(target, undefined, timeout, 1, headers)
    const ms = Date.now() - t0
    if (text.length < 50) return { ok: false, ms, error: '页面内容过短，可能被拦截' }
    const rules = rulesOf(site)
    const selector = (rules.list || '').trim()
    if (selector) {
      const $ = cheerio.load(text)
      const count = $(selector).length
      if (!count) return { ok: false, ms, error: '列表选择器没有匹配到节点，规则可能失效' }
    }
    return { ok: true, ms }
  } catch (err) {
    return { ok: false, ms: Date.now() - t0, error: (err as Error).message || '网页规则站连接失败' }
  }
}