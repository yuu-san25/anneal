import { afterAll, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { detectChecks, executeTool } from './tools'

const dir = mkdtempSync(join(tmpdir(), 'harness-tools-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

const context = () => ({ cwd: dir, allowCommands: false, changedFiles: new Set<string>() })

test('reads several files in one call', async () => {
  writeFileSync(join(dir, 'a.ts'), 'export const a = 1\n')
  writeFileSync(join(dir, 'b.ts'), 'export const b = 2\n')
  const result = await executeTool(context(), 'read_files', JSON.stringify({ paths: ['a.ts', 'b.ts'] }))
  expect(result.ok).toBe(true)
  expect(result.output).toContain('export const a = 1')
  expect(result.output).toContain('export const b = 2')
})

test('refuses paths outside the project', async () => {
  const result = await executeTool(context(), 'read_files', JSON.stringify({ paths: ['../../etc/passwd'] }))
  expect(result.ok).toBe(false)
  expect(result.output).toContain('outside the project')
})

test('str_replace requires a unique match', async () => {
  writeFileSync(join(dir, 'dup.txt'), 'x\nx\n')
  const ambiguous = await executeTool(context(), 'str_replace', JSON.stringify({ path: 'dup.txt', old_string: 'x', new_string: 'y' }))
  expect(ambiguous.ok).toBe(false)
  expect(ambiguous.output).toContain('appears 2 times')
  const exact = await executeTool(context(), 'str_replace', JSON.stringify({ path: 'dup.txt', old_string: 'x\nx', new_string: 'y\nx' }))
  expect(exact.ok).toBe(true)
  expect(readFileSync(join(dir, 'dup.txt'), 'utf8')).toBe('y\nx\n')
})

test('commands are refused when the setting is off', async () => {
  const result = await executeTool(context(), 'run_terminal_command', JSON.stringify({ command: 'echo hi' }))
  expect(result.ok).toBe(false)
  expect(result.output).toContain('disabled')
})

test('package checks are discovered, not invented', async () => {
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ scripts: { typecheck: 'tsc', test: 'bun test', deploy: 'fly deploy' } }))
  expect(await detectChecks(dir)).toEqual(['npm run --silent typecheck', 'npm run --silent test'])
})
