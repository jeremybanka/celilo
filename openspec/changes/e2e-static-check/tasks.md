## 1. Public surface

- [ ] 1.1 Add `runCeliloSequence(steps: SequenceStep[])` to `NetworkHandle` in `types.ts`
- [ ] 1.2 Accept both free-form command strings and structured config/secret action records

## 2. Validator + rules (Phase 1: rules 1-5)

- [ ] 2.1 Create `celilo-rules.ts` — a declarative per-CLI rule table (preconditions + postconditions)
- [ ] 2.2 Create `celilo-sequence-validator.ts` — parse each step, walk the sequence maintaining `CeliloState` (imported/deployed/config/secret/aspect sets)
- [ ] 2.3 Implement rule 1 (import-time capability requirement) and rule 2 (deploy-time capability requirement)
- [ ] 2.4 Implement rule 3 (required user config set) and rule 4 (required user secret staged)
- [ ] 2.5 Implement rule 5 (missing `--accept-aspects` for a base_module_aspect module in non-interactive tests)
- [ ] 2.6 Collect all violations; throw one error listing each step index, original line, and a concrete fix — before any container starts
- [ ] 2.7 Run each step via the existing `net.celilo()` path when the sequence is clean

## 3. Manifest loading

- [ ] 3.1 Read manifests from `<repo>/modules/<id>/manifest.yml` in the test process
- [ ] 3.2 For a locally-published module, read the manifest from its local path (mirror the harness's publish source-resolution), not the registry

## 4. Tests + proof of value

- [ ] 4.1 Unit tests in `celilo-sequence-validator.test.ts` over canned manifests, one per rule
- [ ] 4.2 Migrate one real test (forgejo-deploy) to `runCeliloSequence` to exercise production-shape inputs

## 5. Phase 2 (rules 6-8)

- [ ] 5.1 Rule 6 (aspect won't fan out — soft warning), rule 7 (misspelled module ID, did-you-mean), rule 8 (config of a not-yet-imported module)
