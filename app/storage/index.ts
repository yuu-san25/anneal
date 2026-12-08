/**
 * Storage selection. MySQL when the environment names a database, local JSON
 * files otherwise. Both expose the same `ConfigStore` and run-store surface, so
 * the server and CLI never branch on the backend.
 */
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'

import { createJsonStore } from './json-storage.ts'
import { createMysqlStores, mysqlSettingsFromEnv } from './mysql-storage.ts'
import { createRunStore } from './runs.ts'

export type Stores = {
  config: ReturnType<typeof createJsonStore>
  runs: ReturnType<typeof createRunStore> | Awaited<ReturnType<typeof createMysqlStores>>['runs']
  kind: 'mysql' | 'file'
  dataDir: string
  close?: () => Promise<void>
}

export async function createStores(): Promise<Stores> {
  const mysql = mysqlSettingsFromEnv()
  if (mysql) {
    const { config, runs } = await createMysqlStores(mysql)
    return {
      config,
      runs: runs as Stores['runs'],
      kind: 'mysql',
      dataDir: `${mysql.host}/${mysql.database}`,
      close: () => runs.close(),
    }
  }

  const legacy = resolve('.harness')
  const dataDir = resolve(
    process.env.HARNESS_DATA_DIR ??
      (existsSync(legacy) && !existsSync(resolve('.anneal')) ? '.harness' : '.anneal'),
  )
  return {
    config: createJsonStore(join(dataDir, 'config.json')),
    runs: createRunStore(join(dataDir, 'runs')),
    kind: 'file',
    dataDir,
  }
}
