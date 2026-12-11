import { app } from 'electron'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

/**
 * 数据目录：优先用程序旁边的 data\（便携，重装不丢），
 * 没有写权限时退回系统的用户数据目录。
 */
export function dataDir(): string {
  const exeDir = dirname(app.getPath('exe'))
  const portable = join(exeDir, 'data')
  if (!app.isPackaged) {
    return join(app.getAppPath(), 'data')
  }
  try {
    mkdirSync(portable, { recursive: true })
    const probe = join(portable, '.write-test')
    writeFileSync(probe, '1')
    return portable
  } catch {
    return app.getPath('userData')
  }
}

/** 极简 JSON 存储：读一次放内存，改动后 300ms 合并写盘 */
export class JsonFile<T> {
  private readonly file: string
  private value: T
  private timer: NodeJS.Timeout | null = null

  constructor(name: string, fallback: T) {
    const dir = dataDir()
    mkdirSync(dir, { recursive: true })
    this.file = join(dir, name)
    this.value = this.read(fallback)
  }

  private read(fallback: T): T {
    try {
      if (!existsSync(this.file)) return fallback
      const raw = readFileSync(this.file, 'utf8').trim()
      if (!raw) return fallback
      return JSON.parse(raw) as T
    } catch {
      // 文件坏了不要让程序起不来，先留个备份
      try {
        renameSync(this.file, `${this.file}.broken-${Date.now()}`)
      } catch {
        /* ignore */
      }
      return fallback
    }
  }

  get(): T {
    return this.value
  }

  set(next: T): void {
    this.value = next
    this.schedule()
  }

  update(fn: (cur: T) => T): T {
    this.value = fn(this.value)
    this.schedule()
    return this.value
  }

  private schedule(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => this.flush(), 300)
  }

  flush(): void {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    try {
      writeFileSync(this.file, JSON.stringify(this.value, null, 2), 'utf8')
    } catch (err) {
      console.error('[store] 写入失败', this.file, err)
    }
  }
}
