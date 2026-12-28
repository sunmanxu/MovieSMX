import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'

interface InternalSync {
  url: string
  user: string
  code: string
  on: boolean
}

/** 工程版默认同步账号：只从本机 .internal-sources.json 读取，公共发布构建恒为空 */
function internalSyncConfig(): InternalSync {
  const empty: InternalSync = { url: '', user: '', code: '', on: false }
  if (process.env.MOVIESMX_INTERNAL !== '1') return empty
  const file = resolve(process.cwd(), '.internal-sources.json')
  if (!existsSync(file)) return empty
  try {
    const data = JSON.parse(readFileSync(file, 'utf8')) as {
      sync?: Partial<Record<keyof InternalSync, unknown>>
    }
    const url = typeof data.sync?.url === 'string' ? data.sync.url.trim() : ''
    const user = typeof data.sync?.user === 'string' ? data.sync.user.trim() : ''
    const code = typeof data.sync?.code === 'string' ? data.sync.code.trim() : ''
    if (!/^https?:\/\//i.test(url) || !user || !code) return empty
    return { url, user, code, on: data.sync?.on !== false }
  } catch (err) {
    console.warn(`[internal] 读取 .internal-sources.json 同步配置失败：${(err as Error).message}`)
    return empty
  }
}

const internalSync = internalSyncConfig()

function internalCatPawUrl(): string {
  if (process.env.MOVIESMX_INTERNAL !== '1') return ''
  const file = resolve(process.cwd(), '.internal-sources.json')
  if (!existsSync(file)) {
    console.warn('[internal] 未找到 .internal-sources.json，本次工程版不注入内嵌源')
    return ''
  }
  try {
    const data = JSON.parse(readFileSync(file, 'utf8')) as { catpaw?: unknown }
    return typeof data.catpaw === 'string' && /^https?:\/\//i.test(data.catpaw.trim()) ? data.catpaw.trim() : ''
  } catch (err) {
    console.warn(`[internal] 读取 .internal-sources.json 失败：${(err as Error).message}`)
    return ''
  }
}

const internalCatPaw = internalCatPawUrl()
const buildChannel = process.env.MOVIESMX_INTERNAL === '1' ? 'internal' : 'stable'

export default defineConfig({
  main: {
    define: {
      __INTERNAL_CATPAW_URL__: JSON.stringify(internalCatPaw),
      __INTERNAL_SYNC__: JSON.stringify(internalSync),
      __BUILD_CHANNEL__: JSON.stringify(buildChannel)
    },
    plugins: [externalizeDepsPlugin()],
    resolve: {
      alias: {
        '@shared': resolve('src/shared')
      }
    }
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    resolve: {
      alias: {
        '@shared': resolve('src/shared')
      }
    }
  },
  renderer: {
    resolve: {
      alias: {
        '@': resolve('src/renderer/src'),
        '@shared': resolve('src/shared')
      }
    },
    plugins: [react()]
  }
})
