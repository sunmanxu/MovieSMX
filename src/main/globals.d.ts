/** 构建期由 electron.vite.config.ts 注入；公共发布构建恒为空字符串 */
declare const __INTERNAL_CATPAW_URL__: string

/** 工程版默认同步账号，由 .internal-sources.json 注入；公共发布构建为空配置 */
declare const __INTERNAL_SYNC__: {
  url: string
  user: string
  code: string
  on: boolean
}

/** 构建渠道：工程版 internal，公共稳定版 stable */
declare const __BUILD_CHANNEL__: 'internal' | 'stable'