# anneal

**Ship the change. Keep the receipts.**

Anneal is a self-hosted, ad-free, local-first coding agent with a browser
workspace and a headless CLI. It runs a deliberate loop — **map → build → audit
→ verify** — across up to five model slots, and reports every check instead of
asking you to trust it.

Bring your own key: one OpenAI-compatible API key is a complete setup. The other
four slots are progressive upgrades, and each one falls back to slot 1.

Anneal is derived from [Codebuff Freebuff](https://github.com/CodebuffAI/freebuff)
under Apache-2.0; the original `LICENSE` and `NOTICE` are kept intact.

## Why "anneal"

Annealing is heat followed by slow cooling: you work the metal, then let it
settle into something stronger. That is the loop. Build the change, then cool it
under the audit and the checks until the result holds.

## Slots

| Slot | Role | Required | If empty |
| --- | --- | --- | --- |
| 1 | `architect-builder` — plans and codes | yes | — |
| 2 | `file-picker` — fast repo mapping | no | slot 1 |
| 3 | `parallel-builder` — batch implementation | no | slot 1 builds |
| 4 | `gap-hunter` — fresh-context audit | no | slot 1 audit, or skipped |
| 5 | `fast-fixer` — check parsing and patches | no | slot 1 |

Every slot takes a base URL, key (blank allowed for local servers), model id,
optional temperature (or omit it entirely), reasoning effort, and a backup
endpoint used on 429/5xx.

## Run it

```bash
bun install          # zero runtime dependencies for the harness itself
bun start            # http://localhost:3000
```

Open the page, fill slot 1, save, and type a task. Or run headless with the same
saved configuration:

```bash
bun app/cli.ts "add a /health route and a test" --cwd ~/my-project
```

Configuration lives in `.harness/config.json` (mode 0600). Keys are never
returned to the browser: the settings API reports only a last-four hint.

## The loop

1. **Map** — the file-picker slot (or slot 1) ranks relevant files, checks, and
   conventions. It cannot edit.
2. **Build** — with a parallel-builder connected, slot 1 writes a plan and slot 3
   implements it. Otherwise slot 1 does both.
3. **Audit** — the gap-hunter receives only the request, the git diff, and check
   output. It returns a numbered defect list or `NO GAPS`. The fixer closes the
   list, at most twice.
4. **Verify** — configured or auto-detected checks run, and the fast-fixer
   patches failures for at most `maxRetries` rounds before reporting them.

Every model call carries the batching prompt (batch reads, searches, edits and
checks; no TODOs or stubs; verify before finishing). Outgoing bodies pass through
a guard that shortens logs to their first and last 35 lines, strips redundant
whitespace and lockfiles, and condenses old tool turns to the configured byte
ceiling (3.8 MB by default).

## Settings

- `verifyCommands` — commands that define "verified". Empty means auto-detect
  `typecheck`, `test`, `lint`, `check`, `build` from `package.json`.
- `maxRetries` — repair rounds per failing check set (default 3).
- `timeBudgetMinutes` — whole-run wall clock (default 40).
- `maxSteps` — model turns per stage.
- `maxPayloadMb` — outgoing request ceiling.
- `allowCommands` — whether the agent may run shell commands.
- `freshContextAuditWithoutSlot4` — run the audit on slot 1 when slot 4 is empty.

## HTTP API

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/api/meta` | slots, presets, model suggestions, defaults |
| GET/POST | `/api/config` | read public config / save |
| POST | `/api/test-slot` | one 8-token probe with backup fallback |
| POST | `/api/runs` | start a run `{ prompt, cwd }` |
| GET | `/api/runs/:id` | summary plus events |
| POST | `/api/runs/:id/cancel` | abort |
| GET | `/api/workspace?path=` | folder listing |
| GET | `/api/downloads` | installer catalogue |

## Storage and deployment

Config and run logs are written through small adapters in `app/storage/`
(`createJsonStore`, `createRunStore`). The `StorageAdapter` interface in
`packages/harness-core/src/types.ts` is the seam for SQLite or Postgres.

```bash
docker build -t anneal .
docker run -p 3000:3000 -v anneal-data:/data anneal
```

`PORT` and `HARNESS_DATA_DIR` control the port and data directory;
`HARNESS_WORKSPACE_ROOT` bounds the folder picker.

`bun run build:desktop` is not implemented yet. The header's **Download**
menu serves whatever installers exist in `app/public/downloads/` and always
offers a portable CLI bundle generated on demand.

## Tests

```bash
bun test packages/harness-core/src
```

The suite covers config merging and key redaction, the payload and log guard,
the five-slot fallback order, 429 failover, and two scripted end-to-end runs
against a mock OpenAI-compatible provider (build, audit, repair).
