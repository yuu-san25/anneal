# Freebuff

Freebuff is the public, free coding agent. This repository holds its CLI, SDK, agents and agent framework.

## Key Technologies

- TypeScript monorepo
- Bun runtime and package manager
- OpenTUI + React CLI
- JS/TS SDK
- Composable agent runtime

## Repo Map

- `cli/` - TUI client and local UX
- `sdk/` - JS/TS SDK used by the CLI and external users
- `common/` - shared types, tools, schemas, and utilities
- `agents/` - public agent definitions
- `packages/agent-runtime/` - agent runtime and tool handling
- `packages/code-map/` - source parsing helpers
- `packages/llm-providers/` - public LLM provider shims
- `freebuff/` - Freebuff CLI, release files, and e2e tests
- `scripts/tmux/` - tmux helpers for CLI testing

## Conventions

- Use `bun install` and `bun run`.
- Prefer dependency injection over module mocking.
- Run interactive CLI tests in tmux.
- Do not force-push `main`.

## Docs

- `docs/agents-and-tools.md`
- `docs/testing.md`

## Anneal fork notes
- `packages/harness-core/` holds the pure 5-slot config, presets and payload guard (no UI imports).
- Product name is **Anneal** (wordmark `anneal`, tagline "Ship the change. Keep the receipts.").
  The loop is map → build → audit → verify; the name comes from heat-then-slow-cooling.
- `app/server.ts` serves the settings UI and JSON API; keys stay server-side in
  `.anneal/config.json` (falls back to a pre-existing `.harness/` dir).
- `bun test packages/harness-core/src` covers config merge, key redaction and the guard.
- The staged loop lives in `packages/harness-core/src/loop.ts`; prompts in `prompts.ts`,
  slot routing/failover in `router.ts`, tools in `tools.ts`.
- `bun test packages/harness-core/src` is the fast suite; it includes scripted
  end-to-end runs against a mock provider and needs no API key.
- `bun app/cli.ts "task" --cwd dir` runs headless from the same saved config.
- Keys are server-side only; `/api/config` returns a last-four hint.
- The workspace UI is plain static files under `app/public/`: `index.html` (shell + SVG sprite),
  `styles.css` (light/dark tokens), `app.js` (transcript, composer, polling), `settings.js`
  (provider drawer) and `lib.js` (escape, markdown, toast, theme).
- Theme lives in `data-theme` on `<html>` and `localStorage["anneal-theme"]` (reads legacy
  `ch-theme` once), applied by a pre-paint inline script so reloads never flash. Sidebar row and
  footer icon both toggle it. Fonts are self-hosted woff2 in `app/public/fonts/` (Geist, Geist Mono,
  Instrument Serif under OFL).
- Drawer forms stack to one column under 560px; the drawer is full-width under 860px.
  Keep `.grid2` children at `min-width: 0` or long placeholders will overflow the panel.
