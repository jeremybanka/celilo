## Status

**~90% done (18/20 implementation tasks fully done; 2 not-done).** Archive candidate: **NO**.
Evidence:
- Full primitive set lives on the Runner seam: `packages/capabilities/src/remote.ts` (probe:368, serviceCtl:168, streaming:65-113, applyRenderedConfig:266, runAppCommand(+Secret):189/211, waitFor:139, tail/grepLog:316/327).
- Modules converted: iptables converge via `applyRenderedConfig`+`iptables-restore` (`modules/iptables/scripts/firewall-functions.ts:161-203`); authentik/forgejo backup-restore streaming; caddy/knot `applyRenderedConfig`.
- Recurrence gate is a `bun test` scan, NOT Biome `noRestrictedImports` + a `.netapp` publish scan (`apps/celilo/src/policy/no-hand-built-ssh.test.ts`). `HookContext` duplication is RESOLVED (task 1.1): `apps/celilo/src/hooks/types.ts` now re-exports from `@celilo/capabilities`.

**Capabilities touched:** `module-remote-primitives`

## 1. Land the primitives on the Runner seam

- [x] 1.1 De-duplicate `HookContext` across `packages/capabilities/src/types.ts` and `apps/celilo/src/hooks/types.ts` — the latter's comment even said "kept in sync".

  > **Scope was wider than the task title.** `HookContext` was one of FOUR
  > interfaces declared twice, and only two of the four were mechanical:
  >
  > - `HookContext` and `HookLogger` — byte-identical apart from comment
  >   wording. Re-exported from `@celilo/capabilities`; apps copies deleted.
  > - `HookDefinition` — genuinely DIVERGENT, neither side a superset. The
  >   capabilities copy still carried `inputs?: string[]` / `outputs?:
  >   string[]` after those moved to the contract registry; no manifest set
  >   them and no code read them (`definition.script` and `definition.timeout`
  >   are the only reads, `executor.ts:488,546`). Deleted as dead (Rule 2.4),
  >   which is what made the two declarations reconcile.
  > - `HookResult` — apps is a strict superset via `missingProviderInput`,
  >   which only the FRAMEWORK sets (the executor, when a capability call
  >   throws `MissingProviderInputError`). Kept as
  >   `interface HookResult extends ModuleHookResult`, so the module-facing
  >   contract stays free of a field a module never writes.
  >
  > `HookDefinition.interactive` is dead on BOTH sides (never read outside
  > tests) but was left alone — it is symmetric, so it does not block the
  > dedup, and deleting it is a separate cleanup.
- [x] 1.2 `probe(system, check)` — read-only health wrapper — done: `packages/capabilities/src/remote.ts:368` (systemd/http/command variants)
- [x] 1.3 restart/reload service — DONE (superseded): unified as `serviceCtl(target, unit, action)` covering start/stop/restart/reload/enable/disable rather than separate `restartService`/`reloadService`, `packages/capabilities/src/remote.ts:168`
- [x] 1.4 `fetchFile` / `pushFile` / `streamBackup` / `streamRestore` — binary streaming — done: `packages/capabilities/src/remote.ts:65,83,94,105`
- [x] 1.5a `applyRenderedConfig(system, path, content, {validate,apply})` — done: `packages/capabilities/src/remote.ts:266` (backup→write-stdin→validate→apply→rollback)
- [ ] 1.5b Standalone `converge(system)` (re-run Ansible for desired state) — not found: `applyRenderedConfig` is the only "converge" primitive; no separate Ansible-reconcile primitive exists on the seam
- [x] 1.6 `runAppCommand` + `runAppCommandWithSecret` (secret on stdin, redacted) — done: `packages/capabilities/src/remote.ts:189,211`
- [x] 1.7 `waitFor(predicate, {attempts, intervalMs, onAttempt})` combinator — done: `packages/capabilities/src/remote.ts:139`
- [x] 1.8 `tailLog` / `grepLog(system, unit, …)` — done: `packages/capabilities/src/remote.ts:316,327`

## 2. Convert modules (biggest win first)

- [x] 2.1 iptables → full desired-ruleset reconcile; remove per-rule SSH and manual `iptables-save` — DONE (superseded): converge via `applyRenderedConfig`+`iptables-restore` from a port-forward registry store (not Ansible), `modules/iptables/scripts/firewall-functions.ts:161-203`, renderer `modules/iptables/scripts/ruleset-renderer.ts`; per-rule `iptables -A` removed. Note: `ensureEgressNat` still uses `iptables-save` for its separate additive-MASQUERADE path (`firewall-functions.ts:210-228`)
- [x] 2.2 Backup/restore streaming (authentik, forgejo) → `streamBackup`/`streamRestore` — done: `modules/authentik/scripts/backup.ts`,`restore.ts`; `modules/forgejo/scripts/backup.ts`,`restore.ts`
- [x] 2.3 restart/reload across caddy, authentik, forgejo, runner, builder, knot → `serviceCtl` — done: `modules/{caddy/teardown,authentik/restore,forgejo/restore,forgejo-builder/setup,forgejo-runner/setup}.ts`; knot reload via `applyRenderedConfig.apply`
- [x] 2.4 caddy Caddyfile + knot Unbound views → `applyRenderedConfig` — done: `modules/caddy/scripts/reconcile.ts`, `modules/knot-unbound-internal/scripts/dns-internal-functions.ts`
- [x] 2.5 OIDC/token/admin-bootstrap → `runAppCommandWithSecret` with `// escape-hatch:` comments — done: `modules/{forgejo,forgejo-runner,forgejo-builder}/scripts/setup.ts`; 24 `escape-hatch:` comments across module scripts
- [ ] 2.6 caddy ACME poll + heartbeat → `waitFor` — not done: caddy still uses a hand-rolled `while (… Date.now() < deadline) { … setTimeout }` poll, `modules/caddy/scripts/setup-network.ts:325-341`

## 3. Recurrence gate

- [x] 3.1 Mechanical recurrence gate banning hand-built SSH in `modules/**/scripts/` — DONE (superseded): implemented as a `bun test` source scan, NOT Biome `noRestrictedImports`. Bans `StrictHostKeyChecking`, `ssh … root@` strings, and `ssh2` imports (`apps/celilo/src/policy/no-hand-built-ssh.test.ts:52-89`). NOTE gaps vs the task text: `node:child_process` and `net` are deliberately NOT banned (many `on_install` shell local `celilo` commands)
- [x] 3.2 `.netapp` publish-time static scan rejecting those imports, raw `ssh root@` strings, and uncommented `runAppCommand*` calls.

  > The rules moved OUT of the test file into `apps/celilo/src/policy/module-script-scan.ts`
  > and both enforcement points now call it — the `bun test` gate (3.1) and
  > `buildModule` in `apps/celilo/src/module/packaging/build.ts`. One definition
  > deliberately: a duplicated scan rule that drifts is one that stops catching
  > things, which looks exactly like a gate with nothing to catch.
  >
  > **The escape-hatch half had never been enforced anywhere, and 9 call sites
  > across 7 modules had already skipped it.** Every one had a thoughtful comment
  > about why the operation was needed and none said why raw exec was the only
  > path. Three of the nine turned out not to need a justification at all,
  > because a primitive already existed:
  >
  > - `forgejo-builder` + `forgejo-runner` `registrationIsStale` hand-rolled
  >   `journalctl -u <svc> --no-pager -n 200`, which is exactly `tailLog`.
  > - `caddy-internal`'s CA-certificate wait is a read-only "does the output
  >   contain X" check, which is `probe`'s `command` kind.
  >
  > The remaining six are genuine and now carry justifications. Notably
  > `modules/wireguard` ships no Ansible role at all (no `ansible/` dir), so its
  > package-install call has no converge path to move to.
  >
  > Scans SOURCE `scripts/`, not the staged bundle: the bundle contains
  > `@celilo/capabilities`, whose `remote.ts` builds the `ssh … root@` string
  > these rules ban, so scanning it would fail every module in the fleet on the
  > implementation of the primitives they were told to use.

## 4. Shipped primitives guide

- [x] 4.1 Write `apps/celilo/MODULE_PRIMITIVES.md` — done: `apps/celilo/MODULE_PRIMITIVES.md` (164 lines)
- [x] 4.2 Add to `apps/celilo/package.json#files[]` and reference from `AGENTS.md` — done: `apps/celilo/package.json:18`, `apps/celilo/AGENTS.md:81`
- [x] 4.3 Correct `reference/MODULE_DEVELOPMENT_GUIDE.md` SSH-teaching examples — done: `reference/MODULE_DEVELOPMENT_GUIDE.md:163-203` (probe quick start + "never a hand-built ssh string" callouts), `:1071` ("Where hooks run")
- [x] 4.4 Keep the guide in lockstep — done (process): guide documents the primitives alongside the code

## 5. Verify

- [ ] 5.1 `bun test && bun run test:integration` — (manual/runtime — not verified here); the gate test `apps/celilo/src/policy/no-hand-built-ssh.test.ts` and per-module tests exist
- [ ] 5.2 cele2e regression on converted modules — (manual/runtime — not verified here)
- [ ] 5.3 Confirm the gate: a module with a `node:child_process` import fails lint and publish — NOT satisfied as written: `child_process` is intentionally not banned and there is no publish-time scan; the shipped gate catches raw `ssh` strings / `ssh2` at test time only (`no-hand-built-ssh.test.ts`)
