import { SLOT_IDS } from './types'
import type {
  EndpointConfig, GitHubConfig, HarnessConfig, HarnessSettings, PublicHarnessConfig,
  PublicSlotConfig, ReasoningEffort, SlotConfig, SlotId, WebConfig,
} from './types'

export const DEFAULT_SETTINGS: HarnessSettings = {
  maxPayloadMb: 3.8,
  maxRetries: 3,
  timeBudgetMinutes: 40,
  maxSteps: 60,
  verifyCommands: [],
  freshContextAuditWithoutSlot4: true,
  allowCommands: true,
  autoDetectChecks: true,
}

const EFFORTS: ReasoningEffort[] = ['none', 'low', 'medium', 'high']

/** Default outbound web worker: fetch / extract / links / detail / crawl / search / images / request. */
export const DEFAULT_WEB_BASE = 'https://obscura-wasm-worker.syedibraheemshah26.workers.dev'

const DEFAULT_WEB: WebConfig = { enabled: false, baseUrl: DEFAULT_WEB_BASE, apiKey: '' }
const DEFAULT_GITHUB: GitHubConfig = { token: '' }

function endpoint(raw: unknown): EndpointConfig | null {
  if (!raw || typeof raw !== 'object') return null
  const e = raw as Record<string, unknown>
  const baseUrl = typeof e.baseUrl === 'string' ? e.baseUrl.trim() : ''
  const model = typeof e.model === 'string' ? e.model.trim() : ''
  // A slot is "configured" only when it can be called: endpoint plus model.
  if (!baseUrl || !model) return null
  const temperature =
    e.temperature === null || e.temperature === undefined
      ? null
      : Math.min(2, Math.max(0, Number(e.temperature)))
  const reasoningEffort = EFFORTS.includes(e.reasoningEffort as ReasoningEffort)
    ? (e.reasoningEffort as ReasoningEffort)
    : 'none'
  return {
    baseUrl,
    apiKey: typeof e.apiKey === 'string' ? e.apiKey : '',
    model,
    temperature: Number.isFinite(temperature as number) ? temperature : null,
    reasoningEffort,
  }
}

export function normalizeConfig(raw: unknown): HarnessConfig {
  const source = (raw ?? {}) as Record<string, unknown>
  const rawSlots = (source.slots ?? {}) as Record<string, unknown>
  const slots: Partial<Record<SlotId, SlotConfig>> = {}
  for (const id of SLOT_IDS) {
    const slotRaw = rawSlots[id] as Record<string, unknown> | undefined
    if (!slotRaw) continue
    const primary = endpoint(slotRaw.endpoint)
    if (!primary) continue
    const backup = endpoint(slotRaw.backup)
    slots[id] = { endpoint: primary, backup: backup ?? null }
  }
  const settingsRaw = (source.settings ?? {}) as Record<string, unknown>
  const num = (key: keyof HarnessSettings, fallback: number, min: number, max: number) => {
    const value = Number(settingsRaw[key])
    return Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback
  }
  const webRaw = (source.web ?? {}) as Record<string, unknown>
  const web: WebConfig = {
    enabled: webRaw.enabled === true,
    baseUrl:
      typeof webRaw.baseUrl === 'string' && webRaw.baseUrl.trim()
        ? webRaw.baseUrl.trim().replace(/\/+$/, '')
        : DEFAULT_WEB.baseUrl,
    apiKey: typeof webRaw.apiKey === 'string' ? webRaw.apiKey : '',
  }
  const githubRaw = (source.github ?? {}) as Record<string, unknown>
  const github: GitHubConfig = {
    token: typeof githubRaw.token === 'string' ? githubRaw.token : '',
  }
  return {
    version: 1,
    slots,
    web,
    github,
    settings: {
      maxPayloadMb: num('maxPayloadMb', 3.8, 0.5, 100),
      maxRetries: num('maxRetries', 3, 0, 10),
      timeBudgetMinutes: num('timeBudgetMinutes', 40, 5, 240),
      maxSteps: num('maxSteps', 60, 5, 400),
      verifyCommands: Array.isArray(settingsRaw.verifyCommands)
        ? settingsRaw.verifyCommands.filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
        : [],
      freshContextAuditWithoutSlot4: settingsRaw.freshContextAuditWithoutSlot4 !== false,
      allowCommands: settingsRaw.allowCommands !== false,
      autoDetectChecks: settingsRaw.autoDetectChecks !== false,
    },
  }
}

/** Web access is only used when it is switched on and has a base URL. */
export function webAccess(config: HarnessConfig): { baseUrl: string; apiKey: string } | undefined {
  return config.web?.enabled && config.web.baseUrl
    ? { baseUrl: config.web.baseUrl, apiKey: config.web.apiKey }
    : undefined
}

export function hasSlot(config: HarnessConfig, id: SlotId): boolean {
  return Boolean(config.slots[id]?.endpoint)
}

/** Only slot 1 is required; every other slot resolves to it when absent. */
export function resolveSlot(config: HarnessConfig, id: SlotId): { slot: SlotId; fellBack: boolean } {
  if (hasSlot(config, id)) return { slot: id, fellBack: false }
  return { slot: 'architect-builder', fellBack: true }
}

export function configuredSlots(config: HarnessConfig): SlotId[] {
  return SLOT_IDS.filter((id) => hasSlot(config, id))
}

export function validateConfig(config: HarnessConfig): string[] {
  const errors: string[] = []
  const primary = config.slots['architect-builder']?.endpoint
  if (!primary) {
    errors.push('Slot 1 (architect + builder) needs a base URL and a model.')
    return errors
  }
  for (const id of SLOT_IDS) {
    const e = config.slots[id]?.endpoint
    if (e && !/^https?:\/\/|^\/|^https?:\/\/[^\s]+$/.test(e.baseUrl)) {
      errors.push(`${id}: base URL must start with http:// or https://`)
    }
  }
  return errors
}

const hint = (key: string) => (key ? `••••${key.slice(-4)}` : '')

export function toPublic(config: HarnessConfig): PublicHarnessConfig {
  const slots: Partial<Record<SlotId, PublicSlotConfig>> = {}
  for (const id of SLOT_IDS) {
    const slot = config.slots[id]
    if (!slot) continue
    const pub = (e: EndpointConfig) => ({
      baseUrl: e.baseUrl, model: e.model, temperature: e.temperature,
      reasoningEffort: e.reasoningEffort, hasApiKey: e.apiKey.length > 0, apiKeyHint: hint(e.apiKey),
    })
    slots[id] = { endpoint: pub(slot.endpoint), backup: slot.backup ? pub(slot.backup) : null }
  }
  return {
    version: 1,
    slots,
    settings: config.settings,
    web: {
      enabled: Boolean(config.web?.enabled),
      baseUrl: config.web?.baseUrl ?? DEFAULT_WEB.baseUrl,
      hasApiKey: Boolean(config.web?.apiKey),
      apiKeyHint: hint(config.web?.apiKey ?? ''),
    },
    github: {
      connected: Boolean(config.github?.token),
      tokenHint: hint(config.github?.token ?? ''),
    },
  }
}

/** Merge without leaking keys: a blank submitted key keeps the stored one. */
export function mergeConfig(previous: HarnessConfig | null, input: unknown): HarnessConfig {
  const next = normalizeConfig(input)
  const prior = previous?.slots ?? {}
  for (const id of SLOT_IDS) {
    const slot = next.slots[id]
    if (!slot) continue
    if (!slot.endpoint.apiKey && prior[id]?.endpoint.apiKey) {
      slot.endpoint.apiKey = prior[id]!.endpoint.apiKey
    }
    if (slot.backup && !slot.backup.apiKey && prior[id]?.backup?.apiKey) {
      slot.backup.apiKey = prior[id]!.backup!.apiKey
    }
  }
  // Blank submitted secrets keep the stored one, exactly like slot keys.
  // A payload that omits a section entirely leaves that section untouched.
  const raw = (input ?? {}) as Record<string, unknown>
  if (raw.web === undefined && previous?.web) {
    next.web = { ...previous.web }
  } else if (next.web && !next.web.apiKey && previous?.web?.apiKey) {
    next.web.apiKey = previous.web.apiKey
  }
  if (raw.github === undefined && previous?.github) {
    next.github = { ...previous.github }
  } else if (next.github && !next.github.token && previous?.github?.token) {
    next.github.token = previous.github.token
  }
  if (!next.web) next.web = { ...DEFAULT_WEB }
  if (!next.github) next.github = { ...DEFAULT_GITHUB }
  return next
}
