import { expect, test } from 'bun:test'
import { enforcePayloadGuard, truncateLog } from './guard'
import { normalizeConfig, mergeConfig, toPublic, resolveSlot, webAccess } from './config'

const ep = (model: string, apiKey = 'k') => ({ baseUrl: 'https://x.test/v1', model, apiKey, temperature: 0.1, reasoningEffort: 'low' as const })

test('single slot satisfies every role', () => {
  const config = normalizeConfig({ slots: { 'architect-builder': { endpoint: ep('a') } } })
  expect(resolveSlot(config, 'gap-hunter')).toEqual({ slot: 'architect-builder', fellBack: true })
})

test('keys never leave the server', () => {
  const config = normalizeConfig({ slots: { 'architect-builder': { endpoint: ep('a', 'sk-secret-1234') } } })
  const pub = JSON.stringify(toPublic(config))
  expect(pub).not.toContain('sk-secret-1234')
  expect(pub).toContain('1234')
})

test('blank key on save keeps the stored key', () => {
  const prev = normalizeConfig({ slots: { 'architect-builder': { endpoint: ep('a', 'sk-old') } } })
  const merged = mergeConfig(prev, { slots: { 'architect-builder': { endpoint: { ...ep('a'), apiKey: '' } } } })
  expect(merged.slots['architect-builder']?.endpoint.apiKey).toBe('sk-old')
})

test('null temperature is preserved rather than defaulted', () => {
  const config = normalizeConfig({ slots: { 'architect-builder': { endpoint: { ...ep('a'), temperature: null } } } })
  expect(config.slots['architect-builder']?.endpoint.temperature).toBeNull()
})

test('logs keep both ends of a stack trace', () => {
  const log = Array.from({ length: 200 }, (_, i) => `line ${i}`).join('\n')
  const short = truncateLog(log)
  expect(short).toContain('line 0')
  expect(short).toContain('line 199')
  expect(short.split('\n').length).toBe(71)
})

test('payload guard condenses until it fits', () => {
  const messages = [
    { role: 'system' as const, content: 'sys' },
    { role: 'tool' as const, tool_call_id: '1', content: 'x'.repeat(50_000) },
    { role: 'user' as const, content: 'please fix the build' },
  ]
  const { bytes, condensed } = enforcePayloadGuard(messages, 5_000)
  expect(condensed).toBeGreaterThan(0)
  expect(bytes).toBeLessThan(50_000)
})

test('github token and web key never leave the server', () => {
  const config = normalizeConfig({
    slots: { 'architect-builder': { endpoint: ep('a') } },
    github: { token: 'ghp_supersecret999' },
    web: { enabled: true, apiKey: 'obs_supersecretkey' },
  })
  const pub = JSON.stringify(toPublic(config))
  expect(pub).not.toContain('supersecret999')
  expect(pub).not.toContain('supersecretkey')
  expect(toPublic(config).github.connected).toBe(true)
  expect(toPublic(config).web.enabled).toBe(true)
})

test('blank github token or web key on save keeps the stored secret', () => {
  const prev = normalizeConfig({
    slots: { 'architect-builder': { endpoint: ep('a') } },
    github: { token: 'ghp_keep' },
    web: { enabled: true, baseUrl: 'https://web.test', apiKey: 'obs_keep' },
  })
  const merged = mergeConfig(prev, { slots: { 'architect-builder': { endpoint: { ...ep('a'), apiKey: '' } } } })
  expect(merged.github?.token).toBe('ghp_keep')
  expect(merged.web?.apiKey).toBe('obs_keep')
  expect(merged.web?.enabled).toBe(true)
})

test('web is off by default and webAccess stays undefined', () => {
  const config = normalizeConfig({ slots: { 'architect-builder': { endpoint: ep('a') } } })
  expect(config.web?.enabled).toBe(false)
  expect(webAccess(config)).toBeUndefined()
  const on = normalizeConfig({ web: { enabled: true, baseUrl: 'https://w.test/', apiKey: 'k' } })
  expect(webAccess(on)).toEqual({ baseUrl: 'https://w.test', apiKey: 'k' })
})

test('web tools are withheld without web access and gated in execution', async () => {
  const { executeTool } = await import('./tools')
  const ctx = { cwd: process.cwd(), allowCommands: false, changedFiles: new Set<string>() }
  const result = await executeTool(ctx, 'web_fetch', JSON.stringify({ url: 'https://example.com' }))
  expect(result.ok).toBe(false)
  expect(result.output).toContain('Web access is off')
})
