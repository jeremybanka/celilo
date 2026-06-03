# Module Systems Addressing (0..N)

## Status

**Phase A + B shipped and e2e-green (2026-06-02).** A module relates to **0..N
deployed systems**, each with its own hostname and IPv4 address; `target_ip` is
**removed entirely** — gone from `module_configs`, templates, capability data,
inventory, hooks, and capability functions. Its only home is the `module_systems`
table, recorded at generate time and read via the `$infra:<name>` selector
(templates/capability-data) and `ctx.systems` (hooks/capability functions).
Verified: backend tsc 0, `check:modules` 0, 952 backend unit tests, and the
`technitium-pipeline` e2e (1 passed — technitium machine deploy registers
192.168.0.53 across both managed zones via the dns_internal capability function +
$infra: capability data; homebridge records its machine IP 10.0.20.20;
event-path register/deregister verified). Commits: 3263afc (A), 87ee07b (B1),
aa7ed5a (B2a), 7828b51 (B2b), f7e01c3 (e2e fix: pass ctx.systems to every
invokeHook caller).

**Phase C — partially shipped, rest on ice.** Part 1 (per-system
`system.created`/`destroyed` events + DNS-backfill iteration) shipped in
`472807d` — the event/read side is fully N-ready (behavior-identical for today's
single-system modules: 1 system → 1 event). Part 2 — the **N-system deploy
orchestration** (terraform `for_each`, `module_infrastructure` → 0..N rows,
N-host inventory, provisioning + recording N, and a synthetic 2-system e2e
fixture) — is **deferred by operator decision** and tracked as [[ISS-0012]]. The
architecture is N-ready everywhere except the deploy core's one-host assumption;
no module needs >1 host yet, so the provisioning implementation waits for a
focused session. So: N>1 is a shipped *architectural* feature; standing up N
hosts is the remaining *implementation*. Plus two harmless dead-write cleanups
(`proxmox-state-recovery`, `load-hook-config` fallback — nothing reads them).

Reviewed and approved by the operator (per ISS-0011 acceptance and the Design
Document Process in CLAUDE.md). Spun out of the ISS-0005 module-tsc gate, whose
last 8 errors were all `target_ip`-shaped — now cleared ([[ISS-0005]],
[[ISS-0011]]). Builds on the deployed-system identity layer used by event-driven
DNS ([[v2/EVENT_DRIVEN_HOOK_SUBSCRIPTIONS.md]],
[[v2/INTERNAL_DNS_DHCP_AND_SPLIT_HORIZON.md]]).

N>1 is a **first-class architectural feature built now**, not deferred — the goal
is to never have to re-design the addressing model.

## Context

Today the whole stack assumes **one module = one deployed system = one
`(hostname, target_ip)` pair**. That assumption is wired in at every layer:

- **Storage:** `target_ip`, `vmid`, `hostname` are scalar rows in `module_configs`.
- **Identity:** `getModuleHostAndIp(moduleId)` returns a single `SystemIdentity |
  null` (`system-identity.ts:24`).
- **Events:** `SystemCreatedPayload` is scalar `{module, hostname, targetIp}`
  (`celilo-events.ts`); `system.created.${module}` fires once per module.
- **Hooks:** `on_system_event` inputs are `{hostname?, target_ip?, op?}` — one host.
- **DNS backfill / firewall:** iterate *modules*, then take the one IP each
  (`dns-provider-backfill.ts:60`, `module-deploy.ts:945`).
- **Terraform:** every `main.tf.tpl` has exactly one hardcoded `proxmox_lxc`
  resource (`vmid = $self:vmid`, `ip = "$self:target_ip"`). No `count`/`for_each`.

This is wrong in both directions:

- **0 systems:** `namecheap` is an API-only registrar — no host, no IP. It works
  today only because it declares no `requires.machine` and `getModuleHostAndIp`
  happens to return `null`. The zero case is an accident, not a modeled state.
- **N systems:** a module that deploys, say, an app server *and* a db server has
  no way to express two addressed hosts.

### The deeper mismodel: deployment-state masquerading as config

`target_ip` is injected into `module_configs` at deploy time from six different
places (IPAM allocation, the machine branch, on_install, hook-config fallback,
Proxmox state recovery, the `__ipam_` intermediate). Modules then read it as
`config.target_ip`. But it is **not config** — config is the set of *declared
inputs* a user/operator provides (`manifest.variables.owns`/`imports`), which is
exactly what the module-types generator turns into `<Module>Config`. `target_ip`
is a *runtime fact produced by deploying* — deployment **state**, not input.

That conflation is the direct cause of the 8 remaining ISS-0005 errors:
`celilo-mgmt`, `forgejo`, and `celilo-apt-repo` read `config.target_ip`, but it's
not in their manifest, so it's not in the generated type — and the gate (rightly)
flags it. The modules that *don't* error (technitium, knot) only escape because
they **declare** `target_ip` as a manifest variable — i.e. they paper over the
mismodel by lying that a deploy-time fact is a user input.

```
modules/celilo-apt-repo/scripts/on_install.ts(42,30): Property 'target_ip' does not exist on type 'CeliloAptRepoConfig'
modules/celilo-mgmt/scripts/on_install.ts(95,16): Property 'target_ip' does not exist on type 'CeliloMgmtConfig'
modules/celilo-mgmt/scripts/on_install.ts(99,60): Property 'target_ip' does not exist on type 'CeliloMgmtConfig'
modules/forgejo/scripts/setup.test.ts(36,3):  'target_ip' does not exist in type 'ForgejoConfig'   (×5 across setup/teardown tests)
```

### Address timing differs by provider (and the terraform consequence)

`target_ip`'s timing is not uniform, which matters for the selector design:

- **Proxmox / machine:** the address is known *before* terraform runs. celilo
  IPAM-allocates the IP (or reads the machine's IP) and feeds it **into**
  terraform as a static input: `ip = "$self:target_ip"`, resolved at generate
  time. So for these, "deployed" is a misnomer — the address exists pre-apply.
- **DigitalOcean:** the address is assigned **by** terraform/DO and read back from
  `outputs.tf` *after* apply.

Because the selector that replaces `$self:target_ip` is consumed by terraform
templates *before* anything is deployed, it is named **`$infra:`** (the
infrastructure a module occupies), not `$deployed:`.

## User's Vision

From the operator (2026-06-02):

> "I'm a little confused about target_ip with respect to a module. I don't feel
> like this is necessarily 1:1. namecheap, for example, is a module that has no
> IP address associated with a deployed system. I could see SOME modules having
> >1 potentially deployed system… so it seems to me that target_ip should really
> be an array of 0 or more addresses."

And on scope: *"I want to support N>1 now as an architectural feature. I don't
want to have to re-design."*

So: model a module's deployed systems as a **collection (0..N)**, each addressed.
Everything downstream (DNS, firewall, inventory, events, terraform) iterates the
collection. **No singular convenience** — the array is always in front of you, so
neither module authors nor future-Claude can quietly assume N=1.

## Design Decisions

### D1. Separate "deployed systems" (state) from "config" (inputs); remove `target_ip`

A module's `<Module>Config` type covers **declared variables only** (no change to
the generator's inclusion rule). Deployed systems are a **separate, typed
surface** the framework injects into the hook context:

```ts
ctx.systems: DeployedSystem[]   // 0..N, the systems this module deployed onto
```

There is **no** `ctx.system` convenience. Hooks always work with the array
(`ctx.systems[0]`, `ctx.systems.map(...)`, etc.), which keeps the 0/1/N reality
visible at every call site. `target_ip` is **deleted** from `module_configs`, from
`<Module>Config`, and from every manifest that declared it.

### D2. The `DeployedSystem` shape

```ts
interface DeployedSystem {
  hostname: string;          // bare hostname — the per-system key (PK with module_id)
  ipv4_address: string;      // CIDR-stripped IPv4 — the canonical address
  zone: string;              // network zone: app | dmz | secure | internal | external
  infrastructure: {
    type: 'machine' | 'container_service';
    machineId?: string;      // machine-pool deploys
    serviceId?: string;      // container_service deploys (FK to container_services)
    vmid?: number;           // proxmox containers only
  };
}
```

- **No `role`.** Systems are keyed and identified by **`hostname`** — every system
  already has a unique hostname, so a separate discriminator is speculative.
- **No `cidr`.** CIDR is derived where needed (the terraform proxmox `network` block,
  Ansible inventory) by combining `ipv4_address` with the `zone`'s configured prefix
  length. Carrying it would be redundant denormalized state.
- **`zone`** is a real per-system fact (which isolated network the host sits in) and
  is what makes CIDR derivable; firewall/DNS also key off it.

**Terminology:** `container_service` = a provider celilo uses to *provision hosts
itself* (Proxmox, DigitalOcean), as opposed to a `machine` (an
operator-pre-provisioned box in the machine pool — see CLAUDE.md glossary).
`serviceId` is the FK to `container_services.id`, i.e. *which configured provider*
(a specific Proxmox host / DO account added via `celilo service add`) this system
was provisioned on. Machine deploys leave `serviceId`/`vmid` null and set
`machineId`.

### D3. Storage: a `module_systems` table

Replace the scalar `target_ip`/`vmid`/per-module `hostname` rows in
`module_configs` with a dedicated table:

```
module_systems(
  module_id     text,
  hostname      text,            -- bare hostname; per-system key
  ipv4_address  text,
  zone          text,            -- app | dmz | secure | internal | external
  infra_type    text,            -- 'machine' | 'container_service'
  machine_id    text null,       -- FK machines.id        (machine deploys)
  service_id    text null,       -- FK container_services.id (container_service deploys)
  vmid          integer null,    -- proxmox containers only
  PRIMARY KEY (module_id, hostname)
)
```

Populated at deploy by the infra resolver / IPAM / machine branch — the six
scattered `target_ip` write sites collapse into one `upsertDeployedSystem` path.
`getModuleHostAndIp` → `getModuleSystems(moduleId): DeployedSystem[]`. namecheap
yields `[]`. (Phase 0: zero customer data, destructive migration is fine — the
table is created fresh.)

### D4. `$infra:` capability/terraform selector

technitium exposes its address to the `dns_internal` capability via
`$self:target_ip` (`technitium/manifest.yml:33`). With `target_ip` gone, that
becomes a deployed-system reference under a new **`$infra:`** namespace, kept
distinct from `$self:` (this module's config) and `$system:` (system-wide config,
already taken):

```yaml
data:
  server:
    ip:       $infra:dns-int.ipv4_address      # by system name (== hostname stem)
    hostname: $infra:dns-int.hostname
```

`$infra:<name>.<field>` references a single named system's scalar field — usable
in `.yml.tpl`/hook-context paths where one system is meant.

**Terraform is different:** a `for_each` template needs the *whole collection*, not
a scalar. So terraform generation injects the systems as a terraform local/tfvars
(`local.systems`) and the template iterates:

```hcl
resource "proxmox_lxc" "system" {
  for_each = local.systems
  hostname = each.value.hostname
  vmid     = each.value.vmid
  network { ip = "${each.value.ipv4_address}/${each.value.zone_prefix}" ... }
}
```

i.e. the `$infra:` scalar selector covers `.yml`/hook references; terraform gets a
collection injection. Both derive from the same `module_systems` rows.

### D5. Per-system lifecycle events

`system.created`/`system.destroyed` are emitted **per system**, not per module. A
module deploying 2 systems emits 2 `system.created` events; DNS registers 2
records. namecheap emits 0. The event name stays `system.created.${module}` (so
existing subscriptions that match on module keep working); the payload identifies
*which* system by hostname:

```ts
interface SystemLifecyclePayload {
  module: string;
  hostname: string;      // which system
  ipv4_address: string;
}
```

DNS backfill and firewall exposure iterate `getModuleSystems()` rather than taking
a single IP.

### D6. Manifest declaration of systems: `requires.systems`

`requires.machine` (singular) is **replaced** by `requires.systems` (a list). Each
entry declares one system: a `name` (the bare hostname + per-system key, unique
within the module) and a `resources` spec. The nested key is `resources`, not
`machine`, because a system may be realized as a container *or* a machine.

```yaml
requires:
  systems:
    - name: app
      resources: { cpu: 2, memory: 2048, disk: 20, zone: app }
    - name: db
      resources: { cpu: 1, memory: 1024, disk: 10, zone: secure }
```

A single-system module declares one entry. Each entry IPAM-allocates its own
vmid/IP (Proxmox) or selects its own machine/DO host, and the terraform template
`for_each`es over them. The system's `hostname` derives from `name` (fully
qualified against the zone domain when needed).

## Implementation Plan

Three independently committable/testable phases. **A** clears ISS-0005 and lands
the runtime model; **B** adds N-system declaration + terraform `for_each`; **C**
adds per-system iteration end-to-end and proves N>1 in e2e.

### Phase A — runtime model + remove `target_ip` (clears ISS-0005)
1. `module_systems` table; `deployed-systems.ts` with `getModuleSystems()` /
   `upsertDeployedSystem()`.
2. Collapse the six `target_ip` write sites into one `upsertDeployedSystem` call
   (IPAM, machine branch, on_install, hook-config fallback, Proxmox recovery, the
   `__ipam_` intermediate). In Phase A every current module still yields exactly
   one system (its existing hostname), but through the collection API.
3. Hook executor injects `ctx.systems` (no `ctx.system`).
4. Delete `target_ip`/`vmid` from `module_configs` writes and from generated
   `<Module>Config` types; drop the declared `target_ip` variable from technitium
   and knot manifests.
5. Migrate the 8 read sites + other consumers: `config.target_ip` →
   `ctx.systems[…].ipv4_address`. `getModuleHostAndIp` → `getModuleSystems`.
6. `$infra:` scalar selector; rewrite technitium/knot capability data.
7. Ansible inventory derives `ansible_host` from a system's `ipv4_address`.
8. Gate flips green → wire `check:modules` as a hard publish blocker; resolve
   [[ISS-0005]].

### Phase B — `requires.systems` + terraform N-LXC
9. Manifest schema: `requires.systems` replaces `requires.machine`; migrate every
   module manifest.
10. IPAM allocates per declared system; terraform generation emits `for_each` with
    a `local.systems` collection injection; CIDR derived from `ipv4_address` + zone
    prefix.

### Phase C — per-system events + iteration + N>1 e2e
11. **(SHIPPED — `472807d`)** Per-system `system.created`/`destroyed` (D5/D6);
    DNS backfill iterates `getModuleSystems()`. Behavior-identical for
    single-system modules; the event/read side is N-ready.
12. **(ON ICE — [[ISS-0012]])** The N-system deploy orchestration: terraform
    `for_each`, `module_infrastructure` → 0..N rows, N-host inventory,
    provisioning + recording N hosts, per-system firewall exposure, and a
    synthetic 2-system fixture proving 2 DNS records register + deregister in
    e2e. Deferred — it rewrites the deploy core's one-host assumption and has no
    consumer yet. The architecture is N-ready; this is the provisioning.

### Phasing refinement (discovered during Phase A implementation, 2026-06-02)

Phase A landed the **runtime** layer: `module_systems` + `ctx.systems`, hooks off
`config.target_ip`, ISS-0005's 8 (all-hook) errors cleared and the gate green
(commit 3263afc). But `target_ip`'s *remaining* uses are all **generate-time** —
Terraform `$self:target_ip`/`$self:vmid`, manifest capability data, Ansible
host_vars. Their replacement is the `$infra:<name>` selector, and `<name>` only
exists once `requires.systems[].name` does. So **full `target_ip` removal folds
into Phase B**, not a separate Phase A slice — doing it earlier would mean
inventing a nameless handle and reworking every template twice. Phase B therefore
becomes the single deploy-critical slice that introduces `requires.systems` + the
`name` handle + `$infra:` + Terraform `for_each` + records systems **at generate
time** (so `$infra:` resolves in templates) + deletes `target_ip` everywhere.

**Data-model refinement (Phase B):** templates reference a system by a *stable,
authoring-time* handle, which is `requires.systems[].name` — distinct from the
*runtime* `hostname` (user/well-known-assigned, possibly dynamic). So
`module_systems` gains a **`name`** column and is keyed **`(module_id, name)`**;
`hostname` becomes a data field. `DeployedSystem` gains `name`. `$infra:<name>.…`
resolves by name; DNS / events use `hostname`. (This supersedes the Phase-A
"key by hostname, no name" note in D2/D3 — Phase A had no template handle to
serve, so hostname-keying sufficed; Phase B needs the static handle.)

## Testing Strategy

- **Unit:** `getModuleSystems` for 0/1/N; the collapsed `upsertDeployedSystem` path
  for machine vs container; CIDR derivation from `ipv4_address` + zone.
- **Module gate:** `bun run check:modules` green (the 8 errors gone, none new) —
  becomes a hard publish blocker at the end of Phase A.
- **e2e (Phase A/B):** existing `technitium-pipeline` stays green — technitium (its
  own system), homebridge (machine deploy → its real IP, already proven by
  [[ISS-0008]]), namecheap (0 systems, no DNS self-record).
- **e2e (Phase C):** a 2-system fixture module → 2 DNS records, both deregister.

## Migration / Back-compat

Phase 0 (zero customer data, destructive migrations allowed). `module_systems` is
created fresh; no data preservation. `requires.machine` → `requires.systems` and
the `config.target_ip` → `ctx.systems[…]` script changes are mechanical across the
sites in Critical Files. No external operators to notify.

## Critical Files

**New:**
- `apps/celilo/src/db/schema.ts` — `module_systems` table.
- `apps/celilo/src/services/deployed-systems.ts` — `getModuleSystems`,
  `upsertDeployedSystem`.
- `v2/MODULE_SYSTEMS_ADDRESSING.md` — this doc.

**Modified (backend):**
- `services/system-identity.ts` — `getModuleHostAndIp` → `getModuleSystems`.
- `variables/context.ts` — IPAM/machine branch writes a system, not `target_ip`.
- `services/module-deploy.ts` — on_install/system.created emit per system.
- `services/infrastructure-variable-resolver.ts`, `proxmox-state-recovery.ts`,
  `hooks/load-hook-config.ts`, `templates/generator.ts` — drop `target_ip` writes.
- `ansible/inventory.ts` — `ansible_host` from a system.
- `services/celilo-events.ts`, `services/dns-provider-backfill.ts` — per-system.
- `manifest/schema.ts` — `requires.systems`; the `$infra:` selector resolver.
- `templates/generator.ts` — terraform `for_each` + `local.systems` injection (B).
- hook executor — inject `ctx.systems`.

**Modified (modules) — the read sites:**
- `celilo-mgmt`, `celilo-apt-repo`, `forgejo` (+ tests) — the 8 errors.
- `technitium`, `knot-unbound-internal` — drop declared `target_ip`, use `$infra:`.
- `authentik`, `npm-cache-node` — `config.target_ip` casts → `ctx.systems[…]`.
- all modules — `requires.machine` → `requires.systems` (Phase B).

## Related

- [[ISS-0011]] — this issue. [[ISS-0005]] — the gate this unblocks.
- [[ISS-0008]] — machine-deploy IP (resolved); its machine-branch write becomes
  the machine path of the collapsed `upsertDeployedSystem`.
- [[ISS-0007]] — "no surprises" (no silent singular convenience).
- [[v2/EVENT_DRIVEN_HOOK_SUBSCRIPTIONS.md]], [[v2/INTERNAL_DNS_DHCP_AND_SPLIT_HORIZON.md]].
