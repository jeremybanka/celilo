# Module Drift Detection — `celilo module check`

## Context

A third-party module (e.g. `~/hobby/lunacycle`) drifts away from the
framework as Celilo evolves. Mechanically, drift can come from any of:

1. **Capability versions** — module's `requires/provides` in
   `manifest.yml` vs. the framework's runtime
   `CAPABILITY_CONTRACT_VERSIONS`.
2. **Workspace deps** — `@celilo/capabilities`, `@celilo/event-bus`,
   `@celilo/cli-display` versions in the module's `package.json`
   vs. the latest published on npm.
3. **Type-level API surface** — TypeScript types from
   `@celilo/capabilities` change shape (added fields, removed fields,
   stricter generics).
4. **Celilo contract version** — `celilo_contract: "1.0"` field at the
   top of the manifest vs. the framework's current contract.
5. **Manifest schema** — the JSON Schema the framework validates the
   manifest against.
6. **Behavioral contracts** — function signatures stable, behavior
   shifts (fetch defaults, hook execution order, capability data
   shape). The type system can't express these.

Today, all six of these are detected at *publish time* — by
`module-publish.ts`, plus the import step. There's no way to ask "is
my module healthy?" *without* running a full publish, which requires
a version bump and a token. That's too much friction for the answer
to "is anything stale?".

The author of `lunacycle` (and any future third-party authors) needs
a fast, no-side-effects answer to that question. This design adds a
`celilo module check <path>` command that runs the same mechanical
validations the publish path does, plus a workspace-deps freshness
check, in seconds and without writing anything.

(6) — behavioral drift — is out of scope for this command. It's
addressed by a separate "migration index" surface (Section
*Complementary surface* below), referenced from this command's
output but implemented independently.

## User's Vision

> "It is becoming increasingly difficult to know if there's anything I
> need to do to keep the module up-to-date: are all the libraries the
> right version? Is it dependent upon the latest capability modules?
> Did anything shift in the APIs it's programming to in celilo?"

Concrete reading:

- One command to run from inside the module's repo (or against any
  path): "tell me what's stale."
- Actionable output — every flag should suggest the fix.
- Separate "you must fix this" (breaking) from "this is just nicer"
  (minor available).
- No network dependencies for the must-fix checks (capabilities,
  schema, contract); workspace-dep checks may need network and should
  degrade gracefully when offline.
- Re-uses existing publish-path validators rather than reimplementing.

## Design Decisions

### D1. The command lives at `celilo module check <path>`

Symmetric with `celilo module publish`, `celilo module import`,
`celilo module package`. Discoverable via `--help` for anyone who
already knows the `module` namespace.

`<path>` is required and points at the module's source directory
(the one containing `manifest.yml`). Defaults to `.` when omitted.
The command does not need any state from the operator's local Celilo
DB — it's a pure filesystem + manifest + npm operation.

### D2. Re-use the publish-path validators, don't fork them

`apps/celilo/src/cli/commands/module-publish.ts` already has:

- `validateCapabilityVersions(manifest)` — flags every
  `requires[X].version` exceeding the framework's runtime
  registry, every `provides[X].version` not exactly matching.
- Manifest schema validation (via `module import`'s schema check).
- TypeScript build (via `module package`'s build path).

We extract those into `apps/celilo/src/services/module-validator.ts`
(a name placeholder — see Open Questions). `module check` calls them.
`module publish` keeps calling them. Single source of truth means
publish-passing and check-passing can never disagree.

### D3. Workspace-dep freshness via real npm

The module's `package.json` declares dependencies like
`"@celilo/capabilities": "^0.1.10"`. To know if that's stale, we
need to ask npm what the latest version is. Two candidate sources:

- **Real npm** (`https://registry.npmjs.org/@celilo/capabilities`).
  Always fresh, requires public internet.
- **celilo.computer registry** — wrong layer; that registry serves
  *Celilo modules*, not the workspace packages on npm.

We use real npm. Endpoint per package:
`GET https://registry.npmjs.org/@celilo/<pkg>` → `{ "dist-tags": { "latest": "x.y.z" }, ... }`.

Comparison logic per dep, using semver:
- Installed version equals latest → ✓
- Installed within the same major as latest, but behind → `!`
  (advisory; user can bump painlessly)
- Latest is in a higher major than installed → `✗` (breaking;
  bumping requires reading migration notes)

The check skips workspace packages that aren't `@celilo/*` —
"my module uses `yaml@2.3.0` but latest is `2.4.1`" is npm's job,
not ours.

### D4. TypeScript compile is on by default, detect-and-skip when irrelevant

`bunx tsc --noEmit` against the module's tsconfig is the single
strongest API-drift check we can offer cheaply, but it has costs:

- Requires the module to actually have `node_modules` installed
  (i.e., `bun install` has been run); we'd want to print "no
  node_modules — run `bun install` first" rather than silently skip.
- Takes a few seconds (cold start with realistic codebases).
- Output is large when there are errors.

Default behavior:
- **No `tsconfig.json` AND no `.ts` files in `scripts/`** → silently
  skip with a green `✓` ("module has no TypeScript surface to check").
  Some modules are pure YAML + shell; we don't want to nag those.
- **`tsconfig.json` present** → run the build check. If
  `node_modules` is missing, print a helpful error rather than
  failing silently.
- **`.ts` files present but no tsconfig** → emit a warning with
  guidance ("add a tsconfig.json so we can typecheck against
  current @celilo types").

`--no-build` skips the check unconditionally for fast iteration.
Flag name in line with how `module publish` already treats build
steps (`--skip-modules` etc.).

### D5. Output format: human-friendly text, with optional JSON

Default output is the formatted text in the original proposal —
section headers, status icons, suggested actions, summary footer.

`--json` emits a structured payload for tooling (CI scripts,
editor extensions, the future drift-detection cron). Schema:

```json
{
  "module": { "id": "lunacycle", "version": "2.3.4", "path": "..." },
  "checks": [
    { "category": "capability", "name": "dns_registrar", "status": "warn",
      "message": "framework is at 4.1.0 (minor bump available)",
      "currentValue": "4.0.0", "suggestedValue": "4.1.0" },
    { "category": "workspace_dep", "name": "@celilo/event-bus",
      "status": "fail", "message": "latest is 0.2.0 (BREAKING)",
      "currentValue": "^0.1.4", "suggestedValue": "^0.2.0",
      "migrationUrl": "https://celilo.computer/docs/migrations/event-bus-0.2" }
  ],
  "summary": { "ok": 7, "warn": 1, "fail": 1 }
}
```

Both formats source the same internal `Check[]` array; output is
pure presentation.

### D6. Exit codes drive CI

- `0` — all checks pass
- `1` — at least one `fail` (something breaking)
- `2` — only `warn`s (advisory; CI may choose to ignore)

`--strict` collapses 1 and 2 (any non-OK is non-zero) for stricter
CI. `--ignore-warn` suppresses the 2 case (treat warnings as 0).

### D7. Offline behavior

When the workspace-dep check can't reach npm, it emits one synthetic
warning ("workspace-dep check skipped: network unavailable") rather
than failing. The other checks (capability, schema, contract,
TypeScript) work fully offline. So `celilo module check` on an
airplane prints the same useful answer for everything except deps
freshness.

## Implementation Plan

### Phase 1 — Extract validator + plumb the new command

1. **`apps/celilo/src/services/module-validator/`** — new module:
   - `index.ts` — exports `runChecks(modulePath, options): Check[]`.
     The orchestration entry. Aggregates results from individual
     checkers.
   - `capability-versions.ts` — extracted from
     `module-publish.ts#validateCapabilityVersions`. Returns
     `Check[]` instead of `string[]`.
   - `workspace-deps.ts` — new. Reads `package.json`, fetches npm
     metadata for each `@celilo/*` dep, classifies by semver
     distance.
   - `manifest-schema.ts` — extracted from `module import`'s
     schema-validation step.
   - `contract-version.ts` — checks `celilo_contract` field against
     a hardcoded current value.
   - `typescript-build.ts` — wraps `bunx tsc --noEmit` in the
     module's directory; reports stdout/stderr if non-zero.

2. **`apps/celilo/src/cli/commands/module-check.ts`** — the CLI
   command. Parses args (`--no-build`, `--json`, `--strict`,
   `--ignore-warn`), calls `runChecks`, formats output, exits with
   the appropriate code.

3. **Wire into `apps/celilo/src/cli/index.ts`** as a `module check`
   subcommand. Add to the help text and tab-completion.

4. **Refactor `module publish`** to call `runChecks` for the
   subset of validators it needs (capability versions, schema), then
   add the publish-specific steps (build, upload). No behavior
   change for publish; we're just collapsing duplicate code.

5. **Tests** — unit tests for each individual checker against
   crafted manifest fixtures; integration test that runs
   `runChecks` against a known-good fixture and a known-bad fixture
   and asserts the expected `Check[]` output.

### Phase 2 — Polish

1. **Color output** — the existing CLI display patterns in
   `@celilo/cli-display` (used by deploy progress) for consistency.
2. **`--fix` flag** for the workspace-dep check — auto-bump
   `package.json` to latest within-major. Defer to user-driven for
   cross-major (would change the major in `^0.1.10` → `^0.2.0`,
   needs human review).
3. **Suggest the migration URL** when a workspace-dep is across a
   major bump. The migration index lives at
   `https://celilo.computer/docs/migrations/<package>-<major>` —
   the URL is generated even if the page doesn't exist yet (404
   is fine; humans navigating).

### Phase 3 — Future

- **GitHub Action template** that runs `celilo module check --json
  --strict` against the module's main branch on a schedule, opens
  an issue when output changes.
- **Editor integration** — VSCode / Zed plugin that runs the check
  on manifest save. Out of scope; deferred until we have more than
  one third-party module.

## Complementary surface — migration index (separate work)

`celilo module check` catches *what* drifted but doesn't explain
*how* to fix behavioral changes. That's the job of a per-package,
per-version migration index:

```
https://celilo.computer/docs/migrations/<package>-<from>-<to>
```

E.g. `event-bus-0.1-0.2` is a markdown page describing what
changed when event-bus crossed 0.1 → 0.2 and how to update calling
code. The check command links to these pages by URL convention
(generates the URL from the major-version diff); whether the page
exists is the framework maintainer's responsibility.

This surface lives in the celilo-website Astro site. Not designed
here — separate doc when we get to it.

## Testing Strategy

- **Unit tests per checker** — each `*.ts` in `module-validator/`
  has a `*.test.ts` with crafted manifest / package.json fixtures.
  Capability check has the most surface; we cover required-too-new,
  provides-mismatch, plus the happy paths.
- **Integration test for `runChecks`** — uses
  `test-fixtures/modules/healthy/` (a known-good module) and
  `test-fixtures/modules/drifted/` (a manifest with deliberate
  capability mismatch + a stale package.json dep) and asserts the
  shape of the returned `Check[]`.
- **Workspace-dep check is mocked** — we wrap the npm fetch in an
  injectable interface so unit tests can pass canned responses
  without hitting the network. Integration test does hit real npm
  (small request, shouldn't be flaky).
- **CLI test** — invokes `bun run src/cli/index.ts module check
  test-fixtures/modules/drifted` and asserts on exit code + stdout
  substrings.

## Critical Files

**New:**

- `apps/celilo/designs/MODULE_CHECK_COMMAND.md` (this doc)
- `apps/celilo/src/services/module-validator/index.ts`
- `apps/celilo/src/services/module-validator/capability-versions.ts`
- `apps/celilo/src/services/module-validator/workspace-deps.ts`
- `apps/celilo/src/services/module-validator/manifest-schema.ts`
- `apps/celilo/src/services/module-validator/contract-version.ts`
- `apps/celilo/src/services/module-validator/typescript-build.ts`
- `apps/celilo/src/cli/commands/module-check.ts`
- `apps/celilo/test-fixtures/modules/healthy/manifest.yml`
- `apps/celilo/test-fixtures/modules/drifted/manifest.yml`
- `apps/celilo/test-fixtures/modules/drifted/package.json`

**Modified:**

- `apps/celilo/src/cli/index.ts` — register `module check` subcommand
- `apps/celilo/src/cli/completion.ts` — tab completion entry
- `apps/celilo/src/cli/commands/module-publish.ts` — refactor to use
  the new shared validator
- `apps/celilo/src/cli/command-tree-parser.ts` (if needed) — already
  parses subcommands; might need a one-liner for `module check`

**Reference:**

- `apps/celilo/src/cli/commands/module-publish.ts` — existing
  capability-version validator and manifest reader, pattern to
  preserve.
- `apps/celilo/src/cli/commands/module-import.ts` — existing
  manifest-schema validation pattern.

