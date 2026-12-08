/**
 * End-to-end: a scripted OpenAI-compatible provider drives a real run against
 * a real temp project, so the loop is exercised through its actual HTTP path,
 * tool execution and check parsing.
 */
import { afterAll, expect, test } from 'bun:test'
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { DEFAULT_SETTINGS } from './config'
import { runHarness } from './loop'
import { callSlot } from './router'
import type { HarnessConfig, RunEvent } from './types'

const dirs: string[] = []
const servers: Array<{ stop: () => void }> = []

afterAll(() => {
  servers.forEach((s) => s.stop())
  dirs.forEach((d) => rmSync(d, { recursive: true, force: true }))
})

function endpoint(baseUrl: string, model = 'mock-model') {
  return { baseUrl, apiKey: 'test-key', model, temperature: 0.1, reasoningEffort: 'none' as const }
}

function configFor(baseUrl: string, extra: Partial<HarnessConfig> = {}): HarnessConfig {
  return {
    version: 1,
    slots: { 'architect-builder': { endpoint: endpoint(baseUrl), backup: null } },
    settings: {
      ...DEFAULT_SETTINGS,
      maxSteps: 6,
      maxRetries: 2,
      timeBudgetMinutes: 5,
      autoDetectChecks: false,
      verifyCommands: [],
      ...(extra.settings ?? {}),
    },
    ...extra,
  }
}

const reply = (content: string) =>
  Response.json({ choices: [{ message: { role: 'assistant', content } }], usage: { prompt_tokens: 10, completion_tokens: 5 } })

const toolReply = (name: string, args: Record<string, unknown>) =>
  Response.json({
    choices: [{
      message: {
        role: 'assistant',
        content: null,
        tool_calls: [{ id: `call_${Math.random().toString(36).slice(2)}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }],
      },
    }],
    usage: { prompt_tokens: 10, completion_tokens: 5 },
  })

test('a run maps, builds, audits and verifies a real project end to end', async () => {
  const project = mkdtempSync(join(tmpdir(), 'harness-e2e-'))
  dirs.push(project)
  writeFileSync(join(project, 'package.json'), JSON.stringify({ name: 'fixture', private: true }))
  writeFileSync(join(project, 'README.md'), '# Fixture\n\nA sample project.\n')

  const seen: string[] = []
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      const body: any = await req.json()
      const system = String(body.messages?.find((m: any) => m.role === 'system')?.content ?? '')
      seen.push(system.slice(0, 40))
      if (system.includes('repository mapper')) {
        return reply('1. README.md — project context.\n2. answer.txt — missing; create it.\nChecks: grep -q done answer.txt')
      }
      if (system.includes('builder in a coding harness')) {
        const toolTurns = body.messages.filter((m: any) => m.role === 'tool').length
        if (toolTurns === 0) return toolReply('write_file', { path: 'answer.txt', content: 'done\n' })
        return reply('Created answer.txt with the expected content and ran the check.')
      }
      if (system.includes('fresh-context auditor')) return reply('NO GAPS')
      if (system.includes('repair agent')) return reply('Patched.')
      return reply('ok')
    },
  })
  servers.push(server)

  const config = configFor(`http://127.0.0.1:${server.port}/v1`, {
    settings: { ...DEFAULT_SETTINGS, maxSteps: 6, maxRetries: 2, timeBudgetMinutes: 5, autoDetectChecks: false, verifyCommands: ['grep -q done answer.txt'] },
  })
  const events: RunEvent[] = []
  const result = await runHarness({
    config,
    cwd: project,
    prompt: 'Create answer.txt containing the word done.',
    onEvent: (event) => events.push(event),
  })

  expect(result.status).toBe('passed')
  expect(readFileSync(join(project, 'answer.txt'), 'utf8')).toBe('done\n')
  expect(result.stages).toEqual(['map', 'build', 'audit', 'verify'])
  expect(events.some((e) => e.type === 'tool' && e.name === 'write_file')).toBe(true)
  expect(events.some((e) => e.type === 'check' && e.passed)).toBe(true)
  expect(seen.some((s) => s.includes('fresh-context'))).toBe(true)
})

test('a failing check triggers a repair round, capped', async () => {
  const project = mkdtempSync(join(tmpdir(), 'harness-repair-'))
  dirs.push(project)
  let repairs = 0
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      const body: any = await req.json()
      const system = String(body.messages?.find((m: any) => m.role === 'system')?.content ?? '')
      if (system.includes('repository mapper')) return reply('Nothing exists yet.')
      if (system.includes('builder in a coding harness')) {
        const turns = body.messages.filter((m: any) => m.role === 'tool').length
        return turns === 0
          ? toolReply('write_file', { path: 'status.txt', content: 'bad\n' })
          : reply('Wrote status.txt.')
      }
      if (system.includes('fresh-context auditor')) return reply('NO GAPS')
      if (system.includes('repair agent')) {
        const turns = body.messages.filter((m: any) => m.role === 'tool').length
        if (turns === 0) repairs++
        return turns === 0
          ? toolReply('write_file', { path: 'status.txt', content: 'good\n' })
          : reply('Patched status.txt and the check passes.')
      }
      return reply('ok')
    },
  })
  servers.push(server)

  const config = configFor(`http://127.0.0.1:${server.port}/v1`, {
    settings: { ...DEFAULT_SETTINGS, maxSteps: 4, maxRetries: 3, timeBudgetMinutes: 5, autoDetectChecks: false, verifyCommands: ['grep -q good status.txt'] },
  })
  const events: RunEvent[] = []
  const result = await runHarness({ config, cwd: project, prompt: 'Write good status.', onEvent: (e) => events.push(e) })

  expect(repairs).toBe(1)
  expect(result.status).toBe('passed')
  expect(events.filter((e) => e.type === 'check').length).toBeGreaterThanOrEqual(2)
})

test('primary 429 answers on the backup endpoint', async () => {
  const primary = Bun.serve({ port: 0, fetch: () => new Response('rate limited', { status: 429 }) })
  const backup = Bun.serve({ port: 0, fetch: () => reply('from backup') })
  servers.push(primary, backup)
  const config = configFor(`http://127.0.0.1:${primary.port}/v1`)
  config.slots['architect-builder']!.backup = endpoint(`http://127.0.0.1:${backup.port}/v1`)
  const answer = await callSlot(config, 'architect-builder', {
    messages: [{ role: 'user', content: 'hi' }],
  })
  expect(answer.content).toBe('from backup')
  expect(answer.answeredOn).toBe('backup')
})

test('an empty optional slot is served by slot 1', async () => {
  const server = Bun.serve({ port: 0, fetch: () => reply('slot one answered') })
  servers.push(server)
  const config = configFor(`http://127.0.0.1:${server.port}/v1`)
  const answer = await callSlot(config, 'gap-hunter', { messages: [{ role: 'user', content: 'audit' }] })
  expect(answer.content).toBe('slot one answered')
  expect(answer.substituted).toBe(true)
})

test('a missing slot 1 produces an actionable error', async () => {
  const config: HarnessConfig = { version: 1, slots: {}, settings: DEFAULT_SETTINGS }
  await expect(callSlot(config, 'file-picker', { messages: [{ role: 'user', content: 'x' }] }))
    .rejects.toThrow(/slot 1/i)
})
