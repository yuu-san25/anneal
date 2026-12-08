/**
 * Run records on disk. One JSON file per run, written after each event so a
 * crash never loses more than the event in flight. Swap for SQLite/Postgres
 * behind the same surface.
 */
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import type { RunEvent, RunSummary } from '../../packages/harness-core/src/types.ts'

export type RunRecord = { summary: RunSummary; events: RunEvent[] }

export function createRunStore(dir: string) {
  const file = (id: string) => join(dir, `${id}.json`)
  const active = new Map<string, RunRecord>()

  return {
    active,
    async save(record: RunRecord) {
      active.set(record.summary.id, record)
      await mkdir(dir, { recursive: true })
      await writeFile(file(record.summary.id), JSON.stringify(record), { mode: 0o600 })
    },
    async get(id: string): Promise<RunRecord | null> {
      const cached = active.get(id)
      if (cached) return cached
      const raw = await readFile(file(id), 'utf8').catch(() => null)
      if (!raw) return null
      try {
        return JSON.parse(raw) as RunRecord
      } catch {
        return null
      }
    },
    async list(limit = 20): Promise<RunSummary[]> {
      const ids = await readdir(dir).catch(() => [] as string[])
      const records: RunSummary[] = []
      for (const name of ids.filter((n) => n.endsWith('.json')).slice(-limit)) {
        const raw = await readFile(join(dir, name), 'utf8').catch(() => null)
        if (!raw) continue
        try {
          records.push((JSON.parse(raw) as RunRecord).summary)
        } catch {}
      }
      return records.sort((a, b) => b.createdAt - a.createdAt).slice(0, limit)
    },
  }
}
