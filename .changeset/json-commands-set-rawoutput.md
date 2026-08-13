---
'@celilo/cli': patch
---

Make every JSON-emitting CLI command emit JSON that parses (celilo#698).

`cli/index.ts` writes a `CommandResult` straight to stdout when it carries
`rawOutput: true`, and otherwise routes it through the renderer that prefixes
each line with `│  ` and wraps it in ANSI colour. Three JSON payloads never set
the flag, so their stdout could not be `JSON.parse`d: `events.ts`'s shared
`jsonResult()` helper (which every `celilo events` JSON verb returns through —
16 call sites, including `status`, `tail`, `list-subscribers` and
`list-pending`), the `events respond` exit summary, and `module health --json`.

The workaround had been documented rather than fixed: CLAUDE.md and
`docs/RUNNING_CELE2E_TESTS.md` both told readers to pipe `events tail` through
`sed 's/\x1b\[[0-9;]*m//g'` first. That guidance is removed, and `events tail`
now pipes into `jq` directly.

Two gates come with it: a table-driven test that spawns the real CLI and parses
its raw stdout, and a static scan that fails on any `message: JSON.stringify`
result object missing `rawOutput`.
