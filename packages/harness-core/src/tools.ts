/**
 * Tools the agent acts with. Every path is confined to the run's working
 * directory, and every output is bounded before it can reach a model.
 */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { readdir, readFile, writeFile, mkdir, stat } from 'node:fs/promises'
import { dirname, join, relative, resolve, sep } from 'node:path'

import { isRedundantFile, truncateLog } from './guard'
import type { ToolOutcome, ToolSpec } from './types'

const runExec = promisify(execFile)

const SKIP_DIRS = new Set(['.git', 'node_modules', 'dist', 'build', '.next', '.harness', '.cache', 'coverage'])
const MAX_FILE_BYTES = 400_000
const MAX_TOOL_BYTES = 60_000

export const READ_ONLY_TOOL_NAMES = ['read_files', 'list_directory', 'code_search'] as const
export const EDIT_TOOL_NAMES = ['read_files', 'list_directory', 'code_search', 'write_file', 'str_replace'] as const

export const TOOL_SPECS: Record<string, ToolSpec> = {
  read_files: {
    name: 'read_files',
    description:
      'Read several files in one call. Batch every file you expect to need, often 5 to 15, instead of one per turn.',
    parameters: {
      type: 'object',
      properties: {
        paths: { type: 'array', items: { type: 'string' }, description: 'Project-relative paths' },
        start_line: { type: 'number', description: 'Optional 1-based first line' },
        end_line: { type: 'number', description: 'Optional 1-based last line' },
      },
      required: ['paths'],
    },
  },
  list_directory: {
    name: 'list_directory',
    description: 'List a directory. Directories end in /.',
    parameters: {
      type: 'object',
      properties: { path: { type: 'string', description: 'Project-relative directory, default .' } },
      required: [],
    },
  },
  code_search: {
    name: 'code_search',
    description:
      'Regex search across project text files. Batch independent searches into one call by separating patterns with |.',
    parameters: {
      type: 'object',
      properties: {
        pattern: { type: 'string' },
        glob: { type: 'string', description: 'Optional substring filter for paths, e.g. .tsx' },
        max_results: { type: 'number' },
      },
      required: ['pattern'],
    },
  },
  write_file: {
    name: 'write_file',
    description: 'Create or fully overwrite a file. Parent directories are created.',
    parameters: {
      type: 'object',
      properties: { path: { type: 'string' }, content: { type: 'string' } },
      required: ['path', 'content'],
    },
  },
  str_replace: {
    name: 'str_replace',
    description:
      'Replace one exact string in a file. old_string must appear exactly once; read the file first.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string' },
        old_string: { type: 'string' },
        new_string: { type: 'string' },
      },
      required: ['path', 'old_string', 'new_string'],
    },
  },
  run_terminal_command: {
    name: 'run_terminal_command',
    description:
      'Run one shell command in the project root and return its output and exit code. Batch checks into one command.',
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string' },
        timeout_ms: { type: 'number', description: 'Default 120000' },
      },
      required: ['command'],
    },
  },
}

export function toolSpecsFor(names: readonly string[]): ToolSpec[] {
  return names.map((name) => TOOL_SPECS[name]).filter(Boolean)
}

export type ToolContext = {
  cwd: string
  allowCommands: boolean
  changedFiles: Set<string>
  signal?: AbortSignal
}

const clip = (text: string) =>
  text.length <= MAX_TOOL_BYTES
    ? text
    : `${text.slice(0, MAX_TOOL_BYTES / 2)}\n… output truncated …\n${text.slice(-MAX_TOOL_BYTES / 2)}`

function safePath(cwd: string, candidate: string): string {
  const absolute = resolve(cwd, candidate)
  const root = resolve(cwd)
  if (absolute !== root && !absolute.startsWith(root + sep)) {
    throw new Error(`Path "${candidate}" is outside the project directory.`)
  }
  return absolute
}

async function walkFiles(root: string, filter?: string, limit = 4_000): Promise<string[]> {
  const found: string[] = []
  async function visit(dir: string) {
    if (found.length >= limit) return
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (found.length >= limit) return
      const full = join(dir, entry.name)
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue
        await visit(full)
      } else if (entry.isFile()) {
        const rel = relative(root, full)
        if (filter && !rel.includes(filter)) continue
        if (isRedundantFile(rel)) continue
        found.push(rel)
      }
    }
  }
  await visit(root)
  return found
}

async function readOne(cwd: string, path: string, start?: number, end?: number): Promise<string> {
  const absolute = safePath(cwd, path)
  const info = await stat(absolute).catch(() => null)
  if (!info?.isFile()) return `--- ${path} ---\n(file not found)`
  if (info.size > MAX_FILE_BYTES) return `--- ${path} ---\n(file is ${Math.round(info.size / 1024)} KB; open a specific range instead)`
  const text = await readFile(absolute, 'utf8').catch(() => '(binary or unreadable file)')
  if (start || end) {
    const lines = text.split('\n')
    const from = Math.max(1, start ?? 1)
    const to = Math.min(lines.length, end ?? lines.length)
    return `--- ${path} (lines ${from}-${to} of ${lines.length}) ---\n${lines.slice(from - 1, to).join('\n')}`
  }
  return `--- ${path} ---\n${text}`
}

export async function executeTool(
  context: ToolContext,
  name: string,
  rawArgs: string,
): Promise<ToolOutcome & { changed?: string }> {
  let args: Record<string, any>
  try {
    args = rawArgs?.trim() ? JSON.parse(rawArgs) : {}
  } catch {
    return { ok: false, output: `Arguments were not valid JSON: ${rawArgs.slice(0, 300)}` }
  }

  try {
    switch (name) {
      case 'read_files': {
        const paths: string[] = Array.isArray(args.paths) ? args.paths : [args.paths].filter(Boolean)
        if (!paths.length) return { ok: false, output: 'read_files needs a paths array.' }
        const chunks = await Promise.all(
          paths.slice(0, 20).map((p) => readOne(context.cwd, String(p), args.start_line, args.end_line)),
        )
        return { ok: true, output: clip(chunks.join('\n\n')) }
      }
      case 'list_directory': {
        const target = safePath(context.cwd, String(args.path ?? '.'))
        const entries = await readdir(target, { withFileTypes: true }).catch(() => null)
        if (!entries) return { ok: false, output: `Directory not found: ${args.path ?? '.'}` }
        const lines = entries
          .filter((e) => !SKIP_DIRS.has(e.name))
          .sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name))
          .map((e) => (e.isDirectory() ? `${e.name}/` : e.name))
        return { ok: true, output: clip(lines.join('\n') || '(empty directory)') }
      }
      case 'code_search': {
        const pattern = String(args.pattern ?? '')
        if (!pattern) return { ok: false, output: 'code_search needs a pattern.' }
        let regex: RegExp
        try {
          regex = new RegExp(pattern, 'i')
        } catch {
          return { ok: false, output: `Invalid regular expression: ${pattern}` }
        }
        const max = Math.min(Number(args.max_results ?? 80), 300)
        const files = await walkFiles(context.cwd, args.glob ? String(args.glob) : undefined)
        const hits: string[] = []
        for (const rel of files) {
          if (hits.length >= max) break
          const absolute = join(context.cwd, rel)
          const info = await stat(absolute).catch(() => null)
          if (!info || info.size > 200_000) continue
          const text = await readFile(absolute, 'utf8').catch(() => '')
          if (!text) continue
          const lines = text.split('\n')
          for (let i = 0; i < lines.length && hits.length < max; i++) {
            if (regex.test(lines[i])) hits.push(`${rel}:${i + 1}: ${lines[i].trim().slice(0, 240)}`)
          }
        }
        return { ok: true, output: clip(hits.join('\n') || `No matches for /${pattern}/ in ${files.length} files.`) }
      }
      case 'write_file': {
        const path = String(args.path ?? '')
        if (!path) return { ok: false, output: 'write_file needs a path.' }
        const absolute = safePath(context.cwd, path)
        await mkdir(dirname(absolute), { recursive: true })
        await writeFile(absolute, String(args.content ?? ''), 'utf8')
        context.changedFiles.add(path)
        return { ok: true, output: `Wrote ${path} (${String(args.content ?? '').split('\n').length} lines).`, changed: path }
      }
      case 'str_replace': {
        const path = String(args.path ?? '')
        const absolute = safePath(context.cwd, path)
        const text = await readFile(absolute, 'utf8').catch(() => null)
        if (text === null) return { ok: false, output: `File not found: ${path}` }
        const oldString = String(args.old_string ?? '')
        if (!oldString) return { ok: false, output: 'str_replace needs old_string.' }
        const count = text.split(oldString).length - 1
        if (count === 0) return { ok: false, output: `old_string was not found in ${path}. Read the file and copy the exact text.` }
        if (count > 1) return { ok: false, output: `old_string appears ${count} times in ${path}; include more surrounding lines to make it unique.` }
        await writeFile(absolute, text.replace(oldString, String(args.new_string ?? '')), 'utf8')
        context.changedFiles.add(path)
        return { ok: true, output: `Patched ${path}.`, changed: path }
      }
      case 'run_terminal_command': {
        if (!context.allowCommands) {
          return { ok: false, output: 'Command execution is disabled for this run (Settings → allow commands).' }
        }
        const command = String(args.command ?? '').trim()
        if (!command) return { ok: false, output: 'run_terminal_command needs a command.' }
        const timeout = Math.min(Math.max(Number(args.timeout_ms ?? 120_000), 1_000), 600_000)
        try {
          const { stdout, stderr } = await runExec('sh', ['-c', command], {
            cwd: context.cwd,
            timeout,
            maxBuffer: 4 * 1024 * 1024,
            env: { ...process.env, CI: '1', FORCE_COLOR: '0', NO_COLOR: '1' },
          })
          const output = [stdout, stderr].filter(Boolean).join('\n')
          return { ok: true, output: clip(`exit 0\n${truncateLog(output) || '(no output)'}`) }
        } catch (error) {
          const err = error as { code?: number; stdout?: string; stderr?: string; killed?: boolean; message?: string }
          const output = [err.stdout, err.stderr].filter(Boolean).join('\n') || err.message || ''
          return {
            ok: false,
            output: clip(`exit ${err.code ?? (err.killed ? 'timeout' : 'error')}\n${truncateLog(output)}`),
          }
        }
      }
      default:
        return { ok: false, output: `Unknown tool "${name}".` }
    }
  } catch (error) {
    return { ok: false, output: `Tool ${name} failed: ${(error as Error).message}` }
  }
}

export type CheckOutcome = { name: string; command: string; passed: boolean; output: string }

/** Runs one verification command; never throws. */
export async function runCheckCommand(
  cwd: string,
  command: string,
  signal?: AbortSignal,
): Promise<CheckOutcome> {
  try {
    const { stdout, stderr } = await runExec('sh', ['-c', command], {
      cwd,
      timeout: 300_000,
      maxBuffer: 8 * 1024 * 1024,
      env: { ...process.env, CI: '1', FORCE_COLOR: '0', NO_COLOR: '1' },
      signal,
    })
    return { name: command, command, passed: true, output: truncateLog([stdout, stderr].filter(Boolean).join('\n').slice(0, 20_000)) }
  } catch (error) {
    const err = error as { code?: number; stdout?: string; stderr?: string; message?: string }
    const output = [err.stdout, err.stderr].filter(Boolean).join('\n') || err.message || ''
    return { name: command, command, passed: false, output: truncateLog(output.slice(0, 20_000)) }
  }
}

/** Package scripts from package.json, bounded to things that look like checks. */
export async function detectChecks(cwd: string): Promise<string[]> {
  const raw = await readFile(join(cwd, 'package.json'), 'utf8').catch(() => null)
  if (!raw) return []
  try {
    const pkg = JSON.parse(raw)
    const scripts = pkg.scripts ?? {}
    const names = Object.keys(scripts).filter((name) => /^(typecheck|test|lint|check|build)$/.test(name))
    return names.slice(0, 3).map((name) => `npm run --silent ${name}`)
  } catch {
    return []
  }
}
