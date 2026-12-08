/**
 * Shared vocabulary for the five-slot harness.
 *
 * A slot is a role, not a connection: the same endpoint may serve several
 * slots. Slot 1 is the only required one, and every optional slot falls back
 * to it, so a single API key is a complete setup.
 */

export const SLOT_IDS = [
  'architect-builder',
  'file-picker',
  'parallel-builder',
  'gap-hunter',
  'fast-fixer',
] as const

export type SlotId = (typeof SLOT_IDS)[number]

export type ReasoningEffort = 'none' | 'low' | 'medium' | 'high'

/** One OpenAI-compatible endpoint. Blank keys are allowed for local proxies. */
export type EndpointConfig = {
  baseUrl: string
  apiKey: string
  model: string
  /** `null` means omit the field entirely (SubQ Savant and similar). */
  temperature: number | null
  reasoningEffort: ReasoningEffort
}

export type SlotConfig = {
  endpoint: EndpointConfig
  /** Tried on 429/5xx instead of failing the run. */
  backup?: EndpointConfig | null
}

export type HarnessSettings = {
  /** Outgoing request ceiling in megabytes. Token Harbor free tier is 3.8. */
  maxPayloadMb: number
  /** Patches attempted per failing check before the run reports the failure. */
  maxRetries: number
  /** Whole-run wall clock budget. */
  timeBudgetMinutes: number
  /** Model turns per stage. */
  maxSteps: number
  /** Commands that decide "verified", e.g. `bun run typecheck`. */
  verifyCommands: string[]
  /** Run a fresh-context Slot 1 audit when no gap-hunter is connected. */
  freshContextAuditWithoutSlot4: boolean
  /** Allow the shell tool to execute commands in the project directory. */
  allowCommands: boolean
  /** Auto-detect a package.json `typecheck` script as a check. */
  autoDetectChecks: boolean
}

/** Optional outbound web access, e.g. the Obscura worker (fetch/search/detail). */
export type WebConfig = {
  enabled: boolean
  baseUrl: string
  apiKey: string
}

/** A GitHub personal access token, used only server-side for repos and pushes. */
export type GitHubConfig = {
  token: string
}

export type HarnessConfig = {
  version: 1
  slots: Partial<Record<SlotId, SlotConfig>>
  settings: HarnessSettings
  web?: WebConfig
  github?: GitHubConfig
}

/** What the UI receives: keys are never echoed back. */
export type PublicEndpoint = Omit<EndpointConfig, 'apiKey'> & {
  hasApiKey: boolean
  apiKeyHint: string
}

export type PublicSlotConfig = {
  endpoint: PublicEndpoint
  backup?: PublicEndpoint | null
}

export type PublicWebConfig = {
  enabled: boolean
  baseUrl: string
  hasApiKey: boolean
  apiKeyHint: string
}

export type PublicHarnessConfig = {
  version: 1
  slots: Partial<Record<SlotId, PublicSlotConfig>>
  settings: HarnessSettings
  web: PublicWebConfig
  github: { connected: boolean; tokenHint: string }
}

export type StageId = 'map' | 'build' | 'audit' | 'verify'

export type RunStatus = 'queued' | 'running' | 'passed' | 'failed' | 'cancelled'

export type RunEvent =
  | { type: 'stage'; stage: StageId; status: 'started' | 'done' | 'skipped'; note?: string; at: number }
  | { type: 'slot'; slot: SlotId; action: 'primary' | 'fallback-slot1' | 'failover-endpoint'; note?: string; at: number }
  | { type: 'assistant'; slot: SlotId; text: string; at: number }
  | { type: 'tool'; slot: SlotId; name: string; detail: string; at: number }
  | { type: 'check'; name: string; passed: boolean; output: string; at: number }
  | { type: 'log'; level: 'info' | 'warn' | 'error'; message: string; at: number }
  | { type: 'done'; status: RunStatus; summary: string; changedFiles: string[]; durationMs: number; at: number }

export type RunSummary = {
  id: string
  prompt: string
  cwd: string
  status: RunStatus
  stage: StageId
  createdAt: number
  finishedAt?: number
  changedFiles: string[]
  summary?: string
  error?: string
  /** Cloud projects live under the projects root and can push after a run. */
  mode?: 'local' | 'cloud'
  remote?: string
}

export type CheckResult = { name: string; command: string; passed: boolean; output: string }

export type ChatMessage =
  | { role: 'system' | 'user'; content: string }
  | {
      role: 'assistant'
      content: string | null
      tool_calls?: ToolCall[]
    }
  | { role: 'tool'; tool_call_id: string; content: string }

export type ToolCall = {
  id: string
  type: 'function'
  function: { name: string; arguments: string }
}

export type WebAccess = { baseUrl: string; apiKey: string }

export type ToolSpec = {
  name: string
  description: string
  parameters: Record<string, unknown>
}

export type ToolOutcome = { ok: boolean; output: string }

/** Swap this for Postgres/SQLite without touching routes or the UI. */
export interface StorageAdapter {
  readConfig(): Promise<HarnessConfig | null>
  writeConfig(config: HarnessConfig): Promise<void>
  createRun(summary: RunSummary): Promise<void>
  updateRun(id: string, patch: Partial<RunSummary>): Promise<void>
  listRuns(limit?: number): Promise<RunSummary[]>
  getRun(id: string): Promise<RunSummary | null>
  appendEvent(id: string, event: RunEvent): Promise<void>
  getEvents(id: string): Promise<RunEvent[]>
}
