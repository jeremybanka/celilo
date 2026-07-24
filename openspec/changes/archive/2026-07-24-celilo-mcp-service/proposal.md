## Why

celilo shipped a remote CLI-over-SSH API (`celilo --remote <dest> <cmd>`, PR #297): a
per-principal, deny-by-default, audited, interview-capable transport that runs any celilo
command on celilo-mgr over SSH and streams structured NDJSON back. That API is the natural
substrate for an **MCP server** that lets an LLM (Claude, or any MCP client) operate and
reason about a *live production* celilo fleet. There is no MCP server in the repo today;
this change specs and builds one — `celilo-mcp`.

The design's core insight: the tool surface **mirrors the fleet and grows with it**, along
two axes — config growth (auto-detect unlocks an already-known group when its service is
configured) and version growth (the MCP fetches celilo's command registry from the live
server at runtime, so a newer celilo-mgr surfaces new commands with zero MCP update). That
is what makes "100% of the API, always current" literally true, and keeps `celilo-mcp` a
**thin adapter** that invents almost no celilo knowledge — it projects what already exists.

**Overlap:** `celilo-mcp` is a client of `replace-ssh-cli-api`'s transport — it calls
`runRemoteClient(dest, argv)` and consumes the same NDJSON `result`/`progress`/`log`/`error`
protocol. That change owns the server/API; this change owns the MCP adapter that fronts it.

## What Changes

- **`@celilo/core` lift (prereq).** Move `command-registry.ts`, `protocol.ts`,
  `remote-client.ts` out of `@celilo/cli` (which drags Ink/React/drizzle/aws-sdk) into a
  lightweight `packages/core`; repoint CLI imports. Both `@celilo/cli` and `@celilo/mcp`
  depend on `@celilo/core` — one source of truth, no heavy transitive deps.
- **New `packages/mcp` → `@celilo/mcp`** — a stdio MCP server (official
  `@modelcontextprotocol/sdk`), bin `celilo-mcp`, launched locally next to the MCP client
  and reaching celilo-mgr over SSH via `runRemoteClient`.
- **Two-item config only** (requirement 1): `server` (host/IP or `~/.ssh/config` alias) and
  `defaultUser`. Anything richer (port, IdentityFile, ProxyJump) lives once in
  `~/.ssh/config`; no third setting ever needed.
- **Dual-principal auth** (D2): `celilo-mcp auth setup` enrolls a read-only principal
  (`celilo-mcp-ro`, `*:list`/`status`/`get`/`audit` grants) and a read-write principal
  (`celilo-mcp-rw`, `*`). Keys are generated client-side (private key never leaves the MCP
  host); the operator runs the printed `celilo api grant …` line once server-side (the MCP
  cannot self-authorize). Every tool is tagged read/write → routes through RO/RW key;
  a write on the RO path is denied by server authz.
- **Registry-derived tool surface** (D3, the 100%): a new `celilo commands --json` CLI verb
  serializes `COMMANDS`; the MCP fetches it live plus configured services/capabilities,
  generates grouped tools (`celilo_module_*`, `celilo_service_*`, `celilo_proxmox_*`, …)
  with input schemas from each leaf's args/flags, plus a generic validated `celilo_run`
  escape hatch. Auto-detect gates groups by what's configured; state changes re-detect and
  emit `notifications/tools/list_changed`. A coverage test asserts every registry leaf maps
  to a tool.
- **Resources + prompts** (D5): serve the shipped `CELILO_SUBSYSTEMS.md` /
  `CELILO_CORE_MODULES.md` / `GLOSSARY.md` as MCP resources plus live gather resources;
  guided prompts (`deploy-a-module`, `troubleshoot-failed-deploy`, `upgrade-npm-modules`,
  `upgrade-apt-packages`, `assess-fleet-health`).
- **Composite troubleshooting tools** (D6): `celilo_assess_module` and
  `celilo_fleet_status` over `celilo audit --json`, thin adapters over a testable
  orchestrator, routed through the RO principal.
- **Upgrade flows** (D7): npm-module upgrades are celilo commands (`module update` +
  `module deploy`, sequenced by prompt); a narrow `celilo_apt_upgrade` tool (RW) runs the
  apt chain + migration-apply, backed by a minimal scoped `sudoers.d` grant provisioned in
  the celilo-bootstrap postinst.
- **Future (NOT v1, extension point only):** an optional `mcp:` manifest block letting a
  module declare its own tools (capability-function or CLI-binding invoke), surfaced when
  that module is deployed.

## Capabilities

### New Capabilities

- `celilo-mcp`: a stdio MCP adapter that projects a live celilo-mgr's fetched command
  registry, configured services, and shipped docs into an MCP tool/resource/prompt surface
  that mirrors and grows with the fleet, driving the server through the remote CLI API with
  dual read-only / read-write principals.

### Modified Capabilities

<!-- none -->

## Impact

- New `packages/core` (`@celilo/core`) — lifted `command-registry.ts`, `protocol.ts`,
  `remote-client.ts`; `@celilo/cli` imports repointed.
- New `packages/mcp` (`@celilo/mcp`) — `server.ts`, `config.ts`, `auth.ts`,
  `registry-fetch.ts`, `tools-from-registry.ts`, `resources.ts`, `prompts.ts`,
  `composite/*`, `bin/celilo-mcp`, tests.
- New `apps/celilo/src/cli/commands/commands-json.ts` — `celilo commands --json`.
- celilo-bootstrap postinst — extended with the D7 scoped `sudoers.d` grant for
  `celilo-api`.
- Reuses (invents no new celilo knowledge): `COMMANDS`, `runRemoteClient`, `protocol.ts`,
  `api-access.ts` grant/enrollment, and the shipped inventory/glossary docs.
