/**
 * 给随包带的 danmu-api 打一个「只听本机」的补丁。
 *
 * 原版用 listenOnAllInterfaces（'::' 双栈）把 9321 开到局域网：
 *   - Windows 首次运行会弹防火墙授权框，普通用户会以为装坏了；
 *   - 同一 Wi-Fi 下谁都能调这台机器的弹幕接口（默认 token 还是公开值）。
 * 这个服务只有本机播放器在用，绑 127.0.0.1 就够。
 *
 * build/danmu 是不进仓库的运行时（打包时从本机同步），所以补丁放在这里，
 * 每次 build 前自动跑一遍；已经打过的直接跳过。
 */
const fs = require('node:fs')
const path = require('node:path')

const FILE = path.resolve(
  __dirname,
  '..',
  'build',
  'danmu',
  'danmu-api',
  'danmu_api',
  'utils',
  'server-listen-util.js'
)

const PATCHED = `export async function listenOnAllInterfaces(server, port, options = {}) {
  const address = await listenOnce(server, {
    port,
    host: '127.0.0.1'
  });
  return createBinding(address, '127.0.0.1', port, false);
}`

function main() {
  if (!fs.existsSync(FILE)) {
    console.log('[patch-danmu] 没有 build/danmu，跳过（打包时本就没有弹幕服务）')
    return
  }
  let src = fs.readFileSync(FILE, 'utf8')

  if (/host: '127\.0\.0\.1'/.test(src) && !/host: '::'/.test(src)) {
    console.log('[patch-danmu] 已经只监听本机，跳过')
    return
  }

  // 整段替换 listenOnAllInterfaces 的实现（从 export 到下一个顶层 export 或文件尾）
  const re =
    /export async function listenOnAllInterfaces\(server, port, options = \{\}\) \{[\s\S]*?\n\}/
  if (!re.test(src)) {
    console.log('[patch-danmu] 没找到 listenOnAllInterfaces，跳过（上游可能改过结构）')
    return
  }
  src = src.replace(re, PATCHED)
  fs.writeFileSync(FILE, src, 'utf8')
  console.log('[patch-danmu] 已改为只监听 127.0.0.1')
}

main()
