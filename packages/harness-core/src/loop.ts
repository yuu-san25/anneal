/**
 * The staged run loop.
 *
 *   Map        → file-picker (or slot 1) ranks the files that matter.
 *   Build      → architect-builder plans, parallel-builder implements when
 *                connected; otherwise slot 1 does both.
 *   Audit      → gap-hunter sees only the request, the diff and check output.
 *   Verify     → checks run, fast-fixer patches failures, max 3 rounds.
 *
 * The whole run is bounded by the time budget and by per-stage step counts,
 * so a bad model cannot spiral into a multi-hour loop.
 */
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'

import { hasSlot, validateConfig, webAccess } from './config'
import { HarnessError, callSlot } from './router'
import {
  detectChecks,
  executeTool,
  runCheckCommand,
  toolSpecsFor,
  EDIT_TOOL_NAMES,
  READ_ONLY_TOOL_NAMES,
  WEB_TOOL_NAMES,
} from './tools'
import * as prompts from './prompts'
import type { CheckOutcome } from './tools'
import type {
  ChatMessage, HarnessConfig, RunEvent, RunStatus, SlotId, StageId, ToolCall,
} from './types'

export type HarnessRunOptions = {
  config: HarnessConfig
  cwd: string
  prompt: string
  signal?: AbortSignal
  onEvent: (event: RunEvent) => void
  /** Overrides the config's per-stage turn budget; used by tests. */
  maxSteps?: number
}

export type HarnessRunResult = {
  status: RunStatus
  summary: string
  changedFiles: string[]
  checks: CheckOutcome[]
  stages: StageId[]
}

const MAX_AUDIT_FIX_ROUNDS = 2
const MAX_DIFF_CHARS = 60_000

export async function runHarness(options: HarnessRunOptions): Promise<HarnessRunResult> {
  const { config, cwd, prompt, signal, onEvent } = options
  const now = () => Date.now()
  const startedAt = now()
  const deadline = startedAt + config.settings.timeBudgetMinutes * 60_000
  const maxSteps = options.maxSteps ?? config.settings.maxSteps
  const changedFiles = new Set<string>()
  const web = webAccess(config)
  const context = {
    cwd,
    allowCommands: config.settings.allowCommands,
    changedFiles,
    signal,
    web,
  }
  /** Web tools are appended only when the user connected web access. */
  const withWeb = (names: readonly string[]) => (web ? [...names, ...WEB_TOOL_NAMES] : names)
  const stages: StageId[] = []
  const emit = (event: RunEvent) => onEvent(event)
  const log = (level: 'info' | 'warn' | 'error', message: string) =>
    emit({ type: 'log', level, message, at: now() })
  const stage = (id: StageId, status: 'started' | 'done' | 'skipped', note?: string) => {
    if (status === 'started' && !stages.includes(id)) stages.push(id)
    emit({ type: 'stage', stage: id, status, note, at: now() })
  }

  const remainingMs = () => deadline - now()
  const outOfTime = () => remainingMs() <= 0
  const budgetNote = () =>
    `Stopped at the ${config.settings.timeBudgetMinutes}-minute budget. The work so far is on disk; rerun to continue.`

  const errors = validateConfig(config)
  if (errors.length) {
    stage('build', 'skipped', errors[0])
    emit({ type: 'done', status: 'failed', summary: errors[0], changedFiles: [], durationMs: 0, at: now() })
    return { status: 'failed', summary: errors[0], changedFiles: [], checks: [], stages }
  }

  log(
    'info',
    `Slots connected: ${['architect-builder', 'file-picker', 'parallel-builder', 'gap-hunter', 'fast-fixer']
      .filter((id) => hasSlot(config, id as SlotId))
      .join(', ')}.`,
  )

  // ── Stage 1: map ────────────────────────────────────────────────────────────
  let repoMap = ''
  stage('map', 'started')
  const overview = await projectOverview(cwd)
  try {
    const mapped = await toolAgent({
      config, slot: 'file-picker', signal, deadline,
      system: prompts.mapSystemPrompt(),
      task: `# Project snapshot\n\n${overview}\n\n# Task\n\n${prompt}\n\nFind the relevant files and report them.`,
      toolNames: withWeb(READ_ONLY_TOOL_NAMES),
      context, maxSteps: Math.min(4, maxSteps), onEvent,
    })
    repoMap = mapped.text.trim()
    stage('map', 'done', repoMap ? undefined : 'The mapper returned no notes.')
  } catch (error) {
    if (signal?.aborted) return abortResult(changedFiles, stages, emit, now, startedAt)
    const message = (error as Error).message
    stage('map', 'done', `Mapper unavailable, continuing without a map: ${message}`)
    log('warn', `File mapping was skipped: ${message}`)
  }
  if (outOfTime()) return finish('failed', budgetNote())

  // ── Stage 2: architect + build ──────────────────────────────────────────────
  stage('build', 'started')
  let plan = ''
  if (hasSlot(config, 'parallel-builder')) {
    try {
      log('info', 'Architect plans; parallel-builder implements.')
      const planned = await callSlot(config, 'architect-builder', {
        messages: [
          { role: 'system', content: prompts.planSystemPrompt() },
          { role: 'user', content: `# Task\n\n${prompt}\n\n# Repository map\n\n${repoMap || overview}` },
        ],
        maxTokens: 1_200,
        signal,
      })
      plan = planned.content.trim()
      emit({ type: 'assistant', slot: 'architect-builder', text: plan.slice(0, 4_000), at: now() })
    } catch (error) {
      if (signal?.aborted) return abortResult(changedFiles, stages, emit, now, startedAt)
      log('warn', `The planning call failed; parallel-builder will work from the map. ${(error as Error).message}`)
    }
  }
  const builderSlot: SlotId = hasSlot(config, 'parallel-builder') ? 'parallel-builder' : 'architect-builder'
  try {
    await toolAgent({
      config, slot: builderSlot, signal, deadline,
      system: prompts.buildSystemPrompt(),
      task: prompts.buildTaskPrompt({ prompt, map: repoMap, plan, changedFiles: [] }),
      toolNames: withWeb(config.settings.allowCommands ? EDIT_TOOL_NAMES : EDIT_TOOL_NAMES.filter((n) => n !== 'run_terminal_command')),
      context, maxSteps, onEvent,
    })
    stage('build', 'done')
  } catch (error) {
    if (signal?.aborted) return abortResult(changedFiles, stages, emit, now, startedAt)
    stage('build', 'done', (error as Error).message)
    const summary = `The build stage failed: ${(error as Error).message}`
    return finish('failed', summary)
  }
  if (outOfTime()) return finish('failed', budgetNote())

  // ── Checks: the evidence the audit reads ────────────────────────────────────
  const checkCommands = await resolveChecks(config, cwd)
  let checks = checkCommands.length ? await runChecks(cwd, checkCommands, emit, now, signal) : []
  if (!checkCommands.length) log('warn', 'No checks were configured or detected; verification is limited to the audit.')

  // ── Stage 3: fresh-context audit ────────────────────────────────────────────
  const auditEnabled = hasSlot(config, 'gap-hunter') || config.settings.freshContextAuditWithoutSlot4
  let gaps = ''
  if (auditEnabled) {
    stage('audit', 'started')
    const diff = await collectDiff(cwd, changedFiles)
    try {
      const audited = await callSlot(config, 'gap-hunter', {
        messages: [
          { role: 'system', content: prompts.auditSystemPrompt() },
          { role: 'user', content: prompts.auditTaskPrompt({ prompt, diff, checks }) },
        ],
        maxTokens: 1_500,
        signal,
      })
      const text = audited.content.trim()
      gaps = /^NO GAPS\b/i.test(text) ? '' : text
      emit({ type: 'assistant', slot: 'gap-hunter', text: text.slice(0, 4_000), at: now() })
      stage('audit', 'done', gaps ? 'Open gaps found.' : 'No gaps reported.')
      if (gaps) {
        log('info', `Gap hunter returned ${countItems(gaps)} item(s) for the builder to patch.`)
        const fixerSlot: SlotId = hasSlot(config, 'fast-fixer')
          ? 'fast-fixer'
          : hasSlot(config, 'parallel-builder')
            ? 'parallel-builder'
            : 'architect-builder'
        for (let round = 1; round <= MAX_AUDIT_FIX_ROUNDS && gaps; round++) {
          if (outOfTime()) break
          const patched = await toolAgent({
            config, slot: fixerSlot, signal, deadline,
            system: prompts.fixSystemPrompt(),
            task: prompts.fixTaskPrompt({ prompt, failures: [], gaps, attempt: round, maxAttempts: MAX_AUDIT_FIX_ROUNDS }),
            toolNames: withWeb(config.settings.allowCommands ? EDIT_TOOL_NAMES : EDIT_TOOL_NAMES.filter((n) => n !== 'run_terminal_command')),
            context, maxSteps: Math.min(12, maxSteps), onEvent,
          })
          if (patched.finalText) emit({ type: 'assistant', slot: fixerSlot, text: patched.finalText.slice(0, 2_000), at: now() })
          // A second audit round only repeats if the first patch left work.
          if (round < MAX_AUDIT_FIX_ROUNDS) {
            const reaudit = await callSlot(config, 'gap-hunter', {
              messages: [
                { role: 'system', content: prompts.auditSystemPrompt() },
                {
                  role: 'user',
                  content: prompts.auditTaskPrompt({
                    prompt,
                    diff: await collectDiff(cwd, changedFiles),
                    checks: await runChecks(cwd, checkCommands, () => {}, now, signal),
                  }),
                },
              ],
              maxTokens: 1_200,
              signal,
            })
            const text = reaudit.content.trim()
            gaps = /^NO GAPS\b/i.test(text) ? '' : text
          } else {
            gaps = ''
          }
        }
        if (gaps) log('warn', `Gap fixes reached their ${MAX_AUDIT_FIX_ROUNDS}-round cap; ${countItems(gaps)} item(s) may remain.`)
      }
    } catch (error) {
      if (signal?.aborted) return abortResult(changedFiles, stages, emit, now, startedAt)
      stage('audit', 'done', `Audit unavailable: ${(error as Error).message}`)
      log('warn', `The audit stage was skipped: ${(error as Error).message}`)
    }
  } else {
    stage('audit', 'skipped', 'No gap-hunter connected and the fresh-context audit is off.')
  }

  // ── Stage 4: verify & patch ─────────────────────────────────────────────────
  stage('verify', 'started')
  if (checkCommands.length) {
    checks = await runChecks(cwd, checkCommands, emit, now, signal)
    let round = 0
    while (checks.some((c) => !c.passed) && round < config.settings.maxRetries) {
      if (outOfTime()) break
      round++
      const failing = checks.filter((c) => !c.passed)
      log('info', `Repair attempt ${round} of ${config.settings.maxRetries}: ${failing.map((c) => c.command).join(', ')}`)
      const fixerSlot: SlotId = hasSlot(config, 'fast-fixer')
        ? 'fast-fixer'
        : hasSlot(config, 'parallel-builder')
          ? 'parallel-builder'
          : 'architect-builder'
      try {
        const patched = await toolAgent({
          config, slot: fixerSlot, signal, deadline,
          system: prompts.fixSystemPrompt(),
          task: prompts.fixTaskPrompt({
            prompt, failures: failing, attempt: round, maxAttempts: config.settings.maxRetries,
          }),
          toolNames: withWeb(config.settings.allowCommands ? EDIT_TOOL_NAMES : EDIT_TOOL_NAMES.filter((n) => n !== 'run_terminal_command')),
          context, maxSteps: Math.min(14, maxSteps), onEvent,
        })
        if (patched.finalText) emit({ type: 'assistant', slot: fixerSlot, text: patched.finalText.slice(0, 2_000), at: now() })
      } catch (error) {
        if (signal?.aborted) return abortResult(changedFiles, stages, emit, now, startedAt)
        log('error', `Repair attempt ${round} failed: ${(error as Error).message}`)
        break
      }
      checks = await runChecks(cwd, checkCommands, emit, now, signal)
    }
    if (checks.some((c) => !c.passed)) {
      log('warn', `Repairs stopped after the ${config.settings.maxRetries}-attempt cap. Remaining failures are reported, not hidden.`)
    }
    stage('verify', 'done')
  } else {
    stage('verify', 'done', 'No checks configured; nothing to run.')
  }

  const failing = checks.filter((c) => !c.passed)
  const passed = checks.length > 0 ? failing.length === 0 : changedFiles.size > 0
  const summary = passed
    ? `Done. ${changedFiles.size} file${changedFiles.size === 1 ? '' : 's'} changed${checks.length ? `, ${checks.length} check${checks.length === 1 ? '' : 's'} passing` : ''}.`
    : failing.length
      ? `Finished with ${failing.length} failing check(s): ${failing.map((c) => c.command).join(', ')}.`
      : 'The run finished without changing files. Check the task wording or connect a stronger slot 1 model.'
  return finish(passed ? 'passed' : 'failed', summary)

  async function finish(status: RunStatus, summary: string): Promise<HarnessRunResult> {
    const paused = status === 'failed' && outOfTime()
    const finalStatus: RunStatus = paused ? 'failed' : status
    emit({
      type: 'done',
      status: finalStatus,
      summary,
      changedFiles: [...changedFiles],
      durationMs: now() - startedAt,
      at: now(),
    })
    return { status: finalStatus, summary, changedFiles: [...changedFiles], checks, stages }
  }

  function abortResult(
    files: Set<string>,
    doneStages: StageId[],
    send: (event: RunEvent) => void,
    clock: () => number,
    start: number,
  ): HarnessRunResult {
    const summary = 'Run cancelled.'
    send({ type: 'done', status: 'cancelled', summary, changedFiles: [...files], durationMs: clock() - start, at: clock() })
    return { status: 'cancelled', summary, changedFiles: [...files], checks: [], stages: doneStages }
  }
}

// ── Tool-calling turns ────────────────────────────────────────────────────────

async function toolAgent(args: {
  config: HarnessConfig
  slot: SlotId
  system: string
  task: string
  toolNames: readonly string[]
  context: { cwd: string; allowCommands: boolean; changedFiles: Set<string>; signal?: AbortSignal }
  maxSteps: number
  deadline: number
  signal?: AbortSignal
  onEvent: (event: RunEvent) => void
}): Promise<{ text: string; finalText: string; steps: number }> {
  const { config, slot, system, task, toolNames, context, maxSteps, deadline, signal, onEvent } = args
  const messages: ChatMessage[] = [
    { role: 'system', content: system },
    { role: 'user', content: task },
  ]
  const tools = toolSpecsFor(toolNames)
  const at = () => Date.now()
  let lastText = ''
  let announcedFallback = false

  for (let step = 1; step <= maxSteps; step++) {
    if (signal?.aborted) throw new HarnessError('Run cancelled.')
    if (Date.now() > deadline) {
      onEvent({ type: 'log', level: 'warn', message: 'Time budget reached inside a stage.', at: at() })
      break
    }
    const answer = await callSlot(config, slot, {
      messages,
      tools,
      signal,
      onAttempt: (info) => {
        if (info.endpoint === 'backup') {
          onEvent({
            type: 'slot', slot, action: 'failover-endpoint',
            note: 'Primary returned an error; retrying on the backup endpoint.', at: at(),
          })
        }
        if (info.slot !== slot && !announcedFallback) {
          announcedFallback = true
          onEvent({ type: 'slot', slot, action: 'fallback-slot1', note: 'Slot is empty; slot 1 is handling this stage.', at: at() })
        }
      },
    })
    if (answer.content.trim()) {
      lastText = answer.content.trim()
      onEvent({ type: 'assistant', slot, text: lastText.slice(0, 4_000), at: at() })
    }

    if (!answer.toolCalls.length) break

    messages.push({ role: 'assistant', content: answer.content || null, tool_calls: answer.toolCalls })
    const outcomes = await Promise.all(
      answer.toolCalls.map(async (call: ToolCall) => {
        onEvent({
          type: 'tool', slot, name: call.function.name,
          detail: summarizeArgs(call.function.arguments), at: at(),
        })
        const outcome = await executeTool(context, call.function.name, call.function.arguments)
        return { call, outcome }
      }),
    )
    for (const { call, outcome } of outcomes) {
      messages.push({ role: 'tool', tool_call_id: call.id, content: outcome.output })
      if (!outcome.ok) {
        onEvent({ type: 'log', level: 'warn', message: `${call.function.name}: ${outcome.output.split('\n')[0].slice(0, 240)}`, at: at() })
      }
    }
    if (step === maxSteps) {
      onEvent({
        type: 'log', level: 'warn',
        message: `Stage step budget (${maxSteps}) reached; stopping this stage.`, at: at(),
      })
    }
  }
  return { text: lastText, finalText: lastText, steps: messages.length }
}

function summarizeArgs(raw: string): string {
  try {
    const parsed = JSON.parse(raw)
    if (parsed?.command) return String(parsed.command).slice(0, 200)
    if (parsed?.paths) return `read ${(parsed.paths as string[]).slice(0, 6).join(', ')}${parsed.paths.length > 6 ? `, +${parsed.paths.length - 6}` : ''}`
    if (parsed?.path) return `${parsed.path}${parsed.pattern ? ` · /${parsed.pattern}/` : ''}`
    if (parsed?.pattern) return `/${parsed.pattern}/`
    return raw.slice(0, 120)
  } catch {
    return raw.slice(0, 120)
  }
}

// ── Project evidence ─────────────────────────────────────────────────────────

async function projectOverview(cwd: string): Promise<string> {
  const entries = await readdir(cwd, { withFileTypes: true }).catch(() => [])
  const listing = entries
    .filter((e) => !['node_modules', '.git', '.harness', 'dist'].includes(e.name))
    .slice(0, 80)
    .map((e) => (e.isDirectory() ? `${e.name}/` : e.name))
    .join('\n')
  const pkg = await readFile(join(cwd, 'package.json'), 'utf8').catch(() => '')
  return [`Top level:\n${listing || '(empty directory)'}`, pkg ? `package.json:\n${pkg.slice(0, 2_000)}` : '']
    .filter(Boolean)
    .join('\n\n')
}

async function collectDiff(cwd: string, changedFiles: Set<string>): Promise<string> {
  const parts: string[] = []
  try {
    const { execFile } = await import('node:child_process')
    const { promisify } = await import('node:util')
    const run = promisify(execFile)
    const status = await run('git', ['status', '--porcelain'], { cwd, timeout: 10_000 })
    const list = status.stdout.trim()
    if (!list) return ''
    parts.push(`git status:\n${list}`)
    const diff = await run('git', ['diff', '--no-color', '--', '.'], { cwd, timeout: 20_000, maxBuffer: 4 * 1024 * 1024 })
    if (diff.stdout.trim()) parts.push(diff.stdout)
    // Untracked files never appear in `git diff`; include the ones this run wrote.
    const untracked = list
      .split('\n')
      .filter((line) => line.startsWith('??'))
      .map((line) => line.slice(3).trim())
    for (const path of untracked) {
      if (parts.join('\n').length > MAX_DIFF_CHARS) break
      const content = await readFile(join(cwd, path), 'utf8').catch(() => null)
      if (content !== null) parts.push(`--- new file: ${path} ---\n${content.slice(0, 12_000)}`)
    }
  } catch {
    // Not a git repository: reconstruct from the files the tools touched.
    for (const path of changedFiles) {
      const content = await readFile(join(cwd, path), 'utf8').catch(() => null)
      if (content !== null) parts.push(`--- ${path} ---\n${content.slice(0, 12_000)}`)
    }
  }
  const joined = parts.join('\n\n')
  return joined.length > MAX_DIFF_CHARS ? `${joined.slice(0, MAX_DIFF_CHARS)}\n… diff truncated …` : joined
}

async function resolveChecks(config: HarnessConfig, cwd: string): Promise<string[]> {
  if (config.settings.verifyCommands.length) return config.settings.verifyCommands
  if (!config.settings.autoDetectChecks) return []
  return detectChecks(cwd)
}

async function runChecks(
  cwd: string,
  commands: string[],
  emit: (event: RunEvent) => void,
  now: () => number,
  signal?: AbortSignal,
): Promise<CheckOutcome[]> {
  const results: CheckOutcome[] = []
  for (const command of commands.slice(0, 4)) {
    emit({ type: 'log', level: 'info', message: `Running check: ${command}`, at: now() })
    const outcome = await runCheckCommand(cwd, command, signal)
    results.push(outcome)
    emit({ type: 'check', name: outcome.name, passed: outcome.passed, output: outcome.output.slice(0, 4_000), at: now() })
  }
  return results
}

const countItems = (text: string) => (text.match(/^\s*\d+[.)]/gm) ?? []).length || 1
