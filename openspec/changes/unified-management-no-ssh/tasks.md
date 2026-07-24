## 1. Land the primitives on the Runner seam

- [ ] 1.1 De-duplicate `HookContext` across `packages/capabilities/src/types.ts` and `apps/celilo/src/hooks/types.ts`
- [ ] 1.2 `probe(system, check)` — read-only health wrapper
- [ ] 1.3 `restartService` / `reloadService(system, unit)`
- [ ] 1.4 `fetchFile` / `pushFile` / `streamBackup` / `streamRestore` — binary streaming
- [ ] 1.5 `converge(system)` + `applyRenderedConfig(system, path, content, {reload})`
- [ ] 1.6 `runAppCommand(system, cmd)` + `runAppCommandWithSecret(...)` (secret on stdin, redacted logs)
- [ ] 1.7 `waitFor(predicate, {timeout, backoff})` as a combinator over probe/grepLog
- [ ] 1.8 `tailLog` / `grepLog(system, unit, {pattern, lines})`

## 2. Convert modules (biggest win first)

- [ ] 2.1 iptables → full desired-ruleset reconcile via Ansible (port-forward registry + converge); remove per-rule SSH and manual `iptables-save`
- [ ] 2.2 Backup/restore streaming (authentik, forgejo) → `streamBackup`/`streamRestore`/`fetchFile`
- [ ] 2.3 restart/reload across caddy, authentik, forgejo, runner, builder, knot
- [ ] 2.4 caddy Caddyfile + knot Unbound views → `applyRenderedConfig`
- [ ] 2.5 OIDC/token/admin-bootstrap cluster → `runAppCommandWithSecret` with `// escape-hatch:` comments
- [ ] 2.6 caddy ACME poll + heartbeat → `waitFor`

## 3. Recurrence gate

- [ ] 3.1 Biome `noRestrictedImports` bans `node:child_process` / `ssh2` / `net` in `modules/**/scripts/`
- [ ] 3.2 `.netapp` publish-time static scan rejects those imports, raw `ssh root@` strings, and uncommented `runAppCommand*` calls

## 4. Shipped primitives guide

- [ ] 4.1 Write `apps/celilo/MODULE_PRIMITIVES.md` (rule, two-kinds split, every primitive with idempotency + failure semantics, decision table, anti-patterns)
- [ ] 4.2 Add it to `apps/celilo/package.json#files[]` and reference from `AGENTS.md`
- [ ] 4.3 Correct `reference/MODULE_DEVELOPMENT_GUIDE.md` SSH-teaching examples (health-check quick start → `probe`; "where hooks run" paragraph; Hooks/Health-Checks callouts)
- [ ] 4.4 Keep the guide in lockstep — a primitive isn't done until it's documented

## 5. Verify

- [ ] 5.1 `bun test && bun run test:integration`
- [ ] 5.2 cele2e regression on converted modules (deploy flow, capability system, Ansible generation)
- [ ] 5.3 Confirm the gate: a module with a `node:child_process` import fails lint and publish
