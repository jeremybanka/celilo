## 1. `@celilo/core` lift (Slice 0 — prereq)

- [ ] 1.1 Move `command-registry.ts`, `protocol.ts`, `remote-client.ts` into `packages/core` (`@celilo/core`)
- [ ] 1.2 Repoint `@celilo/cli` imports; green tsc/biome/tests

## 2. Config + auth + connectivity (Slice 1)

- [ ] 2.1 `@celilo/mcp` skeleton (stdio server, `@modelcontextprotocol/sdk`, bin `celilo-mcp`)
- [ ] 2.2 Two-item config (`server`, `defaultUser`); richer SSH options via `~/.ssh/config` alias
- [ ] 2.3 `celilo-mcp auth setup` — enroll RO + RW keys client-side, print `celilo api grant` lines
- [ ] 2.4 One `celilo_status` tool proving the SSH/NDJSON round trip via `runRemoteClient`

## 3. Registry-fetched tool surface (Slice 2 — the 100%)

- [ ] 3.1 Add `celilo commands --json` CLI verb serializing `COMMANDS`
- [ ] 3.2 MCP fetches the registry + configured services/capabilities on connect
- [ ] 3.3 Generate grouped tools with input schemas from each leaf's args/flags + generic `celilo_run`
- [ ] 3.4 Read/write tag per tool → RO/RW principal routing
- [ ] 3.5 Auto-detect gating by configured state; re-detect + `notifications/tools/list_changed`
- [ ] 3.6 Coverage test: every registry leaf maps to a generated tool

## 4. Resources + prompts (Slice 3)

- [ ] 4.1 Serve `CELILO_SUBSYSTEMS.md` / `CELILO_CORE_MODULES.md` / `GLOSSARY.md` as resources
- [ ] 4.2 Live gather resources (module list, capability graph, system config, recent events)
- [ ] 4.3 Guided prompts: deploy-a-module, troubleshoot-failed-deploy, upgrade-npm-modules, upgrade-apt-packages, assess-fleet-health

## 5. Composite troubleshooting (Slice 4)

- [ ] 5.1 `celilo_assess_module <id>` over `audit --json` + testable orchestrator (RO)
- [ ] 5.2 `celilo_fleet_status` over `audit --json` (RO)

## 6. Upgrade flows (Slice 5)

- [ ] 6.1 npm-module upgrade sequencing prompt (`module update` + `module deploy`, RW)
- [ ] 6.2 `celilo_apt_upgrade` (RW) — apt chain + migration-apply
- [ ] 6.3 Scoped `sudoers.d` grant for `celilo-api` in celilo-bootstrap postinst

## 7. Verify

- [ ] 7.1 Adapter unit tests over injected transport (no real SSH)
- [ ] 7.2 RO/RW routing tests: read→RO, write→RW, write-on-RO denied 126
- [ ] 7.3 Auto-detect tests: group hidden without service, surfaced with it; `list_changed` emitted
- [ ] 7.4 Optional cele2e: MCP → api-serve one RO read + one denied RO write + one allowed RW write
