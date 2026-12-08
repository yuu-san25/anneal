#!/usr/bin/env bun
/**
 * Headless entry point.
 *
 *   bun app/cli.ts "add a /health route" --cwd ~/my-project
 *
 * Reads the same config.json the web UI writes, so slots configured in the
 * browser work here unchanged.
 */
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'

import { normalizeConfig } from '../packages/harness-core/src/config.ts'
import { runHarness } from '../packages/harness-core/src/loop.ts'
import { createJsonStore } from './storage/json-storage.ts'

const args = process.argv.slice(2)
const cwdFlag = args.indexOf('--cwd')
const cwd = resolve(cwdFlag >= 0 ? (args[cwdFlag + 1] ?? process.cwd()) : process.cwd())
const task = args
  .filter((_, i) => i !== cwdFlag && i !== cwdFlag + 1)
  .join(' ')
  .trim()

if (!task) {
  console.error('Usage: bun app/cli.ts "what to build" [--cwd /path/to/project]')
  process.exit(1)
}

const legacyData = resolve('.harness')
const dataDir = resolve(
  process.env.HARNESS_DATA_DIR ??
  (existsSync(legacyData) && !existsSync(resolve('.anneal')) ? '.harness' : '.anneal'),
)
const store = createJsonStore(resolve(dataDir, 'config.json'))
const config = normalizeConfig(await store.read())

const controller = new AbortController()
process.on('SIGINT', () => {
  console.error('\nCancelling…')
  controller.abort()
})

const icons: Record<string, string> = {
  stage: '▸', tool: '⚒', check: '✓', assistant: '✎', slot: '⇄', log: '·', done: '■',
}
const started = Date.now()

const result = await runHarness({
  config,
  cwd,
  prompt: task,
  signal: controller.signal,
  onEvent(event) {
    if (event.type === 'assistant') {
      console.log(`\n${event.text}\n`)
    } else if (event.type === 'tool') {
      console.log(`  ⚒ ${event.name} ${event.detail}`)
    } else if (event.type === 'check') {
      console.log(`  ${event.passed ? '✓' : '✗'} ${event.name}`)
      if (!event.passed) console.log(event.output.split('\n').slice(0, 12).map((l) => `      ${l}`).join('\n'))
    } else if (event.type === 'stage') {
      if (event.status !== 'started') console.log(`${icons.stage} ${event.stage}: ${event.status}${event.note ? ` — ${event.note}` : ''}`)
    } else if (event.type === 'slot') {
      console.log(`  ⇄ ${event.note ?? event.action}`)
    } else if (event.type === 'log') {
      if (event.level !== 'info') console.log(`  ${icons.log} ${event.message}`)
    } else if (event.type === 'done') {
      console.log(`\n■ ${event.status}: ${event.summary}`)
      for (const file of event.changedFiles) console.log(`  · ${file}`)
      console.log(`  ${(event.durationMs / 1000).toFixed(1)}s`)
    }
  },
})

console.log(`exit ${result.status === 'passed' ? 0 : 1} (${((Date.now() - started) / 1000).toFixed(1)}s)`)
process.exit(result.status === 'passed' ? 0 : 1)
