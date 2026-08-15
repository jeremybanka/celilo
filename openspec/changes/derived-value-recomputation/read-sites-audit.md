# Who reads `module_configs` — the audit task 2.2 needs before it can be written

**Status: findings, not a decision.** Recorded 2026-08-15 while landing section 2b, before
starting task 2.2. It exists because 2.2's task text ("remove the derived-value persistence
block") describes a five-line deletion, and the deletion is not the work. Section 2b named ONE
reader that had to move first. It is not the only one.

## Why this had to be written down

Section 2b exists because `loadHookConfigMap` read `module_configs` directly, so dropping the
persistence would have removed every derived value from every hook at once. That reader was
found by diagnosing a live outage — not by looking for it. The obvious question, once fixed, is
whether it was the only one. It was not: there are **13 further sites** that read a derived
value out of that table, and each fails differently and mostly quietly.

`hooks/load-hook-config.ts` is now the pattern all of them want: take the manifest's declared
variables, find the ones the rows do not cover, fill from `readResolutionContext(...).selfConfig`.
Most of the list below is "this site predates that helper".

## The sites that break

Ranked by consequence. Every entry names what it would need instead.

Entries marked *(verified by reading)* were confirmed against the source directly rather than
taken from a search sweep. That covers everything except the two entries below marked latent or
cosmetic, and it is how the one false positive at the end of this document was caught — so
treat an unmarked claim as needing the same check before acting on it.

### 1. `variables/context.ts` — the capability `$self:` resolution *(verified by reading)*

The worst, because it is cross-module and completely silent. Building a consumer's context
resolves `$self:` references inside a *provider's* published capability data using only that
provider's raw config rows. When a provider publishes a derived value — `technitium` and
`knot-unbound-internal` both publish `dns_ingress_ip: $self:dns_ingress_ip`
(`source: infrastructure`), `forgejo` publishes `forge_fqdn: "$self:forgejo_fqdn"` — every
consumer of `dns_internal` / `source_forge` gets either `undefined` or the literal string
`"$self:dns_ingress_ip"` in its templates.

**Needs:** the provider's *resolved* `selfConfig`, not its rows. Note this is directly
re-entrant — it sits inside the capability loop of `assembleResolutionContext` — so it needs a
recursion guard or a narrower "recompute derived selfConfig for module X" helper.

### 2. `ansible/inventory.ts` — `buildHostVars` / `extractInventoryHost` *(verified by reading)*

`buildHostVars` dumps every config row into Ansible `host_vars`. Every variable that is not
`source: user` disappears: `{{ gateway }}`, `{{ vlan }}`, `{{ dmz_subnet }}`, `{{ app_gateway }}`,
`{{ lxc_template }}` all render empty, and Ansible fails late and confusingly. This is the same
class as 2b — an entire delivery path fed by a raw select — for the Ansible half of the system.

**Needs:** the same merge `load-hook-config.ts` does, with the raw rows layered for type fidelity.

### 3. `services/infrastructure-variable-resolver.ts` *(verified by reading)*

The one loud failure in the list, which is a mercy. `resolveInfrastructureVariables` reads
`vmid` and `target_ip` — both `source: infrastructure` — and throws
`IPAM allocation not found for module X. Run 'celilo module generate X' first.` when either is
absent. That is every Proxmox deploy, with an error naming a command that will not help.

**Needs:** the IPAM allocation itself, or the `__ipam_vmid` / `__ipam_container_ip` bookkeeping
rows the generator already writes, rather than the `vmid` / `target_ip` config rows.

### 4. `templates/generator.ts` — the `dns_ingress_ip` allocation guard *(verified by reading)*

`getModuleConfigValue(moduleId, 'dns_ingress_ip', db)` is the ONLY idempotence guard on an IPAM
allocate-**and-reserve**. Once it always returns null, every `module generate` on `technitium`
or `knot-unbound-internal` burns a freshly reserved address out of the `internal` subnet and
**moves the resolver's DNAT ingress address**.

Worth stating plainly: that is the 2026-08-14 failure again. Internal clients reach the resolver
through a fixed ingress address; moving it silently is how they stop resolving. This change
would reintroduce the outage it was written to prevent, on a timer, at every generate.

**Needs:** read it back from the resolution context, or treat the IPAM reservation table as the
source of truth and look up this module's existing reservation.

### 5. `services/deployed-systems.ts` — `recordDeployedSystemForModule` / `backfillModuleSystems` *(verified by reading)*

These *write* `module_systems` — the canonical address model — from `target_ip` / `ip.primary`
rows. Worth stating precisely, because the two infrastructure kinds differ:

- **container_service deploys break.** `target_ip` comes from IPAM and is
  `source: infrastructure`; with no row the function hits `if (!ip) return []` and records
  nothing.
- **machine-pool deploys degrade rather than fail.** There is a third fallback to the assigned
  machine's own `ipAddress`, which is not a config row and survives.

That asymmetry matters for how this gets tested: **every e2e suite deploys onto the machine
pool**, so the fallback covers them and a green cele2e run would say nothing about the
container path. The same shape as the 2026-08-14 defect — a gate that structurally cannot see
the case that breaks.

When it does return nothing, it empties two paths that look safe on their own:
`buildHostVars`'s `target_ip` injection and `extractInventoryHost`'s, both of which read
`module_systems`.

**Needs:** the deploy path should hand the resolved IP in-process; `backfillModuleSystems`
should use the resolution context.

### 6. The required-variable gates — `deploy-validation.ts`, `templates/generator.ts`, `cli/commands/module-generate.ts`, `cli/commands/status.ts` *(deploy-validation verified by reading)*

All four ask "is there a row for this variable?" for variables sourced `capability` or `system`.
`deploy-validation.ts` is the worst because its output drives the deploy **interview**: the
operator would be prompted to hand-type `forge_fqdn` and `dmz_subnet` — values celilo derives,
and which task 3 will simultaneously make un-settable. `deploy-preflight.ts` already gets this
mostly right (it excuses `derive_from` and `default`) and is the model.

**Needs:** resolve once via `readResolutionContext` and test `selfConfig[name]`; consult
`module_configs` only for `source: user` with no `derive_from`.

### 7. `services/deploy-planner.ts` — `extractTargetHost` *(verified by reading)*

All three IP candidates (`target_ip`, `ip.primary`, `vps_ip`) are infrastructure-sourced, and
there is no `module_systems` fallback here, so `ip` stays `''` and the SSH target becomes
`root@` — a malformed host, not a wrong one.

**Needs:** `getModuleSystems(moduleId, db)[0].ipv4_address`, which `buildHostVars` already uses.

### 8. Three more copies of the raw-rows hook-context pattern *(verified by reading)*

`services/module-deploy.ts` (the `validate_config` context), `services/backup-create.ts` and
`services/backup-restore.ts` (`buildModuleContext`) each build a hook config map from raw rows
and never got the merge. Any hook body reading a derived variable gets `undefined`.

That these are a copy-paste gap rather than a decision is evidenced within the same file: the
two `on_install` sites in `module-deploy.ts` already overlay `buildResolutionContext(...).selfConfig`.

**Needs:** delete the inline maps and call `loadHookConfigMap`.

### 9. `services/module-deploy.ts` — the `ip.primary` passed to `container_created` *(verified by reading)*

Read from the `ip.primary` row and passed to providers' hooks (namecheap's IP allow-listing among
them). Becomes `''` silently.

### 10. `services/proxmox-state-recovery.ts` *(verified by reading)*

Its "do we already have `vmid` and `target_ip`?" short-circuit stops firing, so the
tfstate-parsing recovery path runs on every deploy — and then **writes `vmid` / `target_ip` back
into `module_configs`**, quietly reintroducing the derived rows this change removes.

**Needs:** a decision about whether this function survives at all.

### 11. `variables/computed/provider-lookup.ts` — latent

The `self.` namespace it builds from raw rows is unused by any shipped `computed:` expression
today (namecheap's is `keys(secret.ddns_passwords)`). It is a general-purpose evaluator lookup
and the failure mode is a swallowed "could not be resolved", so it will be found late.

## One reported break that is NOT one

`services/firewall-reach.ts` reads `firewall_ip` to enumerate firewall providers, and a
fail-open security audit would be a serious finding. It is not one: `modules/iptables/manifest.yml`
declares `firewall_ip` as **`source: user`** with `derive_from: "$machine:ipAddress"`, and
`$machine:` derives are answered by the config interview rather than by template resolution. The
row is operator config and survives.

It is recorded here because it shows where the boundary actually falls, and that boundary is not
obvious: **`derive_from` does not imply derived.** Any migration that deletes rows by
"has a `derive_from`" rather than by "source is not `user`" would delete this one and blind the
trusted-sources audit. The distinction is load-bearing and belongs in the migration's test.

## What this means for task 2.2

The task list says 2.2 is "remove the derived-value persistence block". On this evidence it is
not. The honest shape is closer to:

> Route every consumer of derived config through the resolution context, THEN stop persisting.

That is the same sequencing section 2b established — reader first, persistence second — applied
to the twelve readers 2b did not know about. Doing it the other way round breaks the Ansible
path, the deploy path, IPAM reservation, and the deploy interview simultaneously, and most of
them fail quietly.

**This is a scope change against an approved plan, so it is a decision for the operator, not
one to make in code.** The plausible options, with no recommendation attached to the ones that
are not mine to pick:

1. **Sequence it.** Land the readers in reviewable groups (Ansible path; deploy/IPAM path;
   validation gates; the three hook-context copies), each with its own gate, and land the
   persistence removal last. Slowest, and the only order in which every step is independently
   verifiable.
2. **Do 1 and 3 only** — the `source` column, the CLI surface — and leave the persistence in
   place for now. The column and the CLI rejection are independently valuable and carry none of
   this risk. 2.2 then becomes its own change with this audit as its scope.
3. **All at once.** Not advisable given that four of the failure modes are silent and one
   reintroduces the outage that motivated the change.
