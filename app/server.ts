/**
 * Node/Bun HTTP server for the harness. No build step: it serves the static
 * UI and a small JSON API over the same config layer the CLI uses.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { mkdir, writeFile, rm } from 'node:fs/promises'
import { join, resolve, extname } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  DEFAULT_SETTINGS, SLOT_IDS, SLOT_PRESETS, PROVIDER_PRESETS, MODEL_SUGGESTIONS,
  DEFAULT_WEB_BASE, configuredSlots, mergeConfig, normalizeConfig, toPublic,
  validateConfig, runHarness,
} from '../packages/harness-core/src/index.ts'
import type {
  EndpointConfig, HarnessConfig, RunEvent, RunSummary, SlotId,
} from '../packages/harness-core/src/index.ts'
import { createStores } from './storage/index.ts'
import {
  PROJECTS_ROOT, ensureProjectsRoot, isCloudPath, listCloudProjects, resolveCloudProject,
} from './projects.ts'
import { cloneRepo, commitAndPush, createRepo, listRepos, verifyToken } from './github.ts'

const PORT = Number(process.env.PORT ?? 3000)
const stores = await createStores()
const DATA_DIR = stores.dataDir
// Bun exposes import.meta.dir; Node has import.meta.dirname. Resolve both so
// the same bundle runs untouched on a Bun box or a Node host.
const HERE = (import.meta as { dir?: string; dirname?: string }).dir
  ?? (import.meta as { dirname?: string }).dirname
  ?? dirname(fileURLToPath(import.meta.url))
const PUBLIC_DIR = resolve(
  process.env.ANNEAL_PUBLIC_DIR ??
    [join(HERE, 'public'), join(HERE, '..', 'app', 'public')]
      .find((candidate) => existsSync(candidate)) ??
    join(HERE, 'public'),
)
const BUNDLE_DIR = resolve(process.env.HARNESS_DATA_DIR ?? '.anneal')
const PUBLIC_CACHE = 'no-cache'
const store = stores.config
const runs = stores.runs
const controllers = new Map<string, AbortController>()
const run = promisify(execFile)

let config: HarnessConfig = { version: 1, slots: {}, settings: DEFAULT_SETTINGS }

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.json': 'application/json',
  '.zip': 'application/zip', '.dmg': 'application/x-apple-diskimage',
  '.exe': 'application/vnd.microsoft.portable-executable', '.AppImage': 'application/octet-stream',
  '.deb': 'application/vnd.debian.binary-package', '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2', '.png': 'image/png', '.ico': 'image/x-icon',
}

const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } })

function downloadCatalogue() {
  const dir = join(PUBLIC_DIR, 'downloads')
  const files = existsSync(dir) ? readdirSync(dir) : []
  const file = (name: string) => files.includes(name) ? `/downloads/${name}` : null
  return {
    windows: file('anneal-setup.exe'),
    macosArm: file('anneal-arm64.dmg'),
    macosIntel: file('anneal-x64.dmg'),
    linuxAppImage: file('anneal.AppImage'),
    linuxDeb: file('anneal.deb'),
    portable: '/downloads/anneal-cli.zip',
    buildHint: 'Run `bun run build:desktop` to compile native installers into app/public/downloads.',
  }
}

/** Portable launcher bundle: config templates plus a start script. */
async function buildPortableBundle(): Promise<string> {
  const dir = join(BUNDLE_DIR, 'portable')
  const target = join(PUBLIC_DIR, 'downloads', 'anneal-cli.zip')
  await mkdir(dir, { recursive: true })
  await mkdir(join(PUBLIC_DIR, 'downloads'), { recursive: true })
  await writeFile(join(dir, 'start.sh'),
    '#!/bin/sh\n# Portable launcher: serves the harness UI on $PORT (default 3000).\ncd "$(dirname "$0")"\nPORT="${PORT:-3000}" bun app/server.ts\n', { mode: 0o755 })
  await writeFile(join(dir, 'README.txt'),
    'Anneal portable bundle\n\n1. Install Bun 1.1+ (https://bun.sh)\n2. ./start.sh\n3. Open http://localhost:3000 and connect slot 1 with any OpenAI-compatible key.\n')
  await rm(target, { force: true })
  try {
    await run('zip', ['-qr', target, '.'], { cwd: dir })
  } catch {
    await run('tar', ['-czf', target.replace(/\.zip$/, '.tar.gz'), '-C', dir, '.'])
  }
  return existsSync(target) ? target : target.replace(/\.zip$/, '.tar.gz')
}

async function testEndpoint(endpoint: EndpointConfig) {
  const started = Date.now()
  const url = `${endpoint.baseUrl.replace(/\/+$/, '')}/chat/completions`
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(endpoint.apiKey ? { authorization: `Bearer ${endpoint.apiKey}` } : {}),
      },
      body: JSON.stringify({
        model: endpoint.model,
        messages: [{ role: 'user', content: 'Reply with the single word: ready' }],
        max_tokens: 8,
        stream: false,
        ...(endpoint.temperature === null ? {} : { temperature: endpoint.temperature }),
        ...(endpoint.reasoningEffort !== 'none' ? { reasoning_effort: endpoint.reasoningEffort } : {}),
      }),
      signal: AbortSignal.timeout(20_000),
    })
    const text = await response.text()
    let sample = text.slice(0, 300)
    try {
      const parsed = JSON.parse(text)
      sample = parsed?.choices?.[0]?.message?.content ?? parsed?.error?.message ?? sample
    } catch {}
    return { ok: response.ok, status: response.status, ms: Date.now() - started, sample }
  } catch (error) {
    return { ok: false, status: 0, ms: Date.now() - started, sample: String((error as Error).message ?? error) }
  }
}

/** Starts a run in the background and returns its id immediately. */
async function startRun(body: {
  prompt?: string
  cwd?: string
  mode?: 'local' | 'cloud'
  push?: boolean
}): Promise<Response> {
  const prompt = String(body.prompt ?? '').trim()
  if (!prompt) return json({ error: 'Describe the task first.' }, 400)
  if (prompt.length > 20_000) return json({ error: 'Keep the task under 20,000 characters.' }, 400)

  const cwd = resolve(String(body.cwd ?? '').trim() || homedir())
  if (!existsSync(cwd) || !statSync(cwd).isDirectory()) {
    return json({ error: `Not a directory: ${cwd}` }, 400)
  }
  const errors = validateConfig(config)
  if (errors.length) return json({ error: errors[0] }, 400)
  if (controllers.size >= 2) {
    return json({ error: 'Two runs are already active. Wait for one or cancel it.' }, 429)
  }

  const id = randomUUID()
  const createdAt = Date.now()
  const cloud = body.mode === 'cloud' || isCloudPath(cwd)
  const summary: RunSummary = {
    id, prompt, cwd, status: 'running', stage: 'map', createdAt, changedFiles: [],
    mode: cloud ? 'cloud' : 'local',
  }
  const record = { summary, events: [] as RunEvent[] }
  await runs.save(record)

  const controller = new AbortController()
  controllers.set(id, controller)
  const snapshot = structuredClone(config)

  void (async () => {
    // Events arrive faster than disk writes; serialize them so the file is
    // never two writes deep and the in-memory record is always consistent.
    let writing: Promise<void> = Promise.resolve()
    const persist = () => {
      writing = writing.then(() => runs.save(record)).catch(() => {})
      return writing
    }
    const onEvent = (event: RunEvent) => {
      record.events.push(event)
      if (event.type === 'stage' && event.status === 'started') summary.stage = event.stage
      if (event.type === 'done') {
        summary.status = event.status
        summary.summary = event.summary
        summary.changedFiles = event.changedFiles
        summary.finishedAt = event.at
      }
      void persist()
    }
    try {
      const result = await runHarness({
        config: snapshot, cwd, prompt, signal: controller.signal, onEvent,
      })
      summary.status = result.status
      summary.changedFiles = result.changedFiles
      summary.summary = result.summary
      summary.finishedAt = Date.now()
    } catch (error) {
      const message = String((error as Error)?.message ?? error)
      summary.status = 'failed'
      summary.error = message
      summary.finishedAt = Date.now()
      record.events.push({
        type: 'done', status: 'failed', summary: message,
        changedFiles: [], durationMs: Date.now() - createdAt, at: Date.now(),
      })
    } finally {
      controllers.delete(id)
      await persist()
      // A cloud project pushes its work when the run finished clean.
      const token = config.github?.token
      if (cloud && body.push !== false && token && summary.status === 'passed') {
        const outcome = await commitAndPush(token, cwd, `anneal: ${prompt.slice(0, 120)}`).catch(
          (error) => ({ committed: false, detail: (error as Error).message }),
        )
        record.events.push({
          type: 'log', level: outcome.committed ? 'info' : 'warn',
          message: outcome.committed
            ? 'Pushed the change to GitHub.'
            : `GitHub push skipped: ${outcome.detail}`,
          at: Date.now(),
        })
        await persist()
      }
    }
  })()

  return json({ id, cwd })
}

async function handleApi(req: Request, url: URL): Promise<Response> {
  if (url.pathname === '/api/meta') {
    return json({
      slots: SLOT_PRESETS,
      providers: PROVIDER_PRESETS,
      models: MODEL_SUGGESTIONS,
      defaults: DEFAULT_SETTINGS,
      configured: configuredSlots(config),
      projectsRoot: PROJECTS_ROOT,
      webDefault: DEFAULT_WEB_BASE,
    })
  }
  if (url.pathname === '/api/config' && req.method === 'GET') {
    return json({ config: toPublic(config), configured: configuredSlots(config), errors: validateConfig(config) })
  }
  if (url.pathname === '/api/config' && req.method === 'POST') {
    const body = await req.json().catch(() => null)
    const next = mergeConfig(config, body)
    const errors = validateConfig(next)
    config = next
    await store.write(next)
    return json({ config: toPublic(config), configured: configuredSlots(config), errors })
  }
  if (url.pathname === '/api/test-slot' && req.method === 'POST') {
    const body = (await req.json().catch(() => ({}))) as { slot?: SlotId; target?: 'primary' | 'backup' }
    const slotId = body.slot && SLOT_IDS.includes(body.slot) ? body.slot : 'architect-builder'
    const slot = config.slots[slotId]
    if (!slot) return json({ ok: false, status: 0, ms: 0, sample: 'This slot is not configured yet.' }, 400)
    const endpoint = body.target === 'backup' ? slot.backup : slot.endpoint
    if (!endpoint) return json({ ok: false, status: 0, ms: 0, sample: 'No backup endpoint saved.' }, 400)
    const primary = await testEndpoint(endpoint)
    if (primary.ok || body.target === 'backup' || !slot.backup) return json(primary)
    const failover = await testEndpoint(slot.backup)
    return json({ ...failover, failover: true, primaryStatus: primary.status })
  }
  if (url.pathname === '/api/projects' && req.method === 'GET') {
    return json({
      root: PROJECTS_ROOT,
      projects: await listCloudProjects(),
      github: { connected: Boolean(config.github?.token) },
    })
  }
  if (url.pathname === '/api/projects' && req.method === 'POST') {
    const body = (await req.json().catch(() => ({}))) as {
      kind?: 'local' | 'cloud'
      fullName?: string
      cloneUrl?: string
      branch?: string
      name?: string
      private?: boolean
      description?: string
      create?: boolean
    }
    const token = config.github?.token
    if (!token) return json({ error: 'Connect a GitHub token in Providers first.' }, 400)
    if (body.kind === 'local') {
      const path = resolve(String(body.cloneUrl ?? body.fullName ?? ''))
      return json({ error: 'Local projects are opened with the composer folder picker.', path }, 400)
    }
    try {
      await ensureProjectsRoot()
      let repo = {
        fullName: body.fullName ?? '',
        cloneUrl: body.cloneUrl ?? '',
        branch: body.branch,
      }
      if (body.create) {
        const name = String(body.name ?? '').trim()
        if (!name) return json({ error: 'Give the new repository a name.' }, 400)
        const created = await createRepo(token, {
          name, description: body.description, private: body.private !== false,
        })
        repo = { fullName: created.fullName, cloneUrl: created.cloneUrl, branch: created.defaultBranch }
      }
      if (!repo.cloneUrl) {
        repo.cloneUrl = `https://github.com/${repo.fullName}.git`
      }
      const { path, cloned } = await cloneRepo(token, repo, PROJECTS_ROOT)
      return json({ path, cloned, mode: 'cloud', repo: repo.fullName })
    } catch (error) {
      return json({ error: String((error as Error).message ?? error) }, 400)
    }
  }
  if (url.pathname === '/api/github/user' && req.method === 'GET') {
    const token = config.github?.token
    if (!token) return json({ connected: false }, 200)
    try {
      const user = await verifyToken(token)
      return json({ connected: true, ...user })
    } catch (error) {
      return json({ connected: false, error: String((error as Error).message ?? error) })
    }
  }
  if (url.pathname === '/api/github/repos' && req.method === 'GET') {
    const token = config.github?.token
    if (!token) return json({ error: 'No GitHub token saved.' }, 400)
    try {
      return json({ repos: await listRepos(token) })
    } catch (error) {
      return json({ error: String((error as Error).message ?? error) }, 400)
    }
  }
  if (url.pathname === '/api/web/test' && req.method === 'POST') {
    const body = (await req.json().catch(() => ({}))) as { apiKey?: string }
    const web = config.web
    const key = body.apiKey?.trim() || web?.apiKey || ''
    if (!web?.baseUrl) return json({ ok: false, sample: 'No web base URL saved.' }, 400)
    const started = Date.now()
    try {
      const response = await fetch(`${web.baseUrl.replace(/\/+$/, '')}/me`, {
        headers: { ...(key ? { authorization: `Bearer ${key}` } : {}) },
        signal: AbortSignal.timeout(15_000),
      })
      const text = await response.text()
      return json({ ok: response.ok, status: response.status, ms: Date.now() - started, sample: text.slice(0, 400) })
    } catch (error) {
      return json({ ok: false, status: 0, ms: Date.now() - started, sample: String((error as Error).message ?? error) })
    }
  }
  if (url.pathname === '/api/runs' && req.method === 'POST') {
    const body = (await req.json().catch(() => ({}))) as { prompt?: string; cwd?: string }
    return startRun(body)
  }
  if (url.pathname === '/api/runs' && req.method === 'GET') {
    return json({ runs: await runs.list(20) })
  }
  if (url.pathname.startsWith('/api/runs/') && req.method === 'GET') {
    const id = url.pathname.split('/')[3]
    const record = id ? await runs.get(id) : null
    if (!record) return json({ error: 'Run not found' }, 404)
    return json({ summary: record.summary, events: record.events.slice(-600) })
  }
  if (url.pathname.startsWith('/api/runs/') && url.pathname.endsWith('/cancel') && req.method === 'POST') {
    const id = url.pathname.split('/')[3]
    const controller = id ? controllers.get(id) : undefined
    if (!controller) return json({ error: 'Run is not active' }, 404)
    controller.abort()
    return json({ ok: true })
  }
  if (url.pathname === '/api/workspace') {
    const root = resolve(process.env.HARNESS_WORKSPACE_ROOT ?? homedir())
    const target = resolve(url.searchParams.get('path')?.trim() || root)
    const cloudOk = target === PROJECTS_ROOT || target.startsWith(PROJECTS_ROOT + '/')
    if (!cloudOk && target !== root && !target.startsWith(root + '/')) {
      return json({ error: `Path must be inside ${root}` }, 403)
    }
    const entries = existsSync(target)
      ? readdirSync(target, { withFileTypes: true })
          .filter((e) => e.isDirectory() && !e.name.startsWith('.') && e.name !== 'node_modules')
          .map((e) => ({ name: e.name, path: join(target, e.name) }))
          .sort((a, b) => a.name.localeCompare(b.name))
          .slice(0, 100)
      : []
    const atRoot = target === root || target === PROJECTS_ROOT
    return json({
      root,
      current: target,
      parent: atRoot ? null : resolve(target, '..'),
      entries,
      cloudProjects: await listCloudProjects(),
      cloudRoot: PROJECTS_ROOT,
    })
  }
  if (url.pathname === '/api/downloads') return json(downloadCatalogue())
  if (url.pathname === '/healthz') return json({ ok: true, configured: configuredSlots(config) })
  return json({ error: 'not found' }, 404)
}

async function serveStatic(url: URL): Promise<Response> {
  if (url.pathname === '/downloads/anneal-cli.zip' || url.pathname === '/downloads/anneal-cli.tar.gz') {
    const bundle = await buildPortableBundle()
    if (!existsSync(bundle)) return new Response('Portable bundle unavailable', { status: 404 })
    return fileResponse(bundle, {
      'content-type': extname(bundle) === '.zip' ? 'application/zip' : 'application/gzip',
      'content-disposition': `attachment; filename="${bundle.split('/').pop()}"`,
    })
  }
  const safe = resolve(PUBLIC_DIR, '.' + (url.pathname === '/' ? '/index.html' : url.pathname))
  if (!safe.startsWith(PUBLIC_DIR) || !existsSync(safe) || statSync(safe).isDirectory()) {
    return new Response('Not found', { status: 404 })
  }
  return fileResponse(safe, {
    'content-type': MIME[extname(safe)] ?? 'application/octet-stream',
    'cache-control': PUBLIC_CACHE,
  })
}

/** Read a file into a Response body. Works identically on Bun and Node. */
function fileResponse(path: string, headers: Record<string, string>): Response {
  return new Response(readFileSync(path), { headers })
}

config = normalizeConfig(await store.read())

async function handle(req: Request): Promise<Response> {
  const url = new URL(req.url)
  try {
    if (url.pathname.startsWith('/api/')) return await handleApi(req, url)
    return await serveStatic(url)
  } catch (error) {
    console.error(error)
    return json({ error: String((error as Error).message ?? error) }, 500)
  }
}

const bun = (globalThis as { Bun?: { serve(opts: unknown): { port: number } } }).Bun
let listeningPort = PORT

if (bun) {
  const server = bun.serve({ port: PORT, hostname: '0.0.0.0', idleTimeout: 60, fetch: handle })
  listeningPort = server.port
} else {
  // Node (bot-hosting, Render, Fly, a plain VPS): bridge node:http to fetch.
  const { createServer } = await import('node:http')
  const server = createServer(async (req, res) => {
    try {
      const chunks: Buffer[] = []
      for await (const chunk of req) chunks.push(chunk as Buffer)
      const hasBody = req.method !== 'GET' && req.method !== 'HEAD'
      const request = new Request(`http://${req.headers.host ?? 'localhost'}${req.url ?? '/'}`, {
        method: req.method,
        headers: req.headers as Record<string, string>,
        body: hasBody && chunks.length ? Buffer.concat(chunks) : undefined,
      })
      const response = await handle(request)
      res.statusCode = response.status
      response.headers.forEach((value, key) => res.setHeader(key, value))
      res.end(Buffer.from(await response.arrayBuffer()))
    } catch (error) {
      console.error(error)
      res.statusCode = 500
      res.end('Internal error')
    }
  })
  await new Promise<void>((done) => server.listen(PORT, '0.0.0.0', done))
  listeningPort = PORT
  process.on('SIGTERM', () => {
    server.close(() => process.exit(0))
    setTimeout(() => process.exit(0), 4000).unref()
  })
  process.on('SIGINT', () => process.exit(0))
}

console.log(`anneal listening on http://0.0.0.0:${listeningPort}`)
console.log(`storage: ${stores.kind} (${DATA_DIR})`)
console.log(`slot 1 configured: ${configuredSlots(config).includes('architect-builder')}`)
