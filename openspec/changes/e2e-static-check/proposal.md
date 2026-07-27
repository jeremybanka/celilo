## Why

An e2e test issues a sequence of `celilo` CLI calls in a specific order. Ordering and
configuration mistakes — importing a module before its capability provider, deploying before
the provider is deployed, deploying without required config/secrets — currently bite at
runtime, 30+ seconds into a heavy Docker run, when a static check could catch them in
milliseconds. One forgejo-deploy debug session hit three such failures in a row, each a
~30 s round-trip, all detectable from manifest data + the call sequence alone with no network.

This change is unshipped. It adds the recommended Option A: a **pre-flight validator** in
`@celilo/e2e` that takes a sequence of celilo invocations, simulates the state transitions
against manifest data, collects *every* violation, and aborts before `docker compose up` if
any are found — with a concrete suggested fix per violation. The validator's rule set is
reusable: a future typed-builder DSL or ESLint plugin would consume the same rules, and the
same validator can later back a real operator `celilo plan apply` workflow (option D).

## What Changes

- A new `net.runCeliloSequence(steps)` surface SHALL accept a sequence of celilo actions
  (free-form command strings and structured config/secret records).
- The validator SHALL walk the sequence in order, maintaining a model of celilo state
  (imported set, deployed set, per-module config/secret sets, approved-aspect set) built from
  module manifests.
- For each step it SHALL apply the ordering/config rules and **collect all violations**
  (not short-circuit), then throw a single error naming every offending step + its original
  line + a concrete fix, **before any container starts**.
- If clean, it SHALL run each step the way `net.celilo()` runs it today.
- **Phase 1** covers the hard-error rules (import/deploy capability requirements, missing
  required config, missing required secrets, missing aspect approval). **Phase 2** adds the
  soft-warning / completeness rules (aspect won't fan out, misspelled module ID, config of a
  not-yet-imported module).
- The validator SHALL read manifests from the mounted repo (`<repo>/modules/<id>/manifest.yml`),
  and for a locally-published module read from its local path, not the registry.

## Capabilities

### New Capabilities

- `e2e-sequence-validator`: a pre-flight validator that statically checks a celilo call
  sequence against manifest data and aborts before Docker on any ordering/config violation.

### Modified Capabilities

<!-- none: additive test-harness surface; no existing OpenSpec capability contract changes. -->

## Impact

- New: `packages/e2e/src/celilo-sequence-validator.ts` (the validator),
  `packages/e2e/src/celilo-rules.ts` (per-CLI rule table),
  `packages/e2e/src/celilo-sequence-validator.test.ts` (pure-function unit tests over canned
  manifests).
- Modified: `packages/e2e/src/types.ts` — add `runCeliloSequence` to `NetworkHandle`; one or
  two existing e2e tests migrated to the new surface as proof of value
  (candidates: forgejo-deploy, knot-unbound-internal aspect-fanout).
- Complementary but out of scope: option D (better celilo CLI runtime errors /
  `celilo module check-deps`).
