## Why

celilo's Proxmox placement is blind: deploying a fresh LXC picks a node with **zero
awareness of that node's free memory or health**. This caused a real multi-service
outage — a 4 GB container was placed on an already-marginal node, which thermal-tripped
and took a healthy co-located app down with it. Compounding this: the module manifest's
size is treated as a **fixed spec, not a default**, so resizing means editing +
republishing the module and even then a re-deploy plans a **destructive terraform
REPLACE** instead of an in-place resize; celilo's recorded placement **drifts from
reality** (it trusts stale DB rows instead of asking Proxmox); and there is **no way to
move an LXC between nodes** without manual `pct migrate`.

The throughline: module `requires.system` should be a suggested starting point, not a
straitjacket; placement and resizing must be capacity-aware, in-place, and operator-driven
without fear; and **Proxmox — not a stale DB row — is the source of truth** for where
things live and how much room exists.

**Overlap note:** this change shares Phase 0 (`requires.machine` → `requires.system`
manifest rename) with `container-services-and-machine-pool`. The rename is the correct
name for a module's host-size floor and is a prerequisite for the override model here;
whichever change lands the rename first, the other consumes it.

## What Changes

- **Phase 0 rename** `requires.machine` → `requires.system` across the schema, every
  module manifest, the generator, and `$self:requires.machine.*` template refs.
- New shared `ProxmoxClient` that queries the Proxmox API for **live** node/storage/
  cluster state; celilo reconciles actual placement/size from Proxmox on read and **stops
  caching last-known reality** in the DB (drop stale `__infra_target_node` and the
  ambiguous `module_configs` memory/cores rows).
- **Capacity-aware placement**: a fit test with per-node configurable headroom margin,
  choosing the node with the most headroom; over-commit is hard-rejected by default with
  an `--allow-overcommit` escape hatch; the no-fit error offers the machine-pool path.
- **Node cordon** ("no new deployments") to exclude a fragile node from new placement and
  migrate-into even when it has headroom on paper.
- **In-place instance resize** with a persisted per-instance override (`instance_overrides`
  table) that survives re-deploy and feeds **both** terraform and ansible from one
  resolution (override → manifest default), applied via `pct set` / `pct resize` (grow-only).
- **Node migration** of an LXC to another node (manual or capacity-chosen target), restart-
  based (brief accepted downtime), reconciled against Proxmox.
- New CLI surface `celilo proxmox …` (resize / migrate / node list / node capacity /
  node cordon), with tab-completion + coverage tests; `module list` / `module status`
  show the resolved size (override vs default) and the real node.
- A **faithful Proxmox-API simulator** in cele2e exercising the full provision / capacity /
  resize / migrate path.

## Capabilities

### New Capabilities

- `proxmox-lifecycle`: capacity-aware Proxmox placement, in-place resize with persisted
  per-instance overrides, node cordon, and node migration — all reconciled against live
  Proxmox as the source of truth.

### Modified Capabilities

<!-- none: this introduces a new capability; the requires.system rename is shared with
     container-services-and-machine-pool and tracked there / in Phase 0 tasks below. -->

## Impact

- `schemas/module-manifest.schema.json` + every `modules/*/manifest.yml` + generator
  (Phase 0 rename of `requires.machine` → `requires.system`).
- Proxmox container-service provider + a new `ProxmoxClient` (live introspection).
- Generator: resolved size (override → manifest default) feeds terraform system spec **and**
  ansible host_vars from a single source.
- Deploy flow's node-selection / infrastructure-resolution step (capacity check + cordon).
- DB schema/migration: add `instance_overrides` and `proxmox_nodes`; drop stale
  `__infra_target_node` / `module_configs` size rows.
- New CLI commands (`celilo proxmox …`) + completion + coverage tests.
- Deploy replace-gate kept; depends on the terraform round-trip / in-place fix.
- cele2e Proxmox-API simulator (new first-class sim service).
- **Non-goals** (explicitly out of scope): live zero-downtime migration, disk shrink,
  DRS-style auto-rebalancing, anti-affinity, thermal/health-aware placement, non-Proxmox
  container services (DigitalOcean).
