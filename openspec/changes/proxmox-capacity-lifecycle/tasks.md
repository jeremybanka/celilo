## 1. Phase 0 — `requires.machine` → `requires.system` rename

- [ ] 1.1 Rename the field in `schemas/module-manifest.schema.json`
- [ ] 1.2 Update every `modules/*/manifest.yml` to `requires.system`
- [ ] 1.3 Update the generator and all `$self:requires.machine.*` template references
- [ ] 1.4 Delete the old name everywhere (type, schema, reads, writes, tests) — no fallback alias

## 2. Proxmox introspection (read-only foundation)

- [ ] 2.1 Add a shared `ProxmoxClient` in the container-service layer (node status, storage, cluster-resources)
- [ ] 2.2 Reconcile vmid → node and actual size live from Proxmox on read
- [ ] 2.3 Drop stale DB reality fields: `__infra_target_node` and `module_configs` memory/cores rows
- [ ] 2.4 `celilo proxmox node list` — free RAM/CPU/disk, online, cordon, margin

## 3. Capacity-aware placement + cordon

- [ ] 3.1 Node selection: candidate nodes for the zone, excluding cordoned nodes
- [ ] 3.2 Fit test with per-node configurable headroom margin (global fallback default)
- [ ] 3.3 Prefer the fitting node with the most headroom
- [ ] 3.4 Over-commit hard-reject by default; add `--allow-overcommit` escape hatch
- [ ] 3.5 No-fit error is actionable and offers the machine-pool path (`celilo machine list`)
- [ ] 3.6 `proxmox_nodes` table + `celilo proxmox node cordon <node>` / `uncordon <node>`
- [ ] 3.7 `celilo proxmox node capacity <zone>` — what would fit where

## 4. Instance resize with persisted override

- [ ] 4.1 Add `instance_overrides` table (cores / memory_mb / disk_gb / target_node; NULL = manifest default)
- [ ] 4.2 Single resolution order (override → manifest default) feeding terraform spec AND ansible host_vars
- [ ] 4.3 `celilo proxmox resize <instance> [--memory N] [--cores N] [--disk N] [--yes] [--allow-overcommit]`
- [ ] 4.4 Apply in place: memory/cores via `pct set`; disk via `pct resize` (grow-only, refuse shrink)
- [ ] 4.5 Run capacity pre-check before applying
- [ ] 4.6 Persist the new size so the next `module deploy` uses it and does not plan a replace
- [ ] 4.7 Reconcile terraform state so the next deploy plans `No changes`

## 5. Node migration

- [ ] 5.1 `celilo proxmox migrate <instance> (--to <node> | --auto) [--yes]`
- [ ] 5.2 Proxmox migrate API; capacity-check the target; refuse a cordoned target
- [ ] 5.3 Confirm the accepted brief downtime unless `--yes`
- [ ] 5.4 Persist the new node to the override and reconcile against Proxmox

## 6. Presentation + completion

- [ ] 6.1 `module list` / `module status` show resolved size (override vs default) and the real node
- [ ] 6.2 Add tab-completion for all `celilo proxmox …` commands + coverage tests

## 7. Testing

- [ ] 7.1 Build a faithful Proxmox-API simulator as a first-class cele2e service
- [ ] 7.2 Unit: fit algorithm, per-node headroom math, override resolution, cordon exclusion, state-reconcile
- [ ] 7.3 Regression gates in the sim: over-commit rejected; cordoned node never selected; resize plans in-place (0 destroy); unchanged re-deploy plans `No changes`; migrate moves the LXC and recorded node matches Proxmox
