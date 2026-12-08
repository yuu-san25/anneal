/**
 * Outgoing payload guard: condenses history and enforces a byte ceiling so
 * free-tier gateways that cap request bodies return answers instead of 413.
 */
import type { ChatMessage } from './types'

export const LOG_HEAD_LINES = 35
export const LOG_TAIL_LINES = 35

/** Keep both ends of a stack trace: the first cause and the final error. */
export function truncateLog(text: string, head = LOG_HEAD_LINES, tail = LOG_TAIL_LINES): string {
  const lines = text.split('\n')
  if (lines.length <= head + tail) return text
  const omitted = lines.length - head - tail
  return [...lines.slice(0, head), `… ${omitted} lines omitted …`, ...lines.slice(-tail)].join('\n')
}

const REDUNDANT_FILES = /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lock|Cargo\.lock)$/

export function stripRedundantWhitespace(text: string): string {
  return text.replace(/[ \t]+$/gm, '').replace(/\n{4,}/g, '\n\n\n')
}

export function condenseMessage(message: ChatMessage): ChatMessage {
  if (message.role === 'tool') {
    return { ...message, content: truncateLog(stripRedundantWhitespace(message.content)) }
  }
  if (message.role === 'user') {
    return { ...message, content: stripRedundantWhitespace(message.content) }
  }
  return message
}

export function byteSize(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).length
}

/**
 * Drops or shortens the oldest tool turns until the body fits `maxBytes`.
 * System and the newest user message are never touched.
 */
export function enforcePayloadGuard(
  messages: ChatMessage[],
  maxBytes: number,
): { messages: ChatMessage[]; condensed: number; bytes: number } {
  let condensed = 0
  let out = messages.map(condenseMessage)
  let bytes = byteSize(out)
  let cursor = 0
  const protectedIndex = new Set<number>()
  messages.forEach((m, i) => { if (m.role === 'system') protectedIndex.add(i) })
  const lastUser = [...messages].reverse().findIndex((m) => m.role === 'user')
  if (lastUser >= 0) protectedIndex.add(messages.length - 1 - lastUser)

  while (bytes > maxBytes) {
    // Find the oldest unprotected tool message and shrink it to a stub.
    while (cursor < out.length && (protectedIndex.has(cursor) || out[cursor].role !== 'tool')) cursor++
    if (cursor >= out.length) break
    const current = out[cursor]
    if (current.role === 'tool') {
      out[cursor] = { ...current, content: '[older tool output condensed to fit the request size limit]' }
      condensed++
    }
    bytes = byteSize(out)
    cursor++
  }
  if (bytes > maxBytes) {
    out = out.map((m) => (m.role === 'tool' ? { ...m, content: '[condensed]' } : m))
    bytes = byteSize(out)
  }
  return { messages: out, condensed, bytes }
}

export const isRedundantFile = (path: string) => REDUNDANT_FILES.test(path)
