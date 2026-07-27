## Status

**100% done (20/20 implementation tasks; all 4 verify tasks covered by automated tests).** Archive candidate: **YES**.
Evidence:
- `@celilo/core` lift + `@celilo/mcp` package fully built: `packages/core/src/{command-registry,protocol,remote-client}.ts`, `packages/mcp/src/{server,config,auth,registry-fetch,tools-from-registry,resources,docs,prompts,troubleshoot-tools}.ts`.
- `celilo commands --json` verb: `apps/celilo/src/cli/commands/commands-json.ts`, registered `apps/celilo/src/cli/index.ts:1178`.
- RO/RW routing, auto-detect `list_changed`, coverage, and denied-write (126) all under test: `packages/mcp/tests/{server,coverage,runtime.integration,auth}.test.ts`.

## 1. `@celilo/core` lift (Slice 0 — prereq)

- [x] 1.1 Move `command-registry.ts`, `protocol.ts`, `remote-client.ts` into `packages/core` (`@celilo/core`) — done: `packages/core/src/command-registry.ts`, `protocol.ts`, `remote-client.ts`, exported via `packages/core/src/index.ts`
- [x] 1.2 Repoint `@celilo/cli` imports; green tsc/biome/tests — done: `apps/celilo` and `packages/mcp` both import from `@celilo/core` (e.g. `apps/celilo/src/api/serve.ts:15`, `packages/mcp/src/tools-from-registry.ts:17`)

## 2. Config + auth + connectivity (Slice 1)

- [x] 2.1 `@celilo/mcp` skeleton (stdio server, `@modelcontextprotocol/sdk`, bin `celilo-mcp`) — done: `packages/mcp/package.json:7` (bin), `:27` (sdk dep), `packages/mcp/src/index.ts`, `server.ts`
- [x] 2.2 Two-item config (`server`, `defaultUser`); richer SSH via `~/.ssh/config` — done: `packages/mcp/src/config.ts:20-23` (Zod schema, exactly two fields)
- [x] 2.3 `celilo-mcp auth setup` — enroll RO + RW keys client-side, print `celilo api grant` lines — done: `packages/mcp/src/index.ts:16-27`, `packages/mcp/src/auth.ts` (`setupAuth`, `RO_GRANTS:32`, `RW_GRANTS:37`, `grantLine`)
- [x] 2.4 One tool proving the SSH/NDJSON round trip via `runRemoteClient` — DONE (superseded): the skeleton milestone is subsumed by the full registry surface; `celilo_status` is a registry-generated tool and the round-trip is proven by `packages/mcp/tests/transport.test.ts` + `runtime.integration.test.ts`

## 3. Registry-fetched tool surface (Slice 2 — the 100%)

- [x] 3.1 Add `celilo commands --json` CLI verb serializing `COMMANDS` — done: `apps/celilo/src/cli/commands/commands-json.ts`, dispatched `apps/celilo/src/cli/index.ts:1178`
- [x] 3.2 MCP fetches the registry + configured services/capabilities on connect — done: `packages/mcp/src/registry-fetch.ts` (registry + `service list --json` providers, :85)
- [x] 3.3 Generate grouped tools with input schemas from each leaf's args/flags + generic `celilo_run` — done: `packages/mcp/src/tools-from-registry.ts` (grouping, per-leaf schema); `celilo_run` verified `packages/mcp/tests/coverage.test.ts:60`
- [x] 3.4 Read/write tag per tool → RO/RW principal routing — done: `packages/mcp/src/tools-from-registry.ts:10`; test `packages/mcp/tests/server.test.ts:102`
- [x] 3.5 Auto-detect gating by configured state; re-detect + `notifications/tools/list_changed` — done: `packages/mcp/src/server.ts:93-133` (`refresh` toggles `tool.enable()`/`disable()` → SDK emits `list_changed`)
- [x] 3.6 Coverage test: every registry leaf maps to a generated tool — done: `packages/mcp/tests/coverage.test.ts:39`

## 4. Resources + prompts (Slice 3)

- [x] 4.1 Serve `CELILO_SUBSYSTEMS.md` / `CELILO_CORE_MODULES.md` / `GLOSSARY.md` as resources — done: `packages/mcp/src/docs.ts:39,47,55`
- [x] 4.2 Live gather resources (module list, capability graph, system config, recent events) — done: `packages/mcp/src/resources.ts:33,41,54` (modules / capability list / status / events)
- [x] 4.3 Guided prompts — done: all five in `packages/mcp/src/prompts.ts:22,41,59,76,92` (deploy-a-module, troubleshoot-failed-deploy, upgrade-npm-modules, upgrade-apt-packages, assess-fleet-health)

## 5. Composite troubleshooting (Slice 4)

- [x] 5.1 `celilo_assess_module <id>` over `audit --json` + testable orchestrator (RO) — done: `packages/mcp/src/troubleshoot-tools.ts:65-68,97` over `assessModule` (`troubleshoot.ts`)
- [x] 5.2 `celilo_fleet_status` over `audit --json` (RO) — done: `packages/mcp/src/troubleshoot-tools.ts:71-74,109` over `fleetStatus`

## 6. Upgrade flows (Slice 5)

- [x] 6.1 npm-module upgrade sequencing prompt (`module update` + `module deploy`, RW) — done: `upgrade-npm-modules` prompt, `packages/mcp/src/prompts.ts:59`
- [x] 6.2 `celilo_apt_upgrade` (RW) — apt chain + migration-apply — done: registry-generated from the real CLI verb `apt-upgrade` (`packages/core/src/command-registry.ts:1196`, `apps/celilo/src/cli/commands/apt-upgrade.ts`, dispatched `apps/celilo/src/cli/index.ts:1187`); RW-only enforced by grants (`packages/mcp/tests/auth.test.ts:11`)
- [x] 6.3 Scoped `sudoers.d` grant for the apt chain in celilo-bootstrap — done: `packaging/celilo-bootstrap/conffiles/sudoers.d-celilo-apt-upgrade`, validated in `packaging/celilo-bootstrap/scripts/postinst:38`

## 7. Verify

- [x] 7.1 Adapter unit tests over injected transport (no real SSH) — done: `packages/mcp/tests/server.test.ts` (injected transport)
- [x] 7.2 RO/RW routing tests: read→RO, write→RW, write-on-RO denied 126 — done: `packages/mcp/tests/server.test.ts:102,131,139` + `runtime.integration.test.ts:128,141` (`exitCode === 126` / `!== 126`)
- [x] 7.3 Auto-detect tests: group hidden without service, surfaced with it; `list_changed` emitted — done: `packages/mcp/tests/server.test.ts:147` (proxmox tools hidden until service configured)
- [x] 7.4 cele2e: MCP → api-serve one RO read + one denied RO write + one allowed RW write — covered by `packages/mcp/tests/runtime.integration.test.ts` (exercises exactly these three over the transport)
