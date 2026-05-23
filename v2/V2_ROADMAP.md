# V2 Roadmap — How the v2 Design Docs Fit Together

## Status

**Updated 2026-05-22.** Coordinating doc for the v2 design documents.
This page tracks what's shipped, what's pending, and what's next.

Originally drafted 2026-05-13 with six docs and a four-wave plan; the
real implementation order diverged from the plan as a few specs grew
(MANAGEMENT_AS_NETAPP needed SYSTEM_BACKUP first; the publish work
shipped ahead of build-bus). The current state below replaces the
original wave assignments.

## The docs

| Doc | One-line | Status |
|---|---|---|
| [[v2/FIRST_PUBLILO_ALPHA_TAGGING.md]] | `--alpha` / `--promote` flags in `scripts/publish.ts`. | **Shipped.** `-beta` extension still pending build-bus signals. |
| [[v2/PUBLILO_CLI.md]] | Graduate `scripts/publish.ts` into a real CLI. Plan/execute split, changesets. | **Phases 1-5 shipped.** Phase 6 (`celilo publish e2e`) moved into MODULES_SHIP_E2E_FIXTURES. |
| [[v2/BUILD_BUS.md]] | Cross-machine publish-event flow via signed HTTP webhooks. | **Phases 1-4 + 6 shipped.** Phase 5 (cross-machine fan-out) pending. |
| [[v2/MANAGEMENT_AS_NETAPP.md]] | celilo-mgmt becomes a real module. | **Phases 1, 2, 3, 5, 6 shipped.** Phase 4 (backup/restore) moved into SYSTEM_BACKUP — also shipped. |
| [[v2/SYSTEM_BACKUP_TERRAFORM_STATE.md]] | Management-server backup as celilo-mgmt's `on_backup` hook. New doc; spun out of MANAGEMENT_AS_NETAPP Phase 4. | **Phases 1-4 shipped.** Phase 5 (scheduled backups) deferred (needs cron in events daemon). |
| [[v2/CI_PIPELINE.md]] | Forgejo as a celilo module + runner + workflows. Merged with the former FORGEJO.md. | **Design merged 2026-05-20.** Implementation not started. **Next up.** |
| [[v2/MODULES_SHIP_E2E_FIXTURES.md]] | Modules own their e2e variants; cele2e fetches from celilo.computer. | **Design open.** Architectural questions still to resolve. Absorbed PUBLILO Phase 6. |
| [[v2/NPM_CACHE_NODE.md]] | Self-hosted npm proxy + write-through publish. | **Design captured; not on the critical path.** |

## What's shipped (since the original roadmap)

Major bodies of work landed:

**Publishing pipeline.**
- `bun run publish --alpha` / `--promote` (FIRST_PUBLILO).
- `scripts/publish.ts` graduated to a real plan/execute CLI with
  changesets, dry-run, stale-detection (PUBLILO 1-5).

**Build bus.**
- Signed HTTP webhook receiver behind Caddy.
- Per-module `on_upstream_publish` hook contract.
- Local hook dispatcher.
- Subscriber/delivery store (BUILD_BUS 1-4 + 6).

**celilo-mgmt as a module.**
- `modules/celilo-mgmt/` with manifest, ansible role, on_install hook
  that wires DNS / SSH / DB init / self-machine-registration.
- `bootstrap.sh` on celilo.computer replaces `install.sh` for the
  fresh-mgmt-box flow.
- `celilo system apply-config` headless config writer.
- `celilo system init` deprecation banner.
- `on_upstream_publish` self-update hook (MANAGEMENT_AS_NETAPP
  1-3 + 5-6).

**Backup + restore.**
- `module_operations` table + in-flight refusal across deploy /
  uninstall / backup / restore.
- Self-describing backup envelope (manifest.json + schemaVersion
  inside the encrypted tar).
- `cross_module_read` privilege + allow-list (celilo-mgmt only).
- celilo-mgmt's `on_backup` / `on_restore` hooks gather and lay
  down DB + master.key + machine pool + every module's TF state.
- `celilo restore --from <file>` top-level command with
  non-destructive pre-flight + post-hook system-file swap +
  Drizzle migration run (SYSTEM_BACKUP 1-4).

**CLI surface.**
- `celilo module backup <id>` replaces `celilo backup create <id>`
  (deprecation banner on the old form for one release).
- `celilo restore` top-level command.

## What's pending

**Immediate next.** [[v2/CI_PIPELINE.md]] Phase 1 — the forgejo server
module. Six sub-phases (1.1 scaffold → 1.6 e2e test); estimated
~4 working days. Strategic unblocker — PUBLILO Phase 5's CI consumer
test, BUILD_BUS publish-event emission from CI, and MODULES_SHIP_E2E_FIXTURES
Phase 2 all need CI to exist.

**After forgejo server.** CI_PIPELINE Phases 2-6: runner module
(~1d), repo migration (~0.5d), publish workflow (~1d), build-bus
emission (~0.5d), GitHub mirror (trivial). ~3 days additional after
Phase 1 lands.

**Open-design work.** MODULES_SHIP_E2E_FIXTURES — needs an
architectural conversation (Path A vs B for fixture ownership;
local-dev shape; caching policy). The doc is "more survey than
commitment" today. Schedule a focused design session before any
implementation.

**Standalone but unscheduled.** NPM_CACHE_NODE Phase 1 (read-through
cache) could ship anytime — it's the most independent of the v2
specs. Phase 3+ (write-through, signals) ties into BUILD_BUS Phase 5
when that lands.

**Deferred.** SYSTEM_BACKUP Phase 5 (scheduled backups via events
daemon) needs cron-like scheduling in the events daemon, which
doesn't exist yet. The operator can wire their own crontab to run
`celilo module backup celilo-mgmt` until a scheduler lands.

**Deferred.** FIRST_PUBLILO_ALPHA_TAGGING `--promote-beta` — needs
verify.passed / verify.failed signals on the build bus, which is
BUILD_BUS Phase 5 territory.

## Dependency snapshot (current)

```
       ┌─────────────────┐
       │   CI_PIPELINE   │ ◄── NEXT UP (Phase 1: forgejo server module)
       └────────┬────────┘
                │ enables
        ┌───────┼────────────────────────┬───────────────────────┐
        ▼       ▼                        ▼                       ▼
  PUBLILO     BUILD_BUS                MODULES_SHIP_E2E_     CI publish
  Phase 5     Phase 5 (cross-machine    FIXTURES Phase 2+   workflows
  (CI         publish events fan-out)
  consumer
  test)
```

Other pending work has fewer dependencies — NPM_CACHE_NODE Phase 1
ships alone; MODULES_SHIP_E2E_FIXTURES depends on a design
conversation more than on other v2 specs.

## What this roadmap does NOT commit to

- **A start date for anything beyond CI_PIPELINE Phase 1.** That one
  is the next-up; subsequent work is operator-driven prioritization.
- **NPM_CACHE_NODE timing.** Worth doing eventually; not on the
  critical path.
- **MODULES_SHIP_E2E_FIXTURES path resolution.** Q1 + Q2 + Q3 stay
  open until a focused design session.
- **Whether the events daemon gets cron scheduling.** Punted from
  SYSTEM_BACKUP Phase 5. Operator's crontab covers the gap.

## Related

- All v2/*.md design docs.
- [[project-publilo-vision]] — the memory entry for the publish
  initiative.
- [[project-build-bus-vision]] — the memory entry for the bus.
- [[project-management-as-netapp]] — celilo-mgmt as a module.
