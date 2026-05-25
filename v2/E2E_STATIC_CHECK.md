# E2E test static-checking — catch celilo ordering bugs before Docker boots

## Status

**Draft.** 2026-05-25. Captures a recurring friction surfaced
during forgejo-deploy.test.ts iteration: ordering and
configuration mistakes in e2e tests (wrong import order, deploy
without prerequisite, missing required config) bite at runtime,
30+ seconds into a heavy Docker run, when a static check could
have caught them in milliseconds.

Three concrete failures in one debug session illustrate the
shape:
- Run 1: `module import knot-unbound-internal` failed because
  the dns_registrar provider wasn't imported yet.
- Run 2: `module deploy knot-unbound-internal` failed because
  the dns_registrar provider wasn't deployed yet (even though
  imported).
- (Hypothetical but plausible) deploy without `module config
  set X required_var Y` would fail in the deploy planner.

All three are detectable from manifest data + the call sequence
alone, no network needed.

## Context

### What the e2e tests do today

A test file (e.g. `modules/forgejo/e2e/forgejo-deploy.test.ts`)
issues a sequence of `net.celilo('module …')` calls in a
specific order, plus configuration and secret-setting commands
between them. Each call hits a real `celilo` binary inside a
Docker container, which validates against live celilo state. If
an ordering rule is violated, the validation throws — and the
test author finds out only after the cele2e topology spins up,
modules are published, machines are added, and the failing
celilo invocation finally runs (~30 s into the test for the
fastest cases, much longer for ones that require Authentik
first-boot or similar).

The categories of issue worth catching:

| # | Class | Example |
|---|---|---|
| 1 | Import-time capability requirement | `module import knot-unbound-internal` before any dns_registrar provider has been imported. |
| 2 | Deploy-time capability requirement | `module deploy knot-unbound-internal` before namecheap is deployed (capability registered in the DB at deploy time, not import time). |
| 3 | Missing required user config | `module deploy <id>` without all `variables.owns` `required: true, source: user, default: undefined` having been set via `module config set`. |
| 4 | Missing required user secret | Same shape for `secrets.declares` `required: true` without a `generate:` block. |
| 5 | Missing aspect approval | `module import <id>` without `--accept-aspects` for a module that declares `base_module_aspect`, in a non-interactive test. The prompt will hang. |
| 6 | Aspect won't fan out | Module has an aspect but the test never approved it — fan-out at deploy time is silently skipped. Operators benefit from knowing this up front. |
| 7 | Misspelled module ID | `module import nameceap` typo'd → "module not found" but only at run time. |
| 8 | Configuration of a not-yet-imported module | `module config set forgejo …` before `module import forgejo` → "module not found". |

### Why this matters for celilo's broader goals

The user lab is moving toward a pattern where tests, scripts,
and (eventually) operator workflows are expressed as celilo
sequences. Surfacing ordering / config issues at edit time —
not deploy time — improves:

- Test author velocity (the immediate motivation).
- Operator confidence: real deploys can run the same validator
  before touching infrastructure.
- Documentation: the validator's rules describe the celilo
  contract more precisely than prose can.

## Options considered

### A. Pre-flight validator in `@celilo/e2e` ★ recommended

A new helper that takes a sequence of celilo invocations,
simulates the state transitions against manifest data, and
reports every violation up front:

```ts
await net.runCeliloSequence([
  // Either as strings, or…
  'module import namecheap',
  'module import knot-unbound-internal --accept-aspects',
  // …or as structured records for typed configuration:
  ['module', 'config', 'set', 'knot-unbound-internal', 'domain', DOMAIN],
  // Secrets are obviously structured rather than templated strings:
  { kind: 'secret', module: 'knot-unbound-internal', name: 'tsig_key', value: TSIG_KEY },
  'module deploy namecheap',
  'module deploy knot-unbound-internal',
  // …
]);
```

Inside, the validator:

1. Parses each step into a typed action.
2. Walks the sequence in order, maintaining a model of celilo's
   state: imported set, deployed set, per-module config map,
   per-module secret-set, approved-aspect set.
3. For each action, applies the relevant rules from the
   "categories" table above. Violations are collected, not
   thrown — the operator sees every issue at once.
4. If any violations: throw before launching the first celilo
   call. The error names the offending step + line + concrete
   fix (e.g., "step 4: deploy knot-unbound-internal requires
   capability dns_registrar; insert `module deploy namecheap`
   before this line").
5. If clean: actually run each step the way `net.celilo()` runs
   it today.

#### What the validator needs

- Access to module manifests. The e2e harness already mounts
  the celilo repo at `/celilo`, so manifests are reachable
  from the test process — no manifest service needed, just a
  reader.
- A model of celilo CLI semantics (which commands transition
  which state). Small declarative table.
- Diagnostic surface: where the violation appears (step index
  + the original line, since the test author wrote a JS array
  not a celilo CLI). When possible: a line number from the
  TS source via a stack trace at the call site.

#### Worked example — what runs 1 and 2 of forgejo-deploy would have shown

Without the validator, the test author saw two consecutive
~30 s failures with two distinct error messages. With the
validator, they'd see this BEFORE any docker spin-up:

```
runCeliloSequence: 2 violations

  step 3: `module import knot-unbound-internal --accept-aspects`
    knot-unbound-internal's manifest requires capability
    `dns_registrar`. No imported module provides this capability
    by step 3.
    Fix: move `module import namecheap` to before this step.

  step 9: `module deploy knot-unbound-internal`
    knot-unbound-internal's manifest requires capability
    `dns_registrar` at deploy time. No DEPLOYED module provides
    this capability by step 9.
    Fix: insert `module deploy namecheap` before this step.

Aborting before docker compose up. No containers were started.
```

Both bugs visible at edit time, in milliseconds.

#### Estimate

~1-2 days for v0 (rules 1-5). Another ~1 day for the
configuration-completeness rules (3-4-6) once the basic surface
is in place. Tests for the validator are easy — pure functions
against canned manifests.

### B. Typed builder DSL with phantom types

A new fluent API where every step transitions a phantom type
parameter representing celilo state, so the type system rejects
out-of-order calls at compile time:

```ts
const plan = celiloPlan()
  .machine('192.168.0.10', { earmark: 'knot' })
  .import('namecheap')                       // TestPlan<imported: 'namecheap'>
  .import('knot', { acceptAspects: true })   // type error if dns_registrar
                                             // isn't in imported set
  .deploy('namecheap')                       // TestPlan<deployed: 'namecheap'>
  .deploy('knot')                            // type error if not deployed
  .build();
```

#### What this needs

- Per-module types generated from manifests at build time, so
  the type system knows what each module provides/requires.
  Already partially happens for `modules/<id>/celilo/types.d.ts`
  (the module-author hook-config types); a parallel generator
  for capability metadata would extend that surface.
- A phantom-type design that tracks state correctly across
  conditional branches (e.g., what happens to the type if the
  test has `if (x) plan = plan.import('y')`?). Phantom types in
  TS get fragile around conditionals.

#### Tradeoffs vs A

- Better editor feedback (red squigglies, no run required).
- Heavier API surface to learn and maintain.
- Harder to evolve: a manifest schema change needs the
  generator + the phantom-type infrastructure to track it.
- Doesn't help operators (the runtime CLI is still
  string-based).

Estimate: ~3-5 days for v0 + ongoing maintenance of the
generator.

### C. ESLint plugin

Walk the e2e test file's AST, find `net.celilo('module …')`
calls, model the state transitions, lint violations inline. Same
feedback shape as B without rewriting the call surface.

Tradeoffs:
- Inline editor feedback, same as B.
- AST-based parsing of dynamic strings is fragile.
- Won't catch issues that depend on runtime data (which A and
  B mostly avoid by being declarative).

Estimate: ~3-5 days.

### D. Improve celilo CLI's runtime errors

Independent of A/B/C: better error messages on the celilo side
benefit ALL users, not just test authors. Add a
`celilo module check-deps <id>` command that reports what's
missing; improve "module not found" errors with "did you mean
…?" suggestions; surface aspect-not-approved as a clear
diagnostic rather than a silent skip.

This is complementary to A; it doesn't replace pre-flight
validation but it improves the experience when the validator
isn't in the loop (real operators, ad-hoc CLI use).

## Recommendation

**Ship A first.** Reasoning:

- A catches the high-frequency category (ordering errors during
  test authoring), which has been bitten repeatedly in the last
  week of forgejo work.
- The validator code is reusable: B and C would both consume
  the same rule set if we go there later.
- It's the smallest investment for the largest return on the
  specific frustration that motivated this doc.
- Doesn't preclude any other direction. If the typed-builder DSL
  (B) becomes desirable, the validator becomes its runtime
  fallback; if ESLint (C) becomes desirable, the rules port over.

D is also good and not blocked by A; could happen in parallel.

## Design sketch for A (Phase 1)

### Public surface

```ts
import type { NetworkHandle } from '@celilo/e2e/types';

interface CeliloAction {
  /** Free-form celilo CLI command, parsed by the validator. */
  cmd: string;
  /** Optional: timeout for the eventual run, passed through to net.celilo. */
  timeoutMs?: number;
}

interface CeliloStructuredAction {
  kind: 'config' | 'secret';
  module: string;
  key: string;
  value: string;  // string-typed because that's what `celilo config set` takes;
                  // secret values get the same treatment, the framework encrypts.
}

type SequenceStep = string | CeliloAction | CeliloStructuredAction;

declare module '@celilo/e2e/types' {
  interface NetworkHandle {
    runCeliloSequence(steps: SequenceStep[]): Promise<void>;
  }
}
```

Test author writes their stage 1 as one `runCeliloSequence` call
instead of dozens of `await net.celilo(...)` lines.

### Validator state machine

Per-step state:

```ts
interface CeliloState {
  // Modules known to celilo (imported but not necessarily deployed).
  imported: Set<string>;
  // Modules with at least one successful deploy.
  deployed: Set<string>;
  // module -> capability -> data shape (deployed providers).
  capabilities: Map<string, Map<string, CapabilityDataShape>>;
  // module -> approval status. 'approved' means --accept-aspects ran
  // OR interactive approval would have succeeded.
  aspectApprovals: Map<string, 'approved' | 'declined' | 'unprompted'>;
  // module -> set of config keys staged.
  configsSet: Map<string, Set<string>>;
  // module -> set of secret names staged.
  secretsSet: Map<string, Set<string>>;
}
```

Each celilo CLI invocation type defines:
- Preconditions to check against state.
- Postconditions to apply on success.

For example:

```ts
const RULES: Rule[] = [
  {
    cmd: 'module import',
    preconditions: [
      // The module manifest exists in the repo OR the registry.
      manifestExists,
      // Every capability the module requires is in some imported
      // module's `provides.capabilities`.
      capabilityRequirementsImported,
      // If the manifest has base_module_aspect: --accept-aspects
      // is present (the test is non-interactive).
      aspectApprovalAcceptable,
    ],
    postconditions: [
      addToImported,
      maybeRecordAspectApproval,  // if --accept-aspects was passed
    ],
  },
  {
    cmd: 'module deploy',
    preconditions: [
      moduleImported,
      capabilityRequirementsDeployed,
      requiredConfigSet,
      requiredSecretsStaged,
    ],
    postconditions: [
      addToDeployed,
      registerCapabilities,  // from manifest.provides
      // Aspect fan-out is observed but doesn't change state in v0;
      // could be modeled in v1 if we want to validate cross-module
      // aspect interactions.
    ],
  },
  // … `module config set`, `module secret set`, etc.
];
```

### Error reporting

Violations carry:

- The step index (1-based).
- The step's original string / object (for context).
- The rule that fired.
- A concrete suggested fix (e.g., "insert `module deploy namecheap`
  before this step").

The validator collects every violation (doesn't short-circuit on
the first one) so the test author sees the full picture, then
throws a single error containing all of them.

### Manifest loading

The validator reads manifests from `<repo>/modules/<id>/manifest.yml`
at validation time. The e2e harness already mounts the repo at
`/celilo` inside the management container; the validator runs in
the TEST process (Bun, not inside containers) and can read
manifests directly from `<repo>/modules/`.

For e2e tests that `publishModule(localPath)` a module before
running, the validator should read the manifest from `localPath`,
not the registry. This means the validator's manifest loader
needs the same source-resolution logic the harness uses for
publish — small but non-trivial.

## Phasing

- **Phase 1 (this doc)**: rules 1-5 from the table above. Hard
  errors only — anything that would fail at runtime.
- **Phase 2**: rules 6-8. Soft warnings + configuration-
  completeness. Catches "aspect won't fan out" type issues that
  don't fail the deploy but degrade behavior.
- **Phase 3+**: integrate with celilo CLI (option D direction) —
  a `celilo plan apply <yaml-file>` that uses the same validator
  for real operator workflows.

## Critical files

New:
- `apps/celilo/packages/e2e/src/celilo-sequence-validator.ts` —
  the validator itself.
- `apps/celilo/packages/e2e/src/celilo-rules.ts` — the per-CLI
  rule table.
- `apps/celilo/packages/e2e/src/celilo-sequence-validator.test.ts` —
  unit tests covering each rule.

Modified:
- `apps/celilo/packages/e2e/src/types.ts` — add
  `runCeliloSequence` to `NetworkHandle`.
- One or two existing e2e tests migrated to the new surface as
  proof of value.

## Open questions

1. **Source of truth for capability metadata at validate time.**
   Today celilo stores capability data in the DB at runtime.
   For the validator we need a static read of each module's
   `provides.capabilities` — straightforward from manifest.yml,
   but if any capability data is derived at deploy time (e.g.,
   `$self:target_ip` interpolation), the validator should
   surface that as "the deployed value will be filled in at
   runtime" rather than failing.

2. **Conditional / loop logic.** What if a test wants to call
   `runCeliloSequence` differently based on a runtime flag?
   v0 only validates a single literal array; runtime branches
   downgrade to the existing `net.celilo()` pattern. Worth
   stating explicitly so test authors know when to use which
   surface.

3. **Migration path.** Migrate forgejo-deploy.test.ts and
   knot-unbound-internal/e2e/aspect-fanout.test.ts as the first
   real users? Or ship the validator with one synthetic test
   and let module authors migrate at their own pace?
   Pragmatically: convert one real test as part of shipping
   so the API gets exercised against production-shape inputs.
