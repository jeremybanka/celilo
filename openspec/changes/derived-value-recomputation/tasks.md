## Status

**~31% done (2.5/8 implementation tasks).** Archive candidate: **NO**.
The core of the change — dropping the derived-value persistence and adding a
`source` column — is NOT built. Derivation still runs-and-persists on every
build (the exact "fragile patch" the proposal set out to replace).
Evidence:
- persistence block still present: `apps/celilo/src/variables/context.ts:644-679` (the `isNew || isChanged` upsert loop).
- no `source` column: `apps/celilo/src/db/schema.ts:63-79`.
- `set` only rejects `source: infrastructure`, not all derived: `apps/celilo/src/cli/commands/module-config.ts:82`.

**Capabilities touched:** `module-config-derivation`

## 1. Schema and migration

- [ ] 1.1 Add `source` column to `module_configs` — not found. `db/schema.ts:63-79` has `id/moduleId/key/value/valueJson/createdAt/updatedAt`, no `source`.
- [ ] 1.2 Write the migration; tag existing derived rows — not found (depends on 1.1).

## 2. Compute-on-demand

- [x] 2.1 Always run `applyDeclarativeDerivations()` — done: called unconditionally on every context build, `apps/celilo/src/variables/context.ts:642`.
- [ ] 2.2 **BLOCKED ON AN OPERATOR DECISION — the task text understates this by a lot.** See
      [read-sites-audit.md](./read-sites-audit.md). Section 2b named ONE reader that had to move
      before the persistence could go; the audit found **twelve more**, including the whole
      Ansible `host_vars` path, the Proxmox deploy path (a hard throw), the deploy interview's
      required-variable gate, and — worst — the `dns_ingress_ip` allocation guard, whose loss
      re-allocates and re-reserves the resolver's DNAT ingress address on every generate, which
      is the 2026-08-14 outage again on a timer. Four of the failure modes are silent. Do not
      start this until the sequencing is agreed.
      Original task text: Remove the derived-value persistence block — NOT DONE. The `isNew || isChanged` upsert loop is still present, `context.ts:644-679`. (This is the change's central task; the proposal's "unshipped remainder".)
- [x] 2.3 Confirm resolution context carries full merged config — done: `finalSelfConfig` returned from `buildResolutionContext`, `context.ts:687-697`.

## 2b. The hook and capability config path (PREREQUISITE for 2.2) — LANDED

Nothing in section 2 is safe to land without this. `loadHookConfigMap` is a direct read of
`module_configs` and is how every hook and every capability factory receives config; dropping
persistence while it still reads that table removes every derived value from every module at
once.

- [x] 2b.1 `apps/celilo/src/hooks/load-hook-config.ts` builds its map from the resolution
      context (user rows + freshly computed derived values), not from a raw `module_configs`
      select — done. `buildResolutionContext` is split into the provisioning entrypoint and a
      side-effect-free `readResolutionContext` (`variables/context.ts`), because a hook config
      read runs on a cadence and must not seed rows or allocate addresses. The context fills
      only declared variables the table has no row for; stored rows still win, so the change is
      additive for every value already on the fleet.
- [x] 2b.2 The `target_ip` / `ip.primary` machine fallback already in that file keeps working —
      done, unchanged, and now extracted to `applyMachineAddressFallback`. It runs BEFORE the
      context overlay, so an address it supplies is never displaced.
- [x] 2b.3 A test asserting a hook receives a `source: system` derived value whose system key
      was set AFTER the module was configured — done,
      `hooks/load-hook-config.test.ts`, "derived values the config table never stored".
      Verified failing before 2b.1 (`expect(result.vpn_subnet)` → `undefined`).
- [x] 2b.4 Land 2b before 2.2, or land them together. Never 2.2 alone — landed on its own.

**A second defect found while making 2b.3 pass.** The exact 2026-08-14 variable could not
have been derived even with the reader fixed: `substituteVariables`' `$system:` pattern
excluded hyphens, so `$system:network.control-plane-vpn.subnet` matched `network.control`,
threw `Missing system config`, and was swallowed because the variable is `required: false`.
Fixed in `variables/declarative-derivation.ts` with tests. The second instance of the same
break is `technitium.secure_mgmt_subnet` (`$system:network.secure-mgmt.subnet`), which reads
correctly on the fleet today only because a stored row predates the derive — exactly the
frozen-snapshot state section 2 removes. The silence that hid it for as long as the variable
existed is filed as celilo#784.

## 3. CLI surface

- [ ] 3.1 `module config get` — labeled derived section / `--resolved` view — not found. `get` prints all rows flat with no source distinction, `apps/celilo/src/cli/commands/module-config.ts:164-185`.
- [x] 3.2a `module config set` rejects `source: infrastructure` derived vars — done: `module-config.ts:82-87`.
- [ ] 3.2b Reject ALL non-`user` (derived, incl. `source: capability`) vars — NOT DONE. Only `infrastructure` is rejected; capability-sourced vars are still settable, `module-config.ts:82`.
- [ ] 3.3 `module status` — show user config vs derived distinctly — not found. `apps/celilo/src/cli/commands/module-status.ts` shows a `Source:` line but it's `module.sourcePath` (module origin), not config-value source (`:81`).

## 4. Verify

- [ ] 4.1 `bun test && bun run test:integration` — (manual/runtime — not verified here)
- [ ] 4.2 Regression: change upstream capability data, redeploy, assert derived value refreshes — (manual/runtime — not verified here)
- [ ] 4.3 Assert `module config set <m> <derived-var>` rejected — partially covered for `infrastructure` source; no automated test found for capability-sourced rejection. (manual/runtime — not verified here)
