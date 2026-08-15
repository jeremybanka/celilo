## Status

**Sections 2b and 3 are shipped (#785, #787). Section 2.2 is blocked on a decision, and
section 1 waits on the same decision.** Archive candidate: **NO**.

Shipped, and verified on the rig (`cele2e run --all`: 38 passed, 0 failed, 0 skipped):
- hooks and capability factories no longer read derived config out of `module_configs` —
  `hooks/load-hook-config.ts` completes its map from a new side-effect-free
  `readResolutionContext`.
- `$system:` keys containing hyphens resolve, so `$system:network.control-plane-vpn.subnet`
  derives at all. It never had.
- `module config set` refuses every derived source; `config get` and `module status` stop
  presenting a derived value as one the operator chose.

Not built, and each for a stated reason:
- **no `source` column** (`db/schema.ts:116`) — task 1, waiting on the 2.2 decision, since what
  the migration should DO with existing derived rows depends on whether they keep existing.
- **the persistence block is still present** (`variables/context.ts:741`, the
  `isNew || isChanged` upsert loop) — task 2.2, blocked. See
  [read-sites-audit.md](./read-sites-audit.md) for what removing it costs and
  [decision-brief-2.2.md](./decision-brief-2.2.md) for what it still buys.
- **`system`-sourced values are never re-derived** (`variables/declarative-derivation.ts`'s
  `shouldRederive` and `variables/context.ts:713`'s `rederivableSources` both cover only
  `capability` and `infrastructure`). This is the whole of the remaining staleness class — 15
  variables across `technitium` and `knot-unbound-internal` — and it is what the 2026-08-14
  outage was. The brief argues it is separable from 2.2 and far cheaper.

**Capabilities touched:** `module-config-derivation`

## 1. Schema and migration — folded into 2.2.5

Sequenced into the 2.2 plan rather than done first: what the migration should DO with existing
derived rows depends on whether they keep existing, and under option A they do not.

- [ ] 1.1 Add `source` column to `module_configs` (`db/schema.ts:116` — currently
      `id/moduleId/key/value/valueJson/createdAt/updatedAt`). Now task 2.2.5.
- [ ] 1.2 Write the migration; tag or delete existing derived rows. Now task 2.2.5.
      **Key it on `source`, never on the presence of a `derive_from`.** `iptables` declares
      `firewall_ip` as `source: user` with `derive_from: "$machine:ipAddress"` because
      `$machine:` derives are answered by the config interview. A migration keyed on the
      template deletes that row and blinds `services/firewall-reach.ts`, which reads it to
      enumerate firewalls — a security audit that then fails open, silently. Covered by
      `services/config-provenance.test.ts`.

## 2. Compute-on-demand

- [x] 2.1 Always run `applyDeclarativeDerivations()` — done: called unconditionally on every context build, `apps/celilo/src/variables/context.ts:642`.
- [ ] 2.2 **DECIDED 2026-08-15 — option A, sequenced. This is now the LAST step of seven, not a
      task on its own.** The audit ([read-sites-audit.md](./read-sites-audit.md)) found twelve
      readers beyond the one section 2b moved; the decision
      ([decision-brief-2.2.md](./decision-brief-2.2.md)) is to route every one of them through
      the resolution context and remove the persistence last. The cheaper alternative — making
      `system` values re-derive so stale rows self-heal — was declined on principle: bad data
      that heals itself is still bad data.
      The approved order, each step independently gated:
      - [ ] 2.2.0 **A Proxmox simulator for the rig** — prerequisite, not an afterthought. Every
            e2e file deploys onto the machine pool and none uses a container_service, so the
            container path (IPAM-assigned `target_ip`, `deployed-systems` recording,
            `infrastructure-variable-resolver`) cannot be exercised at all. Without it step
            2.2.2 is unverifiable by anything but review, and `cele2e run --all` returns green
            on a change that breaks every Proxmox deploy. Proposed separately.
      - [ ] 2.2.1 Ansible path — `buildHostVars`, `extractInventoryHost`. Gate: golden files.
      - [ ] 2.2.2 Deploy/IPAM path — `infrastructure-variable-resolver`, `deployed-systems`,
            `deploy-planner`, `proxmox-state-recovery`, the `dns_ingress_ip` allocation guard.
            The dangerous one; gated by 2.2.0.
      - [ ] 2.2.3 Required-variable gates — `deploy-validation`, `generator`, `module-generate`,
            `status`.
      - [ ] 2.2.4 The three raw-rows hook contexts, `module-deploy`'s `ip.primary`,
            `provider-lookup`, and the capability `$self:` resolution in `context.ts`.
      - [ ] 2.2.5 Schema `source` column + migration (tasks 1.1 / 1.2 fold in here).
      - [ ] 2.2.6 Remove the derived-value persistence block — `variables/context.ts`, the
            `isNew || isChanged` upsert loop. Nothing before this changes storage. — NOT DONE. The `isNew || isChanged` upsert loop is still present, `context.ts:644-679`. (This is the change's central task; the proposal's "unshipped remainder".)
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

## 3. CLI surface — LANDED

The shared rule lives in `apps/celilo/src/services/config-provenance.ts`, because it was
previously spelled differently in each command and the disagreements were silent.

- [x] 3.1 `module config get` — labeled derived section — done. User rows print as the module's
      own config; derived values get their own "Derived by celilo (not settable — fix the source
      instead)" section, each line naming its upstream. The derived section is read from
      `readResolutionContext`, not the config rows, so it shows what celilo computes NOW —
      including a value that was never written down, which is the absence that caused the
      2026-08-14 outage.
- [x] 3.2a `module config set` rejects `source: infrastructure` derived vars — done: `module-config.ts:82-87`.
- [x] 3.2b Reject ALL non-`user` (derived, incl. `source: capability`) vars — done. Every derived
      source is refused, with guidance aimed at its own upstream (`system` → the
      `celilo system config set` line to copy; `capability` → fix the provider and redeploy;
      `infrastructure` → the existing IPAM / placement guidance). Closes the live footgun the
      field audit named: `celilo module config set authentik auth_url …` reported success and
      did nothing.
- [x] 3.3 `module status` — show user config vs derived distinctly — done. Two sections; the
      derived one tags each line with its source.

## 4. Verify

- [ ] 4.1 `bun test && bun run test:integration` — (manual/runtime — not verified here)
- [ ] 4.2 Regression: change upstream capability data, redeploy, assert derived value refreshes — (manual/runtime — not verified here)
- [x] 4.3 Assert `module config set <m> <derived-var>` rejected — done,
      `services/config-provenance.test.ts` covers every source plus the two cases that decide
      the boundary: a variable with NO declared source reads as the operator's, and
      `source: user` WITH a `derive_from` (iptables' `firewall_ip`) stays settable.
      **`derive_from` does not imply derived** — a migration keyed on the template rather than
      the source would delete that row and blind the trusted-sources audit that reads it.
