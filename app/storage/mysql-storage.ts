/**
 * MySQL storage for hosted deployments (bot-hosting, a VPS, any managed MySQL).
 *
 * Enabled by `DATABASE_URL=mysql://user:pass@host:3306/dbname` or by the
 * separate MYSQL_HOST / MYSQL_PORT / MYSQL_USER / MYSQL_PASSWORD /
 * MYSQL_DATABASE variables that most bot panels hand out. With none of those
 * set the server keeps using the local JSON files, so a laptop run needs no
 * database at all.
 *
 * Both stores keep the same shape as the file versions: config is one JSON
 * document, a run is one JSON document plus its created_at for ordering.
 * `mysql2` is imported lazily so the package is only required when a database
 * is actually configured.
 */
import type { RunEvent, RunSummary } from '../../packages/harness-core/src/types.ts'
import type { ConfigStore } from './json-storage.ts'
import type { RunRecord } from './runs.ts'

type Pool = {
  query(sql: string, values?: unknown[]): Promise<[unknown, unknown]>
  end(): Promise<void>
}

export function mysqlSettingsFromEnv(): Record<string, unknown> | null {
  const url = process.env.DATABASE_URL?.trim()
  if (url) {
    const parsed = new URL(url)
    if (parsed.protocol !== 'mysql:' && parsed.protocol !== 'mariadb:') return null
    return {
      host: parsed.hostname,
      port: Number(parsed.port || 3306),
      user: decodeURIComponent(parsed.username),
      password: decodeURIComponent(parsed.password),
      database: parsed.pathname.replace(/^\//, ''),
    }
  }
  const host = process.env.MYSQL_HOST?.trim()
  if (!host) return null
  return {
    host,
    port: Number(process.env.MYSQL_PORT ?? 3306),
    user: process.env.MYSQL_USER ?? 'root',
    password: process.env.MYSQL_PASSWORD ?? '',
    database: process.env.MYSQL_DATABASE ?? 'anneal',
  }
}

async function openPool(settings: Record<string, unknown>): Promise<Pool> {
  let mysql: { createPool(options: Record<string, unknown>): Pool }
  try {
    mysql = (await import('mysql2/promise')) as unknown as typeof mysql
  } catch {
    throw new Error(
      'MySQL is configured but the mysql2 package is missing. Run `bun install` or `npm install` first.',
    )
  }
  const pool = mysql.createPool({
    ...settings,
    connectionLimit: 5,
    waitForConnections: true,
    charset: 'utf8mb4',
    enableKeepAlive: true,
  })
  await pool.query(`
    CREATE TABLE IF NOT EXISTS anneal_config (
      id TINYINT UNSIGNED NOT NULL PRIMARY KEY,
      doc LONGTEXT NOT NULL,
      updated_at BIGINT NOT NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`)
  await pool.query(`
    CREATE TABLE IF NOT EXISTS anneal_runs (
      id CHAR(36) NOT NULL PRIMARY KEY,
      created_at BIGINT NOT NULL,
      doc LONGTEXT NOT NULL,
      INDEX created_at_idx (created_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`)
  return pool
}

export async function createMysqlStores(settings: Record<string, unknown>) {
  const pool = await openPool(settings)

  const config: ConfigStore = {
    async read() {
      const [rows] = await pool.query('SELECT doc FROM anneal_config WHERE id = 1')
      const row = (rows as { doc: string }[])[0]
      if (!row) return null
      try {
        return JSON.parse(row.doc)
      } catch {
        return null
      }
    },
    async write(value) {
      await pool.query(
        'INSERT INTO anneal_config (id, doc, updated_at) VALUES (1, ?, ?) ON DUPLICATE KEY UPDATE doc = VALUES(doc), updated_at = VALUES(updated_at)',
        [JSON.stringify(value), Date.now()],
      )
    },
  }

  const active = new Map<string, RunRecord>()
  const runs = {
    active,
    async save(record: RunRecord) {
      active.set(record.summary.id, record)
      await pool.query(
        'INSERT INTO anneal_runs (id, created_at, doc) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE doc = VALUES(doc)',
        [record.summary.id, record.summary.createdAt, JSON.stringify(record)],
      )
    },
    async get(id: string): Promise<RunRecord | null> {
      const cached = active.get(id)
      if (cached) return cached
      const [rows] = await pool.query('SELECT doc FROM anneal_runs WHERE id = ?', [id])
      const row = (rows as { doc: string }[])[0]
      if (!row) return null
      try {
        return JSON.parse(row.doc) as RunRecord
      } catch {
        return null
      }
    },
    async list(limit = 20): Promise<RunSummary[]> {
      const [rows] = await pool.query(
        'SELECT doc FROM anneal_runs ORDER BY created_at DESC LIMIT ?',
        [limit],
      )
      const out: RunSummary[] = []
      for (const row of rows as { doc: string }[]) {
        try {
          out.push((JSON.parse(row.doc) as RunRecord).summary)
        } catch {}
      }
      return out.sort((a, b) => b.createdAt - a.createdAt).slice(0, limit)
    },
    async close() {
      await pool.end()
    },
  }

  return { config, runs }
}

export type { RunEvent }
