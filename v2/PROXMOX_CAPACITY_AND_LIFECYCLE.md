# Proxmox Capacity, Resizing & Migration

**Status:** Reviewed (operator comments incorporated 2026-06-07) — ready to break into work.
**Author:** Claude + psbanka, 2026-06-07
**Related issues:** [[ISS-0055]] (terraform re-deploy = destructive replace),
[[ISS-0056]] (celilo-native reboot), [[ISS-0057]] (safe first-class resize),
[[ISS-0026]] (e2e Proxmox-API simulator), [[ISS-0058]] (thermal/health-aware
placement — split out of this design).
This doc is the umbrella design those feed into, plus capacity-aware placement,
node cordon, and node migration.

---

## Context

The celilo-mgr migration ended with a real outage that exposed how rigid and
blind celilo's Proxmox placement is today:

- Deploying **forgejo** (a fresh 4 GB LXC) put it on **node2** with **zero
  awareness of node2's free memory or health**. node2 was an already-marginal HP
  EliteDesk; the new container + its apt install pushed the CPU past its thermal
  limit → **node2 thermal-tripped (HP code 4.2) and went down**, taking
  **lunacycle** (a healthy app that also lived on node2) with it. A blind
  placement decision caused a multi-service outage.
- The module manifest's machine spec (cpu/memory/disk) is treated as a **fixed
  spec, not a default**. Bumping authentik 1 GB → 4 GB meant editing the module +
  re-publishing, and even then a re-deploy planned a **destructive terraform
  REPLACE** ([[ISS-0055]]) instead of an in-place resize. The only safe lever was
  a manual hypervisor `pct set`.
- celilo's recorded placement **drifts from reality**: it had authentik on
  `node2`, but the LXC actually lives on `node3` (found only by grepping
  `/etc/pve/nodes/*/lxc/*.conf`). celilo trusts stale DB records instead of
  asking Proxmox.
- There is **no way to move an LXC between nodes** — e.g. off a failing/thermal
  node, or to make room — without manual `pct migrate`.

The throughline: **module specs should be suggested starting points, not a
straitjacket; placement and resizing must be capacity-aware, in-place, and
operator-driven without fear; and Proxmox — not a stale DB row — is the source of
truth for where things are and how much room exists.**

## Terminology fix (Phase 0): `requires.machine` → `requires.system`

The manifest field is currently `requires.machine` (`schemas/module-manifest.schema.json`).
That's a misnomer: in celilo, **`machine`** means a specific thing (an
operator-pre-provisioned machine-pool entry), whereas a module has **no opinion**
about whether it lands on a bare-metal machine or an LXC — it just needs a
**system** to host it. Per celilo's own terminology rules, this field must be
**`requires.system`**.

**This rename is Phase 0 of this work** (operator decision): a breaking change
across the schema, every module manifest, the generator, and the
`$self:requires.machine.*` template references. Done first so the rest of the
design builds on the correct name. The doc below uses `requires.system`.

## Goals

1. **Capacity pre-checking** — never place or grow an LXC beyond a node's real
   free capacity (RAM/CPU/disk, with headroom). No more accidental node crashes.
2. **Instance resizing with a DB-stored override** — manifest size is a default;
   an operator can resize a deployed instance, the new size is persisted as a
   per-instance override that **survives re-deploy**, and the change is applied
   **in place** (no destroy/recreate, no data loss).
3. **Move LXCs between nodes easily** — a first-class migrate that relocates an
   instance to another node (manual target or capacity-chosen), updating celilo's
   intent and reconciling against Proxmox.
4. **High-fidelity e2e** — the entire provisioning / capacity / resize / migrate
   path is exercised against a **faithful Proxmox simulator** in cele2e
   ([[ISS-0026]]), in the same spirit as the existing internet/DNS/ACME sims:
   real API behavior that can push back, not mocks that always say "yes." A
   feature isn't done until the sim covers it.

Plus: a **node cordon** ("no new deployments") so a fragile node can be excluded
even when it has headroom on paper.

## Non-Goals (for this design)

- Live (zero-downtime) LXC migration — Proxmox LXC migration is restart-based;
  brief downtime is **accepted** (call it out per-op).
- Disk **shrink** (LVM/Proxmox can't shrink safely) — grow-only.
- A full scheduler / DRS-style auto-rebalancing — placement is "pick a node with
  room," not continuous optimization (later phase).
- **Anti-affinity** (don't co-locate a module with its own dependency) — future.
- **Thermal/health-aware placement** — split into [[ISS-0058]] (needs node-side
  sensors beyond the base Proxmox API). This design's capacity check would already
  have refused piling a 4 GB LXC onto a near-full node.
- Non-Proxmox container services (DigitalOcean, etc.) — Proxmox first; the
  abstractions should generalize but DO isn't in scope here.

## User's Vision (operator's words)

> "I don't want to be afraid of resizing a machine if we need to. The modules we
> ship with celilo should be *suggested starting points*, but you shouldn't need
> to go through these kinds of hoops to make it happen… resizing should be
> something we store in the celilo db as an override so that if we redeploy it
> doesn't mess up." Plus: capacity pre-checking, and the ability to move LXCs
> around nodes easily.

---

## Design

### Foundation: Proxmox is the source of truth (live introspection)

A shared `ProxmoxClient` (in the container-service layer) that queries the
Proxmox API for live state, used by every feature:

- `GET /nodes` + `GET /nodes/<n>/status` → per-node total/used/free **memory**,
  **CPU** (cores, load), **uptime**, online/offline.
- `GET /nodes/<n>/storage` → free space on the target storage (for disk).
- `GET /cluster/resources?type=vm` → authoritative **vmid → node** map and each
  LXC's configured size.

**The DB stores *intent*, Proxmox reports *reality* (operator decision).**
Concretely:
- **Keep** operator intent in the DB — the override table (target node + sizes,
  cordon flags). This is what celilo *wants*.
- **Drop** the stale "reality" fields celilo currently records and then trusts:
  `__infra_target_node` and the ambiguous `module_configs` `memory`/`cores` rows.
  These drift (authentik recorded node2, lives on node3) and caused the
  4096-vs-1024 split. **No last-known-reality is cached in the DB.**
- **Always reconcile actual placement/size live from Proxmox on read** (node a
  thing is on, what size it actually is). Nothing in the DB pretends to know
  reality.

### (a) Capacity pre-checking + node selection

**At placement (deploy) and at resize/migrate**, before any write:

1. Resolve candidate nodes for the instance's zone from the container-service,
   **excluding cordoned nodes** (see below).
2. Query each candidate's free RAM/CPU/disk via `ProxmoxClient`.
3. **Fit test with headroom**: `requested ≤ free − margin`. The **margin is
   per-node configurable** (operator decision) — each node carries its own
   headroom setting (a conservative default, tighter on beefy nodes, generous on
   fragile ones), with a global fallback.
4. **Node selection** is capacity-aware: choose a node that fits and isn't
   cordoned, preferring the one with the most headroom. Today's blind choice is
   replaced.
5. If **no Proxmox node fits**, the error is actionable **and offers the
   machine-pool path** (celilo's universal infra abstraction — a module can land
   on a machine, not just an LXC):
   `No node in zone 'app' has 4096 MB free (node2: 900 MB; node3: 5 GB free, need
   4 GB+margin). Options: free space, resize the request, add a node, or target a
   machine from the pool (celilo machine list).`
6. **Over-commit policy (operator decision): hard-reject by default**, with an
   explicit `--allow-overcommit` escape hatch.

This single check would have prevented the node2 outage outright.

#### Node cordon ("no new deployments") — operator request

A node can be **cordoned** so celilo will not place new instances on it or
migrate anything *into* it — even if it has headroom on paper. For a fragile node
like node2, "don't push it" beats "the math says it fits."

- `celilo proxmox node cordon <node>` / `uncordon <node>`; cordon state stored in
  the celilo DB (a node-attributes row), shown in `proxmox node list`.
- Cordon **blocks new placement and migrate-into**; it does **not** block
  in-place resize or reboot of instances already on the node (those are managing
  what's already there, not adding load) — though the operator can also migrate
  things *off* a cordoned node.
- [[ISS-0058]] can later **auto-cordon** a node on sustained unhealth.

### (b) Instance resize with a persisted override

**Model:** manifest `requires.system` = **default**, used only at first
provision. A **per-instance override** persisted in the celilo DB wins everywhere
thereafter.

- New dedicated table `instance_overrides` (operator: "up to you" → dedicated
  table; it's cleaner and travels in the backup). NULL field = "use manifest
  default."
- **Resolution order (single source, fixes today's split):** override → manifest
  default. The resolved value feeds **both** the terraform system spec **and** the
  ansible host_vars (today terraform used 4096 while ansible host_vars still said
  1024 — that inconsistency goes away).
- **CLI:** `celilo proxmox resize <instance> [--memory N] [--cores N] [--disk N]`.
  Runs capacity pre-check (a), then applies **in place**:
  - memory/cores → Proxmox API `pct set` (LXC applies live via cgroup; reboot
    only if required — wire to [[ISS-0056]]).
  - disk → in-place grow (`pct resize`); refuse shrink.
- **Persist** the new size to `instance_overrides` so the next `module deploy`
  uses it and does **not** revert to the manifest spec or trigger a replace.
- **State reconcile:** after the live change, terraform state must agree so the
  next deploy plans `No changes` — depends on resolving [[ISS-0055]] (make the
  generated tf round-trip / in-place, or have resize bypass terraform for mutable
  attrs and reconcile state afterward).

### (c) Move LXCs between nodes

- **CLI:** `celilo proxmox migrate <instance> --to <node>` (or `--auto` to pick a
  capacity-fitting, non-cordoned node via (a)).
- **Mechanism:** Proxmox API LXC migrate (`POST /nodes/<src>/lxc/<vmid>/migrate`,
  `target=<node>`). LXC migration is restart-based → **brief downtime, accepted**
  (operator decision); report it and confirm-unless-`--yes`.
- **Capacity pre-check** the target node first (a); refuse a cordoned target.
- **Persist** the new node to the override (`target_node`) and reconcile against
  Proxmox so the recorded intent and reality agree (this also cures the
  node2/node3 drift class).
- **Use cases:** evacuate a failing/thermal node (exactly node2 today), make room,
  rebalance.

### Cross-cutting decisions

1. **In-place / restart, never destroy-recreate.** Resize and migrate must not go
   through the destructive terraform REPLACE path. Either fix the generated tf to
   be import-clean ([[ISS-0055]]), or route these lifecycle ops through a
   dedicated Proxmox-API path that then reconciles terraform state. Keep the
   deploy's existing **replace-gate** (it saved us — it refused the destructive
   authentik replace).
2. **Safety rails, minus the hoops.** Confirm disruptive ops (resize-with-reboot,
   migrate) unless `--yes`; never operate blindly on the celilo management host;
   capacity pre-check + cordon prevent bad placements. The point is to remove
   *fear and manual hypervisor access*, not the guardrails.
3. **Intent is authoritative + portable.** Overrides + cordon state live in the
   celilo DB → they travel in the backup envelope (so a migrated/restored
   management plane keeps the operator's sizing and cordons). Manifest stays the
   suggested default; reality always comes from Proxmox.

---

## Data model

```
instance_overrides
  module_id        TEXT     -- e.g. 'authentik'
  instance_key     TEXT     -- instance identifier (single-instance: = module_id)
  cores            INTEGER  -- NULL = manifest default
  memory_mb        INTEGER  -- NULL = manifest default
  disk_gb          INTEGER  -- NULL = manifest default; grow-only
  target_node      TEXT     -- NULL = capacity-chosen
  updated_at       INTEGER
  PRIMARY KEY (module_id, instance_key)

proxmox_nodes              -- celilo-side node attributes (intent), NOT reality
  node             TEXT PRIMARY KEY
  cordoned         INTEGER  -- 0/1, "no new deployments"
  headroom_margin  TEXT     -- per-node margin (e.g. '1024MB' or '15%'); NULL = global default
  updated_at       INTEGER
```
Dropped: the stale `__infra_target_node` and ambiguous `module_configs`
`memory`/`cores` rows — actual node + size come from Proxmox on read.

## CLI surface (`celilo proxmox` — reserve `machine` for its celilo meaning)

```
celilo proxmox resize   <instance> [--memory N] [--cores N] [--disk N] [--yes] [--allow-overcommit]
celilo proxmox migrate  <instance> (--to <node> | --auto) [--yes]
celilo proxmox node list                 # nodes: free RAM/CPU/disk, online, cordon, margin
celilo proxmox node capacity <zone>      # what would fit where
celilo proxmox node cordon <node> | uncordon <node>
```
`module list` / `module status` also show the resolved size (override vs default)
and the real node (reconciled from Proxmox). All commands get tab-completion +
coverage tests.

## Implementation plan (phased)

0. **Rename `requires.machine` → `requires.system`** — schema + every module
   manifest + generator + `$self:requires.machine.*` template refs. Breaking;
   done first.
1. **Proxmox introspection** — `ProxmoxClient` (node status / storage /
   cluster-resources); `celilo proxmox node list`; reconcile vmid→node from
   Proxmox; drop the stale DB reality fields. *Read-only foundation.*
2. **Capacity-aware placement + cordon** — node selection uses (1) + fit test +
   per-node headroom; over-commit hard-reject + `--allow-overcommit`; cordon
   flag excludes nodes; machine-pool path surfaced when no node fits. *This alone
   prevents the node2-class outage.*
3. **Override model + `celilo proxmox resize`** — `instance_overrides` table;
   single resolution (override → default) feeding tf **and** ansible; in-place
   `pct set`/`pct resize`; persist; reconcile state. Depends on [[ISS-0055]];
   folds in [[ISS-0056]] for reboot-if-needed.
4. **`celilo proxmox migrate`** — Proxmox migrate API; capacity-checked,
   non-cordoned target; persist node override; reconcile.
5. **Polish** — `node capacity`, docs, completions. (Thermal/health → [[ISS-0058]].)

## Testing strategy

- **Full Proxmox simulator in cele2e ([[ISS-0026]], operator decision).** The
  e2e harness is Docker-topology, not Proxmox, so it can't drive real `pct`. We
  build a Proxmox-API **simulator** as a first-class cele2e service (nodes with
  configurable capacity, LXC create/resize/migrate, vmid→node map) so the whole
  provisioning + capacity + resize + migrate path is exercised end-to-end against
  a faithful API — same philosophy as the existing internet/DNS/ACME sims. This
  supersedes the earlier "mock vs staging vs manual" question.
- **Unit:** placement/fit algorithm, per-node headroom math, override-resolution
  (override→default for both tf + ansible), cordon exclusion, state-reconcile —
  all pure.
- **Regression gates (in the sim):** capacity over-commit is rejected; a cordoned
  node is never selected; `proxmox resize` plans an in-place change (0 destroy);
  re-deploy of an unchanged instance plans `No changes`; `proxmox migrate` moves
  the LXC and the recorded node matches Proxmox afterward.

## Critical files (orientation, not exhaustive)

- `schemas/module-manifest.schema.json` + every `modules/*/manifest.yml` + the
  generator (Phase 0 rename).
- Proxmox container-service provider + a new `ProxmoxClient`.
- The generator (manifest `requires.system` + override → terraform + ansible
  host_vars).
- The deploy flow's node-selection / infrastructure-resolution step.
- New CLI commands (`celilo proxmox …`) + completion.
- DB schema/migration: `instance_overrides`, `proxmox_nodes`; drop stale
  `__infra_target_node` / `module_configs` size rows.
- The deploy replace-gate (keep) + the [[ISS-0055]] terraform round-trip fix.
- cele2e Proxmox simulator ([[ISS-0026]]).

## Resolved decisions (from operator review, 2026-06-07)

- **Phase 0 rename** `requires.machine` → `requires.system` (folded into this work).
- **DB:** keep intent (overrides + cordon), drop stale reality, reconcile from Proxmox.
- **Node cordon** ("no new deployments") added for fragile nodes.
- **CLI** prefixed `celilo proxmox …` (reserve `machine`).
- **No-fit error** offers the machine-pool path too.
- **Headroom margin:** per-node configurable. **Over-commit:** hard-reject +
  `--allow-overcommit`. **Migration downtime:** restart-based, accepted.
- **`instance_overrides`:** dedicated table.
- **e2e:** full Proxmox simulator in cele2e ([[ISS-0026]]).
- **Deferred:** thermal/health-aware placement → [[ISS-0058]]; anti-affinity → future.
