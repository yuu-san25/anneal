import type { SlotId } from './types'

export type SlotPreset = {
  id: SlotId
  title: string
  required: boolean
  behavior: string
  modelHint: string
  temperatureHint: string
  providers: string[]
}

/** Rendered by the settings drawer; also the router's documented contract. */
export const SLOT_PRESETS: SlotPreset[] = [
  {
    id: 'architect-builder',
    title: 'Architect + builder',
    required: true,
    behavior: 'Runs every phase alone when it is the only slot connected.',
    modelHint: '235B–671B+ MoE or flagship coding model (DeepSeek V4.1 Flash, Kimi K3, GLM 5.3)',
    temperatureHint: '0.1',
    providers: ['Token Harbor :free', 'OpenCode Zen', 'RunCrate', 'NVIDIA NIM'],
  },
  {
    id: 'file-picker',
    title: 'File picker',
    required: false,
    behavior: 'Maps symbols and ranks files in parallel before coding. Falls back to slot 1.',
    modelHint: 'Ultra-fast 4B–20B or Flash-Lite (300–2,000+ tok/s)',
    temperatureHint: '0.0',
    providers: ['Cerebras', 'Groq', 'Google AI Studio', 'Kilo Public'],
  },
  {
    id: 'parallel-builder',
    title: 'Parallel builder',
    required: false,
    behavior: 'Slot 1 plans while this slot applies multi-file edits in batches.',
    modelHint: 'Code-tuned 32B–235B MoE, 100+ tok/s',
    temperatureHint: '0.1',
    providers: ['Token Harbor', 'OpenCode Zen', 'Mistral Free', 'Sandbase AI'],
  },
  {
    id: 'gap-hunter',
    title: 'Gap hunter',
    required: false,
    behavior: 'Fresh context audit after the build: prompt, diff and check output only.',
    modelHint: 'Different family from the builder; 70B–400B+ or long context',
    temperatureHint: '0.0 (Savant: omit temperature)',
    providers: ['OpenCode Zen', 'SubQ', 'RunCrate', 'NVIDIA NIM'],
  },
  {
    id: 'fast-fixer',
    title: 'Fast fixer',
    required: false,
    behavior: 'Parses check output and patches failures, capped at 3 retries per check.',
    modelHint: 'Fast 14B–70B (MiMo V2.6 Flash, Gemini Flash, Nemotron 3 Ultra)',
    temperatureHint: '0.1',
    providers: ['Token Harbor :free', 'Google AI Studio', 'Kilo Public'],
  },
]

export const PROVIDER_PRESETS = [
  { id: 'openrouter', label: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', needsKey: true },
  { id: 'tokenharbor', label: 'Token Harbor', baseUrl: 'https://api.tokenharbor.ai/v1', needsKey: true },
  { id: 'opencode-zen', label: 'OpenCode Zen', baseUrl: 'https://opencode.ai/zen/v1', needsKey: true },
  { id: 'google', label: 'Google AI Studio', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', needsKey: true },
  { id: 'groq', label: 'Groq', baseUrl: 'https://api.groq.com/openai/v1', needsKey: true },
  { id: 'cerebras', label: 'Cerebras', baseUrl: 'https://api.cerebras.ai/v1', needsKey: true },
  { id: 'nvidia', label: 'NVIDIA NIM', baseUrl: 'https://integrate.api.nvidia.com/v1', needsKey: true },
  { id: 'mistral', label: 'Mistral', baseUrl: 'https://api.mistral.ai/v1', needsKey: true },
  { id: 'subq', label: 'SubQ', baseUrl: 'https://api.subq.ai/v1', needsKey: true },
  { id: 'ollama', label: 'Ollama (local)', baseUrl: 'http://127.0.0.1:11434/v1', needsKey: false },
  { id: 'lmstudio', label: 'LM Studio (local)', baseUrl: 'http://127.0.0.1:1234/v1', needsKey: false },
  { id: 'custom', label: 'Custom OpenAI-compatible URL', baseUrl: '', needsKey: false },
] as const

export const MODEL_SUGGESTIONS: Record<SlotId, string[]> = {
  'architect-builder': ['deepseek/deepseek-v4.1-flash:free', 'moonshot/kimi-k3', 'z-ai/glm-5.3', 'qwen/qwen3-coder-480b'],
  'file-picker': ['gemini-3.1-flash-lite', 'llama-3.3-8b', 'qwen2.5-coder-7b', 'nemotron-3.5-lightning'],
  'parallel-builder': ['deepseek/deepseek-v4.1-flash', 'qwen3-coder', 'qwen3.8-flash', 'codestral-latest'],
  'gap-hunter': ['subq/savant-1.4', 'coding-glm-5.3-free', 'z-ai/glm-5.3', 'openai/gpt-oss-120b'],
  'fast-fixer': ['mimo/v2.6-flash', 'gemini-3.1-flash', 'nemotron-3-ultra', 'gpt-4.1-mini'],
}
