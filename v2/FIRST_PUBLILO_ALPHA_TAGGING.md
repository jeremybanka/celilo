# First Publilo — Alpha Tagging

## Status

**Draft.** 2026-05-12. Smallest first slice of the [[v2/PUBLILO_CLI.md]]
vision. Done as an enhancement to `scripts/publish.ts` now; will migrate
into `publilo` when that lands. Tactical, low-risk, high-immediate-value.

## Context

Today, `bun run publish` ships every iteration as a real semver bump.
During the npm-consumer-bug shakeout on 2026-05-12, the publish pipeline
burned through `@celilo/e2e@0.7.11`, `0.7.12`, `0.7.13` in a single
afternoon — each technically a "release" published to npm and
force-pinned into the operator's global. Only the last one was
operator-verified end-to-end. The other two are noise that nonetheless
take a permanent slot in the package's version history.

Downstream consumers (lunacycle today; other npm consumers in the future)
have no signal about which version is "production-ready" vs. "publisher
chasing a bug." Every `0.7.N` looks the same to a `bun install`.

## User's Vision

Publish `X.Y.Z-alpha.N` while iterating. Promote to the real `X.Y.Z`
only after the consumer's e2e is green. Quoted (2026-05-12):

> We should probably have the practice of publishing `_alpha-<number>` or
> whatever as we're developing. We should only ever really publish a
> non-alpha release after all e2e tests are known working.

## Design Decisions

1. **Use npm's standard `--tag` mechanism.** npm publishes can be tagged
   with arbitrary dist-tags. `bun publish --tag alpha` puts the version
   under the `alpha` dist-tag instead of `latest`. Consumers running plain
   `bun add @celilo/cli` continue to get the latest non-alpha. Consumers
   running `bun add @celilo/cli@alpha` opt into the iteration stream.
   No new infrastructure; we're using a feature npm already has.

2. **Version format**: `X.Y.Z-alpha.N`. Where:
   - `X.Y.Z` is the *next intended* real version (what the publisher
     wants to ship as final).
   - `N` auto-increments per alpha within that X.Y.Z. Reset to 0 when
     the publisher bumps X.Y.Z.
   - Semver pre-release semantics: `0.7.14-alpha.0` < `0.7.14-alpha.1`
     < `0.7.14`. Tools sort correctly.

3. **`--alpha` flag on publish.** New flag on `bun run publish`:
   ```
   bun run publish --alpha
   ```
   What it does:
   - Rewrites the workspace `package.json`'s `version` to
     `X.Y.Z-alpha.N` for the publish (auto-incrementing `N` by querying
     `npm view <name> versions --json` for existing
     `X.Y.Z-alpha.*` entries).
   - Publishes with `bun publish --tag alpha`.
   - **Restores** the original `X.Y.Z` to source after publish (same
     pattern as the existing `workspace:^` rewrite). The `-alpha.N`
     mutation never lands in git.
   - Skips Phase 2 (consumer pin bumps) — alpha consumers opt in
     manually with `@alpha`, not via auto-bump.
   - Phase 3 (global install) only follows alpha if operator passes
     `--track-alpha` (default: global stays on `latest`).
   - Skips Phase 4 (module publishes to celilo.computer) unless
     operator also passes `--alpha-modules`. Module `+N` revisions are
     cheap and not the bug-shakeout pain point.

4. **`--promote` to ship the alpha as final.**
   ```
   bun run publish --promote @celilo/e2e@0.7.14-alpha.3
   ```
   What it does:
   - Verifies the alpha exists on npm (`npm view <pkg>@<alpha>`).
   - Rewrites workspace `package.json` to `0.7.14` (strips `-alpha.3`).
   - Publishes as the new `latest`.
   - Restores original (which may already be `0.7.14` if the publisher
     incremented while iterating; otherwise stays at the pre-alpha
     starting version).
   - Then runs Phase 2/3/4 normally — this IS a real release.

5. **Don't ship alphas to celilo.computer's module registry by default.**
   The module registry uses `X.Y.Z+N` revisions, not semver pre-releases.
   Cross-mapping alpha→`+N`-revision is messy and offers little value;
   modules are cheap to republish so iteration noise is tolerable. Add
   `--alpha-modules` if a specific case ever needs it.

6. **Phase 3 (global update) understands alphas.** The recently-added
   global-version verification logic (`runGlobalUpdatePhase` —
   commit `48d8091`) needs one change: when the operator publishes an
   alpha and passes `--track-alpha`, the post-update check expects the
   global to land on the alpha version, not `latest`. Without
   `--track-alpha`, alphas don't touch the global at all.

## Implementation Plan

Single-file change in `scripts/publish.ts`:

- **Flag parsing**: parse `--alpha`, `--track-alpha`, `--promote
  <pkg>@<version>`, `--alpha-modules` at the top of the script.
- **New helper** `nextAlphaNumber(name: string, semverCore: string):
  number`. Queries `npm view <name> versions --json`, filters
  `<semverCore>-alpha.<N>`, returns max+1 (or 0 if none).
- **New helper** `writeAlphaVersion(pkg: string, semverCore: string, n:
  number): string`. Rewrites the package's `package.json` `version`
  field to `<semverCore>-alpha.<n>`. Returns the original content for
  later restore (matches existing `rewriteWorkspaceDeps` pattern).
- **Branch the main flow**:
  - If `--alpha`: bun publish with `--tag alpha`. Skip Phase 2. Phase 3
    only runs if `--track-alpha`. Skip Phase 4 unless `--alpha-modules`.
  - If `--promote`: fetch the named alpha, rewrite to non-alpha, force
    re-publish, then run Phase 2/3/4 normally.
- **`bun publish` invocation**: add `--tag alpha` when in alpha mode.
- **Phase 3 verification**: when `--track-alpha`, the
  `runGlobalUpdatePhase` mismatch check should expect the alpha version
  string, not the bare `X.Y.Z`.

Estimated diff size: ~100 LoC.

## Testing Strategy

`scripts/publish.ts` has no automated tests today (it's an operator
script — testing it would require mocking npm). For this change:

1. **Manual smoke test**:
   ```
   bun run publish --alpha --dry-run
   ```
   Should print "would publish @celilo/e2e@0.7.14-alpha.0" and exit clean.

2. **Real alpha publish, verify on npm**:
   ```
   bun run publish --alpha
   npm view @celilo/e2e@alpha       # → 0.7.14-alpha.0
   npm view @celilo/e2e@latest      # → 0.7.13 (unchanged)
   ```

3. **`--promote`**:
   ```
   bun run publish --promote @celilo/e2e@0.7.14-alpha.0
   npm view @celilo/e2e@latest      # → 0.7.14
   ```

4. **Lunacycle integration test**: with an alpha on npm, lunacycle's
   plain `bun install` should NOT pull the alpha. `bun install
   @celilo/e2e@alpha` should explicitly pull it.

These can be smoke-tested manually. Automated tests can wait for
[[v2/PUBLILO_CLI.md]] — when publish logic moves into a real CLI module
with proper dependency injection.

## When this graduates to `publilo`

The logic transplants directly. The flag-level UX migrates to subcommands:

```
publilo publish --alpha
publilo promote @celilo/e2e@0.7.14-alpha.3
publilo alpha-list @celilo/e2e        # show outstanding alphas
```

No semantic change — just better surface.

## Critical Files

**Modified:**
- `scripts/publish.ts` — flag parsing, alpha version logic, promote
  path, Phase 3 alpha-aware verification.

**No new files.** All changes localized.

## Related

- [[v2/PUBLILO_CLI.md]] — the larger vision this slice belongs to.
- [[v2/BUILD_BUS.md]] — alpha publishes still emit publish events;
  subscribers can opt into alpha-stream notifications independently of
  the `latest` stream.
- [[feedback-alpha-publishes]] — the user-preference memory that
  drove this.
