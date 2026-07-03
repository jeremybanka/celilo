# @celilo/mcp-server

MCP server for **agent-driven celilo e2e work** (ce-24n). A minimal Model
Context Protocol server over stdio (newline-delimited JSON-RPC 2.0) that lets an
agent drive long cele2e runs and inspect the test environment without shelling
out, grepping 50 MB of ANSI, or hand-rolling background-task monitors.

It's a **dev/ops tool** — `private`, not shipped to npm consumers. It orchestrates
the `cele2e` CLI as a subprocess and reads the public `@celilo/event-bus`; it has
no coupling to e2e internals.

## Run it

```bash
bun run packages/mcp-server/src/index.ts   # or: packages/mcp-server/bin/celilo-mcp
```

Register with an MCP client (`.mcp.json` / Claude config):

```json
{
  "mcpServers": {
    "celilo-e2e": {
      "command": "bun",
      "args": ["run", "/abs/path/to/packages/mcp-server/src/index.ts"],
      "cwd": "/abs/path/to/infra-repo-root"
    }
  }
}
```

`cwd` should be the infra repo root — `start_run` discovers tests relative to it.
The event-bus DB path comes from `EVENT_BUS_DB`, else the celilo data dir default.

## Tools

| tool | what it does |
|------|--------------|
| `start_run({test?, flags?, cwd?})` | Spawn a **detached** `cele2e run` and return its `runId` immediately. Pre-checks the run-lock; if busy, returns the holder instead of spawning. |
| `run_status({runId})` | Lightweight snapshot: `running` (with per-test progress) / `passed` / `completed-with-failures` / `failed` / `unknown`. Reads the bus, never the log. |
| `run_result({runId})` | Final payload: pass/fail counts, `resultsDir`, and the **failure stage** (failing test name + `logDir`) if it failed. |
| `stop_run({teardown?})` | `cele2e down` (default — tears down + releases the lock), or `teardown:false` to only release the lock (`cele2e release`, for a kept stack). |
| `env_check({cwd?, skipDeep?})` | One-call environment report: run-lock holder, docker VM (cpu/mem/version), shared-infra health, management image + baked celilo CLI version vs published npm version, packaged netapps, npm-consumer staging. `skipDeep` skips the slow docker-run + npm probes. |

## Why

From landing byoi's e2e suite: the two worst friction points for an agent were
(1) driving 5–30 min runs through shell background tasks + log grepping (with
documented OOM history), and (2) diagnosing environment state — three of six root
causes (unbaked mgmt image, dev-vs-published CLI mismatch, undersized Docker VM)
are things `env_check` reports in one call. The event bus already emits a
structured `e2e.run.completed.{runId}` payload; this server is the typed front
door to it.
