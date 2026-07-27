## Status

**0% done (0/14 tasks).** Archive candidate: **NO** — fully unshipped.
None of the named artifacts exist and there is no `runCeliloSequence` surface. Genuine
future/unbuilt test-harness feature.
Evidence:
- Validator files absent: `packages/e2e/src/celilo-sequence-validator.ts`, `celilo-rules.ts`, `celilo-sequence-validator.test.ts` — none exist (`ls packages/e2e/src/` confirms).
- No surface / types: `grep -rn "runCeliloSequence\|SequenceStep\|CeliloState" packages/ apps/` → 0 hits.

**Capabilities touched:** `e2e-sequence-validator`

## 1. Public surface

- [ ] 1.1 Add `runCeliloSequence(steps: SequenceStep[])` to `NetworkHandle` in `types.ts` — not found.
- [ ] 1.2 Accept both free-form command strings and structured config/secret action records — not found.

## 2. Validator + rules (Phase 1: rules 1-5)

- [ ] 2.1 Create `celilo-rules.ts` — a declarative per-CLI rule table (preconditions + postconditions) — file does not exist.
- [ ] 2.2 Create `celilo-sequence-validator.ts` — parse each step, walk the sequence maintaining `CeliloState` — file does not exist.
- [ ] 2.3 Implement rule 1 (import-time capability requirement) and rule 2 (deploy-time capability requirement) — not found.
- [ ] 2.4 Implement rule 3 (required user config set) and rule 4 (required user secret staged) — not found.
- [ ] 2.5 Implement rule 5 (missing `--accept-aspects` for a base_module_aspect module in non-interactive tests) — not found.
- [ ] 2.6 Collect all violations; throw one error listing each step index, original line, and a concrete fix — before any container starts — not found.
- [ ] 2.7 Run each step via the existing `net.celilo()` path when the sequence is clean — not found.

## 3. Manifest loading

- [ ] 3.1 Read manifests from `<repo>/modules/<id>/manifest.yml` in the test process — not found.
- [ ] 3.2 For a locally-published module, read the manifest from its local path, not the registry — not found.

## 4. Tests + proof of value

- [ ] 4.1 Unit tests in `celilo-sequence-validator.test.ts` over canned manifests, one per rule — file does not exist.
- [ ] 4.2 Migrate one real test (forgejo-deploy) to `runCeliloSequence` — not found (surface does not exist).

## 5. Phase 2 (rules 6-8)

- [ ] 5.1 Rule 6 (aspect won't fan out — soft warning), rule 7 (misspelled module ID, did-you-mean), rule 8 (config of a not-yet-imported module) — not found.
