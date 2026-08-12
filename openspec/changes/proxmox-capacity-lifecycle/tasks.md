## Status

**~45% done (13/31 tasks fully done; 5 partial).** Archive candidate: **NO** — the
whole capacity-aware placement + cordon layer (§3), node migration (§5), and the
cele2e Proxmox simulator (§7.1/7.3) are unbuilt.

Key facts about the shipped design (it evolved from this proposal):
- The persisted-override model landed as a **canonical size on `module_systems`**
  (`cpu`/`memory`/`disk` columns), NOT a separate `instance_overrides` table:
  `apps/celilo/src/db/schema.ts:395`.
- Resolution order **`module_systems` size → `requires.system` default** feeds the
  instance Terraform (`$self:{cores,memory,disk}`): `apps/celilo/src/variables/context.ts:280`.
- Resize is `celilo proxmox vm|ct resize` reconciled via a **declarative Terraform
  redeploy**, not direct `pct set`/`pct resize`: `apps/celilo/src/cli/commands/proxmox-instance-resize.ts:37`.
- `ProxmoxClient` + live node/placement reconcile are real: `apps/celilo/src/api-clients/proxmox.ts:618`, `apps/celilo/src/services/placement-reconcile.ts`.

**Capabilities touched:** `proxmox-lifecycle`

## 1. Phase 0 — `requires.machine` → `requires.system` rename

- [x] 1.1 Rename the field in `schemas/module-manifest.schema.json` — done: schema uses `requires.system` / `requires.systems` (`schemas/module-manifest.schema.json:137`); no `requires.machine`.
- [x] 1.2 Update every `modules/*/manifest.yml` to `requires.system` — done: e.g. `modules/caddy/manifest.yml` uses `requires.system`; no manifest carries `requires.machine`.
- [x] 1.3 Update the generator and all `$self:requires.machine.*` template references — done: `getSingularSystemSpec` + `requires.system` throughout (`apps/celilo/src/manifest/schema.ts:807`, `apps/celilo/src/variables/context.ts:412`); no `requires.machine` template refs remain.
- [x] 1.4 Delete the old name everywhere — done: zero `requires.machine` in `apps/celilo/src` / `schemas`. (Only stale ref is a marketing doc: `modules/celilo-website/site/src/pages/docs/network.astro:637` — not code.)

## 2. Proxmox introspection (read-only foundation)

- [x] 2.1 Add a shared `ProxmoxClient` — done: `apps/celilo/src/api-clients/proxmox.ts:618` (`clusterResources`, `nodeCapacities`, `nodeForVmid`).
- [x] 2.2a Reconcile vmid → node live from Proxmox on read — done: `apps/celilo/src/services/placement-reconcile.ts:67`, `decideTargetNode` (`apps/celilo/src/templates/generator.ts:307`).
- [ ] 2.2b Reconcile actual SIZE live from Proxmox on read — the resize path reads live guest size (`proxmox-instance-resize.ts:80`), but `module list`/`status` do not reconcile/display live size; canonical size lives in the DB (`module_systems`), not reconciled-on-read.
- [x] 2.3 Drop stale DB reality fields — DONE (superseded): `__infra_target_node` is actively deleted (`apps/celilo/src/templates/generator.ts:839`); size no longer lives in `module_configs` memory/cores rows — it moved to canonical `module_systems.cpu/memory/disk` (`apps/celilo/src/db/schema.ts:395`).
- [x] 2.4a `celilo proxmox node list` — free RAM/CPU/disk, online — done: `apps/celilo/src/cli/commands/proxmox-node-list.ts:23`.
- [ ] 2.4b `node list` shows cordon + per-node margin — not shown (cordon/margin unimplemented; see §3).

## 3. Capacity-aware placement + cordon

- [ ] 3.1 Node selection excluding cordoned nodes — not found. Node choice is reality > tf-state > service default (`apps/celilo/src/templates/generator.ts:307`); no cordon.
- [ ] 3.2 Fit test with per-node configurable headroom margin — not found (no `headroom`/`margin` in src outside resize-guards).
- [ ] 3.3 Prefer the fitting node with the most headroom — not found.
- [ ] 3.4 Over-commit hard-reject + `--allow-overcommit` — not found (no overcommit logic in placement).
- [ ] 3.5 No-fit error offers the machine-pool path — the machine-pool selector emits a machine-add hint (`apps/celilo/src/services/infrastructure-selector.ts:85`), but there is no node-level fit test to fail, so this specific path is absent.
- [ ] 3.6 `proxmox_nodes` table + `node cordon`/`uncordon` — not found (no table, no command, no completion).
- [ ] 3.7 `celilo proxmox node capacity <zone>` — not found (completion only offers `node list`, `apps/celilo/src/cli/completion.ts:276`).

## 4. Instance resize with persisted override

- [x] 4.1 Add `instance_overrides` table — DONE (superseded): implemented as canonical size columns on `module_systems` (`cpu`/`memory`/`disk`), seed-once from `requires.system` then owned by resize — `apps/celilo/src/db/schema.ts:395`. No separate `instance_overrides` table.
- [x] 4.2 Single resolution order feeding terraform (+ ansible) — DONE (superseded): `module_systems` size → `requires.system` default resolves `$self:{cores,memory,disk}` for the instance Terraform; `requires.system.*` also exposed to templates — `apps/celilo/src/variables/context.ts:280`.
- [x] 4.3 `celilo proxmox resize …` — DONE (superseded): shipped as `celilo proxmox vm|ct resize <name> --memory/--cpu [--yes] [--force]` — `apps/celilo/src/cli/commands/proxmox-instance-resize.ts:37`. Notes: `--cpu` (not `--cores`); `--force` overrides capacity (the `--allow-overcommit` role); `--disk` deferred (instance sizing is infra state, celilo#233 D4).
- [x] 4.4 Apply in place — DONE (superseded): applied via declarative Terraform redeploy of the owning module (the provider stop/starts the VM), not direct `pct set`/`pct resize` — `proxmox-instance-resize.ts:211`. Disk grow/shrink deferred (`proxmox-resize-guards.ts:38`).
- [x] 4.5 Run capacity pre-check before applying — done: `validateResize` node free-RAM/cores check (`apps/celilo/src/cli/commands/proxmox-resize-guards.ts:44`, called at `proxmox-instance-resize.ts:119`).
- [x] 4.6 Persist new size so next deploy doesn't replace — done: seed-once/preserve-on-redeploy of `module_systems` size (`apps/celilo/src/services/deployed-systems.ts:144`), updated by resize (`proxmox-instance-resize.ts:194`).
- [x] 4.7 Reconcile terraform state so next deploy plans `No changes` — DONE (superseded): resize triggers a redeploy so tf state matches canonical size; a subsequent unchanged deploy re-resolves the same size — `proxmox-instance-resize.ts:212`.

## 5. Node migration

- [ ] 5.1 `celilo proxmox migrate <instance> (--to | --auto)` — not found (no migrate verb; completion has only list/resize, `apps/celilo/src/cli/completion.ts:279`).
- [ ] 5.2 Proxmox migrate API; capacity-check target; refuse cordoned — not found.
- [ ] 5.3 Confirm brief downtime unless `--yes` — not found.
- [ ] 5.4 Persist new node to override and reconcile — not found.

## 6. Presentation + completion

- [x] 6.1a `module status` shows the real node — done: reconciled live via `reconcilePlacement`/`formatPlacementLine` (`apps/celilo/src/cli/commands/module-status.ts:93`).
- [ ] 6.1b `module list`/`status` show resolved size (override vs default) — not shown (no cpu/memory/disk rendered in `module-status.ts` or `module-list.ts`).
- [x] 6.2a Tab-completion for the shipped `proxmox` commands — done for `node list`, `vm|ct list|resize` (`apps/celilo/src/cli/completion.ts:273`).
- [ ] 6.2b Completion for cordon / migrate / node capacity — absent because those commands don't exist yet.

## 7. Testing

- [ ] 7.1 Faithful Proxmox-API simulator as a first-class cele2e service — not found (no proxmox sim under `packages/e2e/simulators/`).
- [x] 7.2a Unit: resize floor/capacity math + override(canonical-size) resolution + state-reconcile — done: `proxmox-resize-guards.test.ts`, `proxmox.test.ts`, `proxmox-reconcile.test.ts`, `placement`/`generator` tests.
- [ ] 7.2b Unit: fit algorithm, per-node headroom math, cordon exclusion — not found (those subsystems don't exist).
- [ ] 7.3 Regression gates in the sim (over-commit rejected; cordoned never selected; resize 0-destroy; migrate) — (sim-dependent; not built) — not verified here.
