# Publilo — Publishing as a First-Class CLI

## Status

**Draft.** 2026-05-12. Larger vision that [[v2/FIRST_PUBLILO_ALPHA_TAGGING.md]]
is the first slice of.

## Context

`scripts/publish.ts` has grown to ~1300 lines, four explicit phases,
and a sprawling surface of flags (`--dry-run`, `--release-touch`,
`--allow-stale`, `--alpha` once we add it). It does a lot:

1. Preflight: dirty-tree, workspace stale-version, module stale-manifest.
2. Workspace publish: dep-ordered, `workspace:^` rewrite, dry-run +
   confirm, post-publish verification.
3. Consumer pin bump: walks every `package.json` in infra + paths from
   `.env`'s `EXTERNAL_PROJECT_PATHS`.
4. Global update: bun's global install, with version-delta verification
   (recently sharpened — commit `48d8091`).
5. Module publish: builds each module's `.netapp`, uploads to
   `https://celilo.computer/registry`.

This is a real CLI hiding inside a bash-runnable script. It has no
shell completions, no `--help` output worth a damn, no automated tests
of its own (the integration tests test parts of the system, not the
publish flow). When something goes wrong inside it, debugging is
"add console.log, re-run, repeat" — there's no command-level
introspection.

User's framing (2026-05-12):

> publishing is a major big deal. I think we should have `publilo` which
> is the celilo publishing command. `publilo` lets you publish your
> stuff. To your own npm server, to the public registry, to your own
> local global system, to your production servers (to the celilo
> registry). It checks whatever environment you're currently in and what
> npm packages you've taken responsibility for are hosting. Perhaps
> this is also a design area we could pursue. Any time a script has
> gotten this large, it seems like it's time for it to graduate to
> full CLI command with command-line completions. It could be part of
> @celilo/cli probably, yeah? I think I'd like to get changesets
> involved here too.

## User's Vision

Graduate `scripts/publish.ts` into a real top-level CLI. Probably lives
inside `@celilo/cli` as `celilo publish`, with subcommands for each
distinct action. Subsumes `cele2e build-infra` (which is itself a
publish — of the test environment) and `celilo module publish` (which
ships netapps).

Integrates **changesets** for the version-bump UX — `changeset add`
collects "what changed, what kind of bump" from the developer,
generates changelogs, and orchestrates version bumps across the
workspace. Stop hand-editing `package.json`s.

Environment-aware: detects whether you're on the publisher's box (full
flow), a CI runner (subset), or a consumer machine (no-op + advise).
Detects which npm registry the operator is configured to use (npmjs,
or one of their own [[v2/NPM_CACHE_NODE.md]] cache nodes acting as a
write target).

## Design Decisions

1. **Lives in `@celilo/cli` as `celilo publish ...`.** Not a separate
   `publilo` binary. The naming was the operator's first instinct, but
   on reflection: every Celilo subsystem deserves to be a `celilo`
   subcommand. We already have `celilo module`, `celilo system`,
   `celilo machine` — `celilo publish` fits the pattern. The internal
   doc name "publilo" stays as design vocabulary but doesn't become a
   binary.

   (We can also alias `publilo` → `celilo publish` if the muscle memory
   matters.)

2. **Subcommand structure.**
   ```
   celilo publish                            # main flow (replaces scripts/publish.ts)
   celilo publish --dry-run                  # preflight only
   celilo publish --release-touch            # auto-touch drifted manifests
   celilo publish --alpha                    # alpha-tag pre-release
   celilo publish --promote <pkg>@<v>        # graduate an alpha to latest

   celilo publish modules                    # just the celilo-registry part (= today's "Phase 4")
   celilo publish modules <name>             # just one module

   celilo publish e2e                        # what `cele2e build-infra` did
                                             # (after MODULES_SHIP_E2E_FIXTURES lands —
                                             #  publishes fixture variants to the registry)

   celilo publish status                     # what would publish if invoked now?
                                             # (dry-run of just-the-discovery part)

   celilo publish history                    # what was published when, by whom
                                             # (reads from local event-bus + npm)
   ```

3. **Changesets integration.** Use the `@changesets/cli` package
   directly — don't reinvent. Workflow:
   ```
   # During development:
   bun changeset             # interactively pick which packages changed,
                             # what kind of bump, write a markdown note
   # When publishing:
   celilo publish            # reads .changeset/*.md, computes version bumps,
                             # applies them, then runs the existing publish flow
   ```
   The `workspace:^` rewriting / preflight / global-update / module
   publishing all remain. Changesets just handles "what versions
   should this run produce" — a piece that's currently manual.

4. **Tab completion via the existing celilo completion infrastructure.**
   Per CLAUDE.md's tab-completion contract, every new subcommand must
   register in `apps/celilo/src/cli/completion.ts` and pass
   `bun run test:completion`. Free completions for `celilo publish
   modules <TAB>` showing module IDs, `celilo publish --promote
   <pkg>@<TAB>` showing existing alphas, etc.

5. **Live in `apps/celilo/src/cli/commands/publish/`.** Multiple files:
   ```
   apps/celilo/src/cli/commands/publish/
     index.ts             # entry point — top-level `celilo publish`
     preflight.ts         # stale-version / module-stale / dirty-tree checks
     workspace.ts         # phase 1 — npm publishes
     consumer-pins.ts     # phase 2 — bump every package.json
     global-install.ts    # phase 3 — bun's global, version-delta verification
     module-registry.ts   # phase 4 — netapp publishes
     alpha.ts             # --alpha / --promote handlers
     changesets.ts        # @changesets/cli integration
     types.ts             # PublishPlan, PublishResult, etc.
   ```
   Each module independently testable (because they accept dependencies
   via parameters, per CLAUDE.md Rule 10.1's policy/planning/execution
   split). The current 1300-line file is monolithic exactly because it
   wasn't designed; it grew.

6. **A typed `PublishPlan` is the central data structure.** Today the
   flow is imperative — Phase 1 mutates the world, then Phase 2 reads
   the world, etc. Replace with:
   ```
   plan(env: PublishEnvironment): PublishPlan       // pure
   execute(plan: PublishPlan): PublishResult        // does side effects
   ```
   `PublishPlan` enumerates: workspaces-to-publish (with version + tag),
   consumer-pins-to-bump (paths + replacements), globals-to-update
   (current → target), modules-to-publish (name + revision +
   build-command). Everything the operator needs to confirm before
   anything mutates. Dry-run is "compute plan, print, exit." Real
   publish is "compute plan, confirm, execute."

   This is Rule 10.4 from CLAUDE.md ("separate planning from
   execution") applied to the publish flow.

7. **Environment detection: operator on publisher box vs CI vs
   consumer.**
   - **Publisher box** (turnip, today): all phases run. Confirms
     before each side-effecting step (or `-y`).
   - **CI runner**: full flow but with `-y` baked in and stricter
     preflight. Refuses to publish from a tag-less branch, etc.
   - **Consumer machine** (celilo-mgmt, a deployed node): no-op +
     advice. Detects via "this isn't a celilo monorepo checkout"
     (absence of `packages/`, etc.). Suggests `bun update -g
     @celilo/cli` for an out-of-date local binary.

   Detection lives in `PublishEnvironment` — passed as a parameter,
   not derived from globals. (Rule 10.1's policy/planning split.)

8. **Test surface.** What's testable, given the design above:
   - **Pure planning**: every preflight check, every stale calculation,
     every consumer-pin walk → unit-testable with fixtures.
   - **Plan generation**: given a synthetic monorepo + a synthetic
     "what's on npm right now," `plan()` should produce a deterministic
     `PublishPlan`. Snapshot-test.
   - **Execution**: integration-test with a private npm registry
     (verdaccio or similar) standing in for npmjs. Same registry-server
     shape as the e2e simulator. Covers the workspace publish + global
     update flows.
   - **End-to-end**: a CI step that does `cd /tmp/freshdir &&
     bun add -g @celilo/cli@<just-published> && celilo publish --dry-run`
     — exercises the consumer-side detection logic from §7.

   This is the gap I flagged in the post-shakeout summary: today there's
   no automated test of the publish flow itself. The new structure
   makes those tests possible.

9. **Module publish auth is unchanged.** `packages/registry-server/src/auth.ts`
   already enforces SHA-256 token auth for the publish endpoint. The
   operator's token lives in `process.env.CELILO_REGISTRY_TOKEN` (or
   wherever) — Phase 4 just passes it through. **However**, e2e
   coverage of the registry publish flow is missing today (unit-tested
   in `packages/registry-server/src/server.test.ts`, but not end-to-end
   through the simulated internet). Add e2e for this as part of the
   testability work.

## Implementation Plan

**Phase 1 — Skeleton.**
- Create `apps/celilo/src/cli/commands/publish/` directory.
- Move existing `scripts/publish.ts` logic into the new structure,
  one phase at a time. Phase 1's `workspace.ts` first, since it's
  the most contained.
- Wire `celilo publish` as a top-level subcommand (registers in
  `command-registry.ts` and `completion.ts`).
- Keep `scripts/publish.ts` working as a passthrough to `celilo
  publish` during the migration: `bun scripts/publish.ts` →
  `bun apps/celilo/src/cli/index.ts publish`.

**Phase 2 — Planning/execution split.**
- Define `PublishPlan` type.
- Refactor each phase to plan → execute. Pure planning code is
  unit-tested.
- Dry-run becomes `plan() && printPlan()`.

**Phase 3 — Alpha tagging.**
- Migrate the `--alpha` / `--promote` logic from
  [[v2/FIRST_PUBLILO_ALPHA_TAGGING.md]] into the new
  `alpha.ts` module. (If the alpha-tagging slice has already shipped
  in `scripts/publish.ts`, this is a code move + tests.)

**Phase 4 — Changesets.**
- Add `@changesets/cli` as a dev dep.
- Wire `bun changeset` into the workflow (init `.changeset/`).
- `celilo publish` reads pending changesets to compute version bumps.
  If no changesets present, falls back to current "operator manually
  bumped package.json" behavior (preserves muscle memory during
  migration).

**Phase 5 — Test surface.**
- Unit tests for every pure planner.
- Integration test against verdaccio (or similar local-npm).
- CI step: fresh-dir consumer test.

**Phase 6 — Subsume `cele2e build-infra` (moved).**
- Originally lived here; moved into
  [[v2/MODULES_SHIP_E2E_FIXTURES.md]] on 2026-05-17 since it's
  gated on that doc's Phase 2 landing. Keeping the work item
  co-located with its prerequisite simplifies scheduling — when
  fixtures-on-the-registry lands, the `cele2e build-infra`
  absorption is the next sentence of the same story.

## Migration Notes

The current `scripts/publish.ts` is in active operator use today. Don't
break it during migration:
- Phase 1 keeps `bun scripts/publish.ts` working by making it a
  passthrough to the new CLI.
- Every subsequent phase preserves the same flag surface (`--dry-run`,
  `--alpha`, `--allow-stale`, etc.).
- Operator's muscle memory (`bun run publish`) stays.

Estimated total effort: ~3-5 days of focused work, depending on how
much of the changesets integration is library vs. roll-our-own.

## Testing Strategy

(Most of this is in §8 above.) The headline goal: **the publish flow
should have its own automated test suite**. The fact that it doesn't
today is the reason we burned 0.7.11, 0.7.12, 0.7.13 chasing a bug —
each iteration was a real publish because there was no faster way to
verify.

Concretely:
- `apps/celilo/src/cli/commands/publish/**/*.test.ts` for unit tests.
- `apps/celilo/test-integration/publish/*.test.ts` for the verdaccio-
  backed flow tests.
- A CI workflow that does `cd /tmp && bun add -g
  @celilo/cli@<just-published> && celilo publish --dry-run` to
  exercise from the consumer's point of view.

## Critical Files

**New:**
- `apps/celilo/src/cli/commands/publish/` — the directory and all its
  contents.
- `apps/celilo/test-integration/publish/` — integration tests.
- `.changeset/` directory (if changesets adopted).

**Modified:**
- `apps/celilo/src/cli/command-registry.ts` — register `publish`
  subcommand.
- `apps/celilo/src/cli/completion.ts` — completions for new subcommands.
- `scripts/publish.ts` — eventually a thin shim, eventually removed.

## Related

- [[v2/FIRST_PUBLILO_ALPHA_TAGGING.md]] — the first slice; alpha logic
  lands here in Phase 3.
- [[v2/MODULES_SHIP_E2E_FIXTURES.md]] — once that's in flight,
  `cele2e build-infra` reduces to something `celilo publish e2e` can
  absorb. The absorption work item lives in that doc's "Subsuming
  `cele2e build-infra` into `celilo publish e2e`" section.
- [[v2/BUILD_BUS.md]] — `celilo publish` is where publish events get
  emitted. Cross-machine event distribution is a downstream concern.
- [[v2/NPM_CACHE_NODE.md]] — `celilo publish` is registry-target-aware
  (can publish to a private cache node as well as / instead of
  npmjs.com).
- [[v2/MANAGEMENT_AS_NETAPP.md]] — the celilo-mgmt module's CI step
  could include `celilo publish --dry-run` as a release-preview hook.
