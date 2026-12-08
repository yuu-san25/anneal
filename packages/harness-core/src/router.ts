/**
 * Slot router: one request shape for every OpenAI-compatible endpoint.
 *
 * Failover order is
 *   1. the slot's own endpoint,
 *   2. its backup endpoint, if the first answered 429/5xx or the network dropped,
 *   3. slot 1 in the slot's place, when the slot itself is not connected.
 *
 * A reasoning-effort rejection (400/422) is retried once without the field,
 * because several compatible gateways accept a model but not the field.
 */
import { enforcePayloadGuard } from './guard'
import { resolveSlot, hasSlot } from './config'
import type {
  ChatMessage, EndpointConfig, HarnessConfig, SlotId, ToolCall, ToolSpec,
} from './types'

export class HarnessError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message)
    this.name = 'HarnessError'
  }
}

export type SlotAnswer = {
  content: string
  toolCalls: ToolCall[]
  usage: { prompt_tokens: number; completion_tokens: number }
  latencyMs: number
  /** Which connection actually answered. */
  answeredOn: 'primary' | 'backup'
  /** True when the requested slot was empty and slot 1 stood in. */
  substituted: boolean
}

export type CallSlotOptions = {
  messages: ChatMessage[]
  tools?: ToolSpec[]
  maxTokens?: number
  signal?: AbortSignal
  timeoutMs?: number
  /** Called before each attempt, for run events. */
  onAttempt?: (info: { endpoint: 'primary' | 'backup'; slot: SlotId; reason?: string }) => void
}

const isRetryableStatus = (status: number) => status === 429 || status === 408 || status >= 500

export function completionUrl(endpoint: EndpointConfig): string {
  return `${endpoint.baseUrl.replace(/\/+$/, '')}/chat/completions`
}

export function redactKey(key: string): string {
  if (!key) return '(none)'
  return `••••${key.slice(-4)}`
}

type RawAnswer = {
  content: string
  toolCalls: ToolCall[]
  usage: { prompt_tokens: number; completion_tokens: number }
}

async function postCompletion(
  endpoint: EndpointConfig,
  body: Record<string, unknown>,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<RawAnswer> {
  const signals = [AbortSignal.timeout(timeoutMs)]
  if (signal) signals.push(signal)
  let response: Response
  try {
    response = await fetch(completionUrl(endpoint), {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(endpoint.apiKey ? { authorization: `Bearer ${endpoint.apiKey}` } : {}),
      },
      body: JSON.stringify(body),
      signal: AbortSignal.any(signals),
    })
  } catch (error) {
    throw new HarnessError(
      `Could not reach ${new URL(completionUrl(endpoint)).host}: ${(error as Error).message}`,
    )
  }
  const text = await response.text()
  if (!response.ok) {
    let detail = text.slice(0, 500)
    try {
      const parsed = JSON.parse(text)
      detail = parsed?.error?.message ?? parsed?.message ?? detail
    } catch {}
    throw new HarnessError(`${response.status} from the provider: ${detail}`, response.status)
  }
  let parsed: any
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new HarnessError('The provider returned a body that is not JSON. Check the base URL ends at /v1.')
  }
  const message = parsed?.choices?.[0]?.message
  if (!message) {
    throw new HarnessError(
      `The provider returned no choice: ${String(parsed?.error?.message ?? text.slice(0, 300))}`,
    )
  }
  const toolCalls: ToolCall[] = Array.isArray(message.tool_calls)
    ? message.tool_calls
        .filter((c: any) => c?.function?.name)
        .map((c: any, i: number) => ({
          id: c.id ?? `call_${i}_${Date.now()}`,
          type: 'function' as const,
          function: {
            name: c.function.name,
            arguments:
              typeof c.function.arguments === 'string'
                ? c.function.arguments
                : JSON.stringify(c.function.arguments ?? {}),
          },
        }))
    : []
  return {
    content: typeof message.content === 'string' ? message.content : '',
    toolCalls,
    usage: {
      prompt_tokens: Number(parsed?.usage?.prompt_tokens ?? 0),
      completion_tokens: Number(parsed?.usage?.completion_tokens ?? 0),
    },
  }
}

/**
 * Calls one role. `slot` is the role the stage wants; when it has no
 * connection, slot 1 answers and `substituted` says so.
 */
export async function callSlot(
  config: HarnessConfig,
  slot: SlotId,
  options: CallSlotOptions,
): Promise<SlotAnswer> {
  const { slot: actual, fellBack } = resolveSlot(config, slot)
  const connection = config.slots[actual]
  if (!connection) {
    throw new HarnessError(
      'No model is connected. Open Settings and fill slot 1 (architect + builder) with a base URL and model.',
    )
  }

  const maxBytes = Math.floor(config.settings.maxPayloadMb * 1024 * 1024)
  const guard = enforcePayloadGuard(options.messages, maxBytes)
  if (guard.bytes > maxBytes) {
    throw new HarnessError(
      `The request is ${(guard.bytes / 1024 / 1024).toFixed(1)} MB even after condensing, over the ${config.settings.maxPayloadMb} MB guard. Split the task or raise the guard in Settings.`,
    )
  }

  const body: Record<string, unknown> = {
    model: connection.endpoint.model,
    messages: guard.messages,
    stream: false,
    ...(options.tools?.length ? { tools: options.tools, tool_choice: 'auto' } : {}),
    ...(options.maxTokens ? { max_tokens: options.maxTokens } : {}),
  }
  if (connection.endpoint.temperature !== null) body.temperature = connection.endpoint.temperature
  if (connection.endpoint.reasoningEffort !== 'none') body.reasoning_effort = connection.endpoint.reasoningEffort

  const started = Date.now()
  const timeoutMs = options.timeoutMs ?? 240_000
  const attempts: Array<{ endpoint: 'primary' | 'backup'; config: EndpointConfig; reason?: string }> = [
    { endpoint: 'primary', config: connection.endpoint },
  ]
  if (connection.backup) {
    attempts.push({ endpoint: 'backup', config: connection.backup, reason: 'primary failed' })
  }

  let lastError: HarnessError | undefined
  for (const attempt of attempts) {
    options.onAttempt?.({ endpoint: attempt.endpoint, slot: actual, reason: attempt.reason })
    let answered: RawAnswer
    try {
      answered = await postCompletion(attempt.config, body, timeoutMs, options.signal)
    } catch (error) {
      const failure = error instanceof HarnessError ? error : new HarnessError(String(error))
      // A reasoning field the model rejects is dropped once, then resent.
      if (
        body.reasoning_effort &&
        (failure.status === 400 || failure.status === 422) &&
        /reasoning|effort|temperature/i.test(failure.message)
      ) {
        const { reasoning_effort: _drop, ...withoutEffort } = body
        try {
          answered = await postCompletion(attempt.config, withoutEffort, timeoutMs, options.signal)
          return {
            ...answered,
            latencyMs: Date.now() - started,
            answeredOn: attempt.endpoint,
            substituted: fellBack,
          }
        } catch (second) {
          lastError = second instanceof HarnessError ? second : new HarnessError(String(second))
          if (!isRetryableStatus(lastError.status ?? 0)) throw lastError
          continue
        }
      }
      lastError = failure
      const retryable = failure.status === undefined || isRetryableStatus(failure.status)
      if (!retryable) throw failure
      continue
    }
    return {
      ...answered,
      latencyMs: Date.now() - started,
      answeredOn: attempt.endpoint,
      substituted: fellBack,
    }
  }

  const where = connection.backup
    ? 'both the primary and backup endpoints failed'
    : 'the endpoint failed and no backup endpoint is configured (add one under the slot\'s Backup section)'
  throw new HarnessError(`Model call failed: ${where}. ${lastError?.message ?? ''}`.trim(), lastError?.status)
}

export function slotLabel(config: HarnessConfig, slot: SlotId): string {
  if (hasSlot(config, slot)) return slot
  return `${slot} → architect-builder`
}
