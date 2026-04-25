# Celilo System Update

## Context

A celilo deployment drifts in many small ways over time:

- New module versions land in the registry. The deployed copies stay frozen.
- Capability interfaces in `@celilo/capabilities` evolve. Modules vendor a
  copy of the SDK at publish time; that copy can lag the framework's
  current contract.
- The framework's own DB schema migrates. Migrations sometimes fail to
  run on existing deployments because there's no surfacing layer that
  forces them.
- A module's `manifest.yml` adds a new variable. Existing deployments
  don't have it set, so they fall back to defaults — sometimes silently,
  sometimes wrong.
- Terraform state diverges from generated configs (manual changes, external
  edits, or lurking destructive plans).
- Backups go stale. Health checks degrade quietly.

Today the building blocks for *fixing* each of these exist —
`module upgrade`, `module health`, `backup create`, `db migrate`,
`module audit` — but no command answers the question:

> "Take everything I have deployed, compare it to the latest published
> state, tell me what's drifting, then bring it up to date safely."

Manual sequencing of the existing commands is error-prone — humans skip
steps under time pressure, and the failure modes are silent (capability
ABI mismatches, missing config fields, schema-version drift, lurking
destructive terraform plans). The user wants a single, repeatable,
confidence-inducing process.

## User's Vision

Two new top-level commands — both well-typed, both with `--json` output
for scripting, both fully covered by unit + integration tests:

1. **`celilo system audit`** — a read-only command that reports drift.
   Shows what's outdated, what's incompatible, what's missing, what's
   unhealthy. Produces a single overall verdict (`READY` / `DRIFT` /
   `BLOCKED`) and a structured table of findings with actionable next
   steps. No mutations.

2. **`celilo system update`** — the orchestrator that brings the system
   to the audit-determined "READY" state. Walks a dependency graph of
   modules so failures isolate to the affected subtree rather than
   cascading. Supports `--dry-run` for preview, `--module <id>` for
   scoped runs, and `--no-backup` (with explicit confirmation) for
   trust-me-I-know mode.

Plus richer release metadata stamped into every published `.netapp`
(D5), and a runbook published as part of the celilo-website docs (D10).

This release deliberately defers the bigger semver / changelog /
breaking-change classification work — the goal here is to deploy the
package-management system itself. The Future Work section catalogs
what comes after.

## Design Decisions

### D1. Two commands, not one

`audit` is read-only and idempotent; `update` mutates. Splitting them
lets the user run `audit` cheaply (any time, in CI, from cron) without
side-effect concerns, and reserves the riskier `update` behavior for
explicit invocation.

`update` runs `audit` internally as its first step and refuses to
proceed if the audit returns `BLOCKED`. That keeps the two commands in
lockstep.

### D2. CLI self-update is part of `system update`

`system update` checks the running CLI version against the latest
published `@celilo/cli` on npm. If newer, it runs
`bun update -g @celilo/cli` **before** any module work and re-execs
itself so subsequent steps use the new code.

The implementation always attempts the self-update. If the install
fails (read-only fs, write permission, package resolution error,
etc.), `update` bails with an actionable error rather than silently
skipping. We don't bother with dev-mode detection: in normal
workflow, developers run `cele2e` (which mounts local source via
`findCeliloRoot`), and only production systems invoke `celilo`
directly.

### D3. Failure handling: capability dependency graph

When upgrading multiple modules, a failure in one shouldn't cascade
silently. We build a directed graph from the manifests:

```
node = module
edge A → B  iff  A consumes a capability that B provides
                 (A.requires.capabilities or A.optional.capabilities
                  contains a capability listed in B.provides.capabilities)
```

Update order is **topological**: providers first, consumers second. On
a per-module failure, we don't blindly skip every descendant — we use
the capability ABI versions (D4) to make a targeted decision.

When a provider's upgrade fails, the provider stays on its current
version. For each consumer downstream:

- Look up `consumer.new_manifest.requires.capabilities[X].version` —
  the version the consumer's *new* code expects.
- Look up `provider.installed_manifest.provides.capabilities[X].version`
  — what's *actually running*.
- If semver-compatible: consumer upgrade proceeds against the still-
  running old provider. The consumer's new code was authored against
  a contract version the old provider satisfies.
- If not compatible: consumer is skipped with reason
  "blocked by old provider X@<v>; upgrade X first".

Independent subtrees (no provider/consumer relationship to the failed
module) continue normally.

Example: if `caddy@1.2.0 → 1.3.0` upgrade fails, then:
- `lunacycle` (consumes `public_web`): if its new manifest requires
  `public_web@1.x` and caddy still provides `public_web@1.x`, the
  lunacycle upgrade proceeds. If lunacycle's new code requires
  `public_web@2.x`, it's skipped.
- `iptables` (no consumer relationship to caddy): proceeds normally.

`audit` produces this graph and renders it as a tree so the user can
see what depends on what before running `update`.

### D4. Capability ABI compatibility check

This is the most subtle drift mode. The problem:

- The framework owns `CapabilityRegistry` (in `@celilo/capabilities`)
  which defines the interface every capability provider must
  implement. e.g. `IdpCapability` declares `create_oidc_client`,
  `revoke_oidc_client`, `create_user`.
- Provider modules ship code that *implements* this interface, vendored
  at publish time against whatever version of `@celilo/capabilities`
  was current then.
- Consumer modules ship code that *calls* methods on this interface,
  also vendored against the version they were authored against.
- If the framework runtime evolves its `CapabilityRegistry` (e.g.,
  removing a method, changing a parameter type), the vendored copies
  in deployed modules disagree with the runtime.

**The check we need:** for every installed module, compare the
capability-interface version it was built against to what the runtime
expects. If incompatible, refuse to update consumers until the
provider is updated.

**How we identify the version.** Add a parallel registry to
`packages/capabilities/src/contracts.ts`:

```typescript
// packages/capabilities/src/capability-contract.ts
export const CAPABILITY_CONTRACT_VERSIONS = {
  public_web: '1.0.0',
  idp: '1.0.0',
  dns_internal: '1.0.0',
  dns_registrar: '2.0.0',
  firewall: '1.0.0',
  dhcp_server: '1.0.0',
} as const;
```

The version is bumped manually when the interface changes. Bump rules:

- **patch**: doc-only, comments
- **minor**: new method (whether required or optional on the
  TypeScript interface), new optional fields on requests/results,
  widened parameter unions on consumers' side
- **major**: removed method, renamed method, changed return type
  shape (field renamed/removed), narrowed parameter type

(Note on "new method = minor": adding a method is purely additive from
a consumer's point of view — they didn't know about it before, they
still don't have to call it. From the provider's point of view it
*can* be breaking if the framework treats it as required at runtime
— but TypeScript's structural typing makes that a compile-time check
the provider already had to satisfy when they vendored the new SDK
version. If the new method is genuinely required of providers, the
breaking change is the provider-side type assertion, which is caught
at module publish.)

**Manifest wiring.** Module manifests already declare what they
provide and require:

```yaml
provides:
  capabilities:
    - name: idp
      version: 1.0.0
requires:
  capabilities:
    - name: idp
      version: 1.0.0
```

Today these versions are advisory text. We make them load-bearing
via strict-publish (see worked example below).

When a module is *imported* on a running system, the loader compares:
- The framework's current `CAPABILITY_CONTRACT_VERSIONS`
- The module's manifest's claimed versions

It blocks on:
- Provider's `provides[X].version` is older (major) than runtime: provider needs rebuild
- Consumer's `requires[X].version` is older (major) than runtime: consumer needs rebuild
- Consumer's `requires[X].version` is newer than provider's `provides[X].version`: provider needs upgrade first

`audit` uses these comparisons to flag incompatibility before update,
with messages like "lunacycle requires `public_web@2.x` but caddy
provides `public_web@1.x` — upgrade caddy first".

**Why not a hash of the TS interface?** Considered. Pros: automatic
detection. Cons: false positives on cosmetic changes, no human story
for "this is a breaking change", and the hash gives no remediation
guidance. Manual semver versioning trades false-negative risk
("forgot to bump") for clearer human signal. We mitigate the
false-negative risk with a CI check (see Testing Strategy).

#### Worked example: strict publish prevents a silent ABI lie

Concrete scenario walking through why we refuse to publish (rather
than auto-stamp) a manifest whose capability versions disagree with
the framework's registry.

**Setup.** The `idp` capability declares three methods:
`create_oidc_client`, `revoke_oidc_client`, `create_user`. It's at
version `1.0.0`. Authentik provides it; lunacycle consumes it.

**Change.** The framework removes `revoke_oidc_client` (consumers
should now use `create_user`'s idempotency to manage state, then a
forthcoming `delete_user` to remove). This is unambiguously breaking
— any caller of `revoke_oidc_client` will hit "function not defined"
at runtime. The framework bumps `CAPABILITY_CONTRACT_VERSIONS.idp`
from `1.0.0` → `2.0.0`.

**Author error.** Authentik's author updates
`scripts/idp-functions.ts` to drop the old method, but forgets to
bump `manifest.yml`'s `provides.capabilities[idp].version` from
`1.0.0` to `2.0.0`. They run `celilo module publish`.

**With strict-publish (the design):**
> `error: manifest claims provides.capabilities[idp].version = 1.0.0
> but framework registry expects 2.0.0. Update the manifest and
> retry. (See CHANGELOG for what changed in idp@2.0.0.)`

The author bumps the manifest, re-reads the changelog to confirm
they've actually adopted the new contract, and publishes. Consumers
can rely on the manifest version meaning what it says.

**With auto-stamp (the rejected alternative):**
The publish step silently overwrites the manifest to `2.0.0` and
ships. But — what if the author *only* changed an unrelated method
and didn't actually update for the `revoke_oidc_client` removal? The
auto-stamped `2.0.0` is a *lie*: the deployed code may still call
the removed method, which will throw at use time. Strict publishing
forces the author to look.

We choose strict.

### D5. Release metadata stamped at publish time

Every `.netapp` produced by `celilo module publish` includes a
`release.json` at the package root with structured metadata:

```json
{
  "module_id": "caddy",
  "version": "1.2.3",
  "git_sha": "8cb8838",
  "git_branch": "main",
  "git_dirty": false,
  "published_at": "2026-04-25T18:30:00Z",
  "published_by_cli_version": "0.1.5",
  "message": "Fix DNS race when registering apex"
}
```

`celilo module publish` accepts an optional `--message <text>` flag
for the one-line release note. If git state is dirty (uncommitted
changes), publish refuses unless `--allow-dirty` is passed.

`audit` surfaces this in its drift report:

```
caddy: 1.2.0 → 1.3.0 available
  ↳ git_sha 9d0e758 → 8cb8838
  ↳ "Fix DNS race when registering apex" (8cb8838)
  ↳ "Add internal zone DNS service" (bb57060)
  ↳ "Bump zone apex serial" (99e0548)
```

(Multi-version drift: each intervening release's message is shown.)

`update` echoes the message during each per-module step.

This is the V1 floor — git SHA, timestamp, optional one-liner.
Richer changelog metadata (curated `CHANGELOG.md` per module,
breaking-change tags, severity classifications, dependency-impact
analysis) is Future Work.

### D6. Drift detection categories

`audit` checks eight drift categories. Categories that produce
`BLOCKED` refuse `update` until resolved; categories that produce
`DRIFT` are addressed by `update`.

| # | Category | Verdict | What's checked |
|---|---|---|---|
| 1 | CLI version | DRIFT | `@celilo/cli` on npm vs. running version |
| 2 | DB schema | BLOCKED | pending drizzle migrations |
| 3 | Capability ABI | BLOCKED | per D4: provider/consumer/runtime version compat |
| 4 | Terraform plan | BLOCKED if destructive, else DRIFT | `terraform plan` per module; surfaces planned creates/changes/destroys |
| 5 | Module versions | DRIFT | registry latest vs. installed version |
| 6 | Module configs | BLOCKED if required-without-default; DRIFT otherwise | manifest variables marked `required: true` with no current value, or new variables added in a newer manifest |
| 7 | Health | DRIFT | modules whose `health_check` is currently `degraded` or `unhealthy` |
| 8 | Backups | DRIFT | modules with `on_backup` defined that have no backup younger than N days (default 7) |

**On terraform drift (#4):** module deploy already runs
`terraform plan` then apply. That's deploy-time, after audit has
greenlit the run. We need a *pre-update* plan check too — the
"terraform wants to delete an LXC" scenario should surface in audit
before any update step touches anything. Implementation: per-module
`terraform plan -no-color -detailed-exitcode`, surface the parsed
plan summary in the audit report. If the plan includes destructive
operations (deletes, replacements), audit returns `BLOCKED` unless
`--allow-destructive` is passed. Non-destructive plans report as
`DRIFT`.

**On config drift (#6):** when a manifest adds a new variable, the
behavior depends on the variable's `required` flag and whether a
default is set:
- `required: true` with no current value AND no default → BLOCKED.
  The user must set it (interactive interview if `update` is
  attached to a TTY; failure with a clear message if `--no-interactive`
  / `--json`).
- `required: false` with a default → DRIFT, default applies. Audit
  surfaces the new variable name + default + description so the user
  can override later if intentional.
- `required: false` with no default → DRIFT, value remains unset.

This mirrors how interactive interviews already work at module-install
time.

Empty across all categories = `READY`.

### D7. Backups before any mutation

`update` invokes `celilo backup create --all` before any other work
(after self-update + DB migrate, before per-module changes). Refuses
to run if backups fail unless `--no-backup` was passed *and* the user
confirmed an "I understand I cannot roll back" prompt.

The backup snapshot includes the celilo DB itself (system config,
secrets, capability bindings, route table, IPAM state) in addition
to per-module `on_backup` artifacts. Modules without an `on_backup`
hook are still recorded in the backup manifest as "no-op" so the
snapshot list reflects the full deployed state.

**Pre-update backups are tracked separately from regular backups.**
Naming and retention:

- Name format: `pre-update-<timestamp>`
- Metadata: `{ trigger: 'system-update', update_id: <uuid>, module_versions: { caddy: '1.2.0', ... } }`
  — `module_versions` records the version of every module at backup
  time so a future restore knows exactly what state to expect.
- `update_id` ties together the celilo-DB snapshot and all per-module
  backups from one update run. Restoring "to before update X" is a
  single operation across all modules.
- **`backup-prune` does NOT touch pre-update backups.** They live in
  a separate retention pool sized by a system setting (default: keep
  the most recent 3, configurable via
  `celilo system config set backups.pre_update_retention <N>`).

### D8. Dry-run output

`update --dry-run` runs the audit, builds the dependency graph, and
prints:

```
plan:
  ▸ self-update: @celilo/cli 0.1.5 → 0.1.7
  ▸ migrate: 2 pending DB migrations
  ▸ tf-plan: caddy +0 changes; iptables ~1 (firewall_rule)
  ▸ backup: 6 modules + celilo DB will be backed up
  ▸ upgrade graph (topological order):
      caddy           1.2.0 → 1.3.0   (provides public_web)
                       └ "Fix DNS race when registering apex"
      ├── lunacycle   1.0.0 → 1.1.0
      └── celilo-website  (no upgrade needed, dependency only)
      iptables        1.0.0 → 1.1.0   (provides firewall)
      └── greenwave   (no upgrade needed)
  ▸ post-update: re-run health checks on 6 modules
```

This is also the live output during a real `update` — each line
gets a status indicator as it completes (`▸` → `✓` / `✗` / `↻` for
in-progress).

### D9. Idempotency / resumability

If `update` fails partway through (e.g., a module deploy fails), the
state on disk is consistent: failed modules stay on the old version,
successful modules are on the new. Re-running `update` picks up
where it left off — the audit will show only the still-drifting
modules, and the dependency graph will route around the failed
provider.

A `.celilo-update-state.json` checkpoint file is **not** introduced.
The DB and registry are the source of truth; recomputing from them
is fast.

### D10. JSON output for everything

Both commands accept `--json` and produce a stable, versioned schema
defined alongside the code (`apps/celilo/src/services/audit/types.ts`
and `apps/celilo/src/services/update/types.ts`). This unblocks future
automation (a celilo-updater cron, dashboard integrations, etc.).

### D11. Runbook lives in celilo-website

The user-facing runbook is published as part of celilo-website's docs
section (canonical URL: `celilo.computer/docs/system-update`). The
infra repo carries `apps/celilo/docs/INDEX.md` — a brief pointer to
the canonical URL plus an offline-readable summary, so engineers
working in the codebase can find it without leaving the repo.

The runbook covers: philosophy, the recommended sequence,
rollback recipes (via `system update`'s pre-update backups), FAQ,
troubleshooting common failure modes (capability ABI mismatch,
destructive tf-plan, mid-run failure recovery).

The CLI's `--help` output for `system audit` and `system update`
includes a one-line pointer to the canonical URL — not duplicated
prose.

### D12. Rename `module audit` → `module verify`

The existing `module audit` command does manifest signature +
checksum verification — an integrity check. The new system-level
drift detector wants the `audit` name, which is the more natural
fit for "report drift across the system."

We rename the existing `module audit` to `module verify`. A
deprecation alias keeps `module audit <id>` working for one release
cycle, with a printed warning, so existing scripts don't break
overnight.

This frees `audit` to mean system-level drift detection
unambiguously: `celilo system audit` and `celilo audit` (top-level
shorthand) both run the new drift report.

## Implementation Plan

Five phases. Each phase ends with green tests + a working CLI
surface; each phase is mergeable on its own.

### Phase 1 — Audit foundations

- New module `apps/celilo/src/services/audit/` with one file per drift
  category (`cli-version.ts`, `schema.ts`, `module-versions.ts`,
  `module-configs.ts`, `health.ts`, `backups.ts`, `capability-abi.ts`,
  `terraform-plan.ts`). Each file exports a pure-ish function that
  returns a typed `DriftFinding[]` given DB + registry handles.
- An aggregator `runAudit(deps)` that calls all category checks in
  parallel and assembles them into a `SystemAuditReport`.
- `celilo system audit [--json]` wires the report to stdout.
- Rename `module audit` → `module verify`, add deprecation alias.
- Unit tests for each category check (mock DB + mock registry).
- No mutations anywhere in this phase.

### Phase 2 — Capability ABI registry + release metadata

- `packages/capabilities/src/capability-contract.ts` defines
  `CAPABILITY_CONTRACT_VERSIONS` and exports it.
- Module manifests gain load-bearing `provides[].version` /
  `requires[].version` semantics.
- `celilo module publish` (a) refuses to publish a module whose
  manifest claims a different version than the framework has
  registered, and (b) embeds `release.json` in the .netapp with git
  SHA, branch, dirty flag, publish timestamp, CLI version, and
  optional `--message`.
- Audit's `capability-abi.ts` reads the framework's version registry
  and compares it to each installed module's manifest claims.
- Audit's `module-versions.ts` reads `release.json` from the registry
  and renders inter-version messages in the drift report.
- Tests cover: matching versions pass, provider-too-old fails,
  consumer-too-old fails, consumer-too-new-for-provider fails,
  release.json parsing, --message and --allow-dirty flags.

### Phase 3 — Dependency graph

- `apps/celilo/src/services/update/dep-graph.ts` exports
  `buildModuleGraph(modules: ModuleManifest[]): ModuleGraph` and
  `topologicalOrder(graph): ModuleId[]`.
- Cycle detection (manifest declares mutual dependency) → throw with
  helpful message.
- Used by both `audit` (to render the tree) and `update` (to walk
  in order).

### Phase 4 — Update orchestrator

- `apps/celilo/src/services/update/orchestrator.ts` — the
  per-module-state machine: `audit` → `backup` → `upgrade` → `deploy`
  → `health` → `done` | `failed` | `skipped`.
- Version-aware skip logic (D3): when a provider fails, walk
  consumers and check ABI compat against the still-running provider
  before deciding to skip vs. proceed.
- Pre-update backup with `update_id`, separate retention pool, and
  module-versions metadata (D7).
- A `ProgressEmitter` interface so the CLI can render progress
  per D8. (Same shape as the `--keep` / `[progress:start]` pattern
  in `packages/e2e/src/runner.ts`.)
- Self-update step (D2) before any module work.
- `--dry-run`, `--module`, `--no-backup`, `--allow-destructive` flags.
- Integration test using `CLIContext` against a deployed test fixture.

### Phase 5 — Runbook + polish

- celilo-website docs entry for `system update` runbook (philosophy,
  sequence, rollback recipes, FAQ, troubleshooting common failure
  modes).
- `apps/celilo/docs/INDEX.md` brief pointer + offline summary.
- `--help` text for both commands references the canonical URL.
- E2E test: run a full `system update` against a celilo-managed test
  network with intentionally-stale modules, assert it converges.
- Tab-completion for new commands.

## Testing Strategy

**Unit tests** (per-category audit checks, dep-graph algorithms,
contract-version comparator, release-metadata builder) — fast,
exhaustive, no mocks beyond the typical DB stub. Each drift category
gets passing/failing fixtures.

**Integration tests** (`apps/celilo/test-integration/`) — full
audit and update against an isolated DB (`setupIntegrationTest()`
+ `CLIContext`). Cover:
- "no drift" → reports READY, update is a no-op.
- "module version drift" → audit flags it, update upgrades, post-state matches latest.
- "capability ABI drift" → audit blocks, update refuses.
- "terraform destructive plan" → audit blocks, update refuses without `--allow-destructive`.
- "config drift, required without default" → audit blocks; with TTY, interview prompts; with `--no-interactive`, fails with clear message.
- "config drift, required with default" → audit DRIFT, update auto-applies default.
- "version-aware consumer skip" → provider upgrade fails, consumer's new code requires older provider version → consumer proceeds. Same scenario but consumer requires newer provider → consumer skipped.

**E2E test** (`packages/e2e/...`) — run against the real Docker test
network in `--keep` mode so we can inspect intermediate state. One
test scenario: deploy modules at version N, publish version N+1 to
the registry, run `system update`, assert all modules at N+1 with
healthy status.

**Capability ABI CI check** — a unit test in
`packages/capabilities/` that fails if any TypeScript interface in
`CapabilityRegistry[K]` changed without a corresponding bump in
`CAPABILITY_CONTRACT_VERSIONS[K]`. We compute a stable hash of the
TS AST per interface and store the expected hash in a fixture file.
A change to the interface requires updating both the version and
the fixture, in the same commit. This catches "forgot to bump"
errors at PR review time.

## Critical Files

**New:**
- `apps/celilo/src/services/audit/index.ts` — aggregator
- `apps/celilo/src/services/audit/cli-version.ts`
- `apps/celilo/src/services/audit/schema.ts`
- `apps/celilo/src/services/audit/module-versions.ts`
- `apps/celilo/src/services/audit/module-configs.ts`
- `apps/celilo/src/services/audit/capability-abi.ts`
- `apps/celilo/src/services/audit/terraform-plan.ts`
- `apps/celilo/src/services/audit/health.ts`
- `apps/celilo/src/services/audit/backups.ts`
- `apps/celilo/src/services/audit/types.ts` — `DriftFinding`,
  `SystemAuditReport`, verdict enum
- `apps/celilo/src/services/update/orchestrator.ts`
- `apps/celilo/src/services/update/dep-graph.ts`
- `apps/celilo/src/services/update/self-update.ts` — npm bump path
- `apps/celilo/src/services/update/types.ts`
- `apps/celilo/src/cli/commands/system-audit.ts`
- `apps/celilo/src/cli/commands/system-update.ts`
- `apps/celilo/src/cli/commands/module-verify.ts` — renamed from `module-audit.ts`
- `apps/celilo/src/module/packaging/release-metadata.ts` — `release.json` builder
- `packages/capabilities/src/capability-contract.ts` — version
  registry + helpers
- `apps/celilo/docs/INDEX.md` — repo-side docs pointer + offline summary
- (in celilo-website) the canonical runbook
- Per-file `*.test.ts` test files for everything above

**Modified:**
- `packages/capabilities/src/index.ts` — re-export contract registry
- `apps/celilo/src/cli/command-registry.ts` — register new commands +
  flags + completion; keep `module audit` as a deprecation alias for
  `module verify`
- `apps/celilo/src/cli/completion.ts` — tab completion
- `apps/celilo/src/cli/commands/module-audit.ts` — replaced by
  alias-with-warning that delegates to `module verify`
- `apps/celilo/src/cli/commands/module-publish.ts` — accept
  `--message` and `--allow-dirty`; refuse on capability-version
  mismatch; emit `release.json`
- `apps/celilo/src/manifest/schema.ts` — make
  `provides[].version` / `requires[].version` validation strict
- `apps/celilo/src/services/backup-runner.ts` — separate retention
  pool for `pre-update` backups; record `update_id` and
  `module_versions` in backup metadata
- `apps/celilo/src/db/schema.ts` — `system_config` row for
  `backups.pre_update_retention` (or wherever system settings live)
- Module manifests across in-repo modules + lunacycle — confirm
  capability versions match the new registry (one-time sync)

**Reference:**
- `apps/celilo/src/cli/commands/module-upgrade.ts` — existing
  per-module flow we wrap
- `apps/celilo/src/cli/commands/module-health.ts` — existing health
  command we invoke
- `apps/celilo/src/cli/commands/backup-create.ts` — existing backup
  command we invoke
- `apps/celilo/src/services/health-runner.ts` — existing health
  runner used by `module health`
- `packages/capabilities/src/capability-registry.ts` — the
  `CapabilityRegistry` type that `CAPABILITY_CONTRACT_VERSIONS`
  parallels
- `apps/celilo/src/db/migrate.ts` — existing migration runner

## Future Work (Out of Scope for V1)

- **Richer release metadata.** Curated `CHANGELOG.md` per module
  with breaking-change tags, severity classifications, and
  per-change dependency-impact analysis. V1 ships only git SHA +
  optional one-line message.
- **Backup format compatibility.** When a module's backup format
  changes (schema migration to the artifact format itself), audit
  should refuse to restore an incompatible backup. V1 doesn't track
  backup-format versions.
- **Cross-machine update orchestration.** A celilo deployment can
  span multiple machines. V1 update operates on one celilo control
  plane; orchestrating across multiple is post-V1.
- **`system rollback` command.** Today rollback means
  `module backup restore` for each affected module. A `system
  rollback` that walks the dependency graph in reverse and restores
  each module to a pre-update snapshot via the shared `update_id`
  would be cleaner. V1 does manual rollback through the existing
  per-module restore commands.
- **Update notification daemon.** A long-running process that polls
  the registry and surfaces audit verdicts as a desktop / Slack
  notification. Builds on the JSON output (D10).
- **Canary updates.** Update one module + its dependents in a
  staged rollout, watching health before continuing. Useful for
  large deployments; overkill for a home lab.
