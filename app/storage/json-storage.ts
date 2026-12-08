/**
 * Local JSON storage. Swap this file for SQLite or Postgres behind the same
 * `ConfigStore` shape; routes and the UI never touch the filesystem.
 */
import { mkdir, readFile, writeFile, rename } from 'node:fs/promises'
import { dirname } from 'node:path'

export type ConfigStore = {
  read(): Promise<unknown | null>
  write(value: unknown): Promise<void>
}

export function createJsonStore(file: string): ConfigStore {
  return {
    async read() {
      try {
        return JSON.parse(await readFile(file, 'utf8'))
      } catch {
        return null
      }
    },
    async write(value) {
      await mkdir(dirname(file), { recursive: true })
      const tmp = `${file}.tmp`
      await writeFile(tmp, JSON.stringify(value, null, 2), { mode: 0o600 })
      await rename(tmp, file)
    },
  }
}
