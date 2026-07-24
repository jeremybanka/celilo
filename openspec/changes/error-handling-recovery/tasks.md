## Status

**~10% done (~1.5/16 implementation tasks).** Archive candidate: **NO** — the
change is essentially unimplemented. The lifecycle has a single generic `ERROR`
state (not the four discrete per-phase failure states), no `retryFromError` /
`markAsFixed` / recovery transitions, no cleanup-on-failure path, no Terraform
serialize-lock, no bounded health-check retry loop, and no capability-call
backoff. What exists is ad-hoc: exit-code + `parseTerraformError` messaging, a
single-shot health check that names its failing checks, and "fix it and re-run
`celilo module deploy`" hints.
Evidence: `apps/celilo/src/db/schema.ts:15-24` (one `ERROR` state only);
grep for `retryFromError|markAsFixed|DEPLOYMENT_FAILED` across `apps/celilo/src/`
returns nothing; `apps/celilo/src/services/module-deploy.ts:742-747` (manual-retry model).

**Capabilities touched:** `module-error-recovery`

## 1. Error states in the state machine

- [ ] 1.1 Add `VALIDATION_FAILED`, `PREREQ_FAILED`, `GENERATING_FAILED`, `DEPLOYMENT_FAILED` states — not done: only a single generic `ERROR` state exists (`apps/celilo/src/db/schema.ts:23`); no per-phase failure states
- [x] 1.2a Persist a failure message on the record — PARTIAL: only a flat `errorMessage` text column exists (`apps/celilo/src/db/schema.ts:39`)
- [ ] 1.2b Persist *structured* error context (type, analysis, captured state) — not done: no structured error-context type/column
- [ ] 1.3 Implement `retryFromError(moduleId)` dispatching on state — not done: no such function; recovery is a manual `celilo module deploy` / `run-hook` re-run (`module-deploy.ts:744-746`)
- [ ] 1.4 Implement reconfigure / abort / `markAsFixed` transitions — not found anywhere in `apps/celilo/src/`

## 2. Terraform failure handling

- [x] 2.1a Detect failure via exit code + stderr — PARTIAL: exit codes handled + `parseTerraformError` gives clear messages (`apps/celilo/src/services/deploy-terraform.ts:56,93-109`)
- [ ] 2.1b Classify validate / plan / partial-apply into recovery categories — not done: no such classification
- [ ] 2.2 Capture and store the Terraform state on `DEPLOYMENT_FAILED` — not done (no `DEPLOYMENT_FAILED`, no state capture)
- [ ] 2.3 Offer cleanup-and-retry recovery actions in the failure notification — not done
- [ ] 2.4 Serialize Terraform runs with a file-based lock + bounded wait — not done. NOTE: `deploy-terraform.ts:72-91` auto-force-unlocks Terraform's OWN stale state lock; that is a different mechanism and does not serialize celilo's concurrent runs.

## 3. Ansible failure handling

- [x] 3.1a Capture/report Ansible failures — PARTIAL: play/task output parsed, `failed`+`unreachable` counted and surfaced (`apps/celilo/src/services/deploy-ansible.ts:83-118,191`)
- [ ] 3.1b Classify connection / task / syntax failures + capture the failed task for recovery — not done
- [ ] 3.2 Determine playbook idempotency and key recovery actions on it — not done
- [ ] 3.3 Retry-playbook path for idempotent playbooks; manual-fix path otherwise — not done (manual re-run only)

## 4. Health check + capability-call handling

- [ ] 4.1 Retry health checks on a bounded timeout, tracking still-failing checks — not done: `runModuleHealthCheck` is single-shot, no retry/timeout loop (`apps/celilo/src/services/health-runner.ts:43`)
- [x] 4.2a On failure, name the failing checks — PARTIAL: failing checks are named in the error (`apps/celilo/src/services/module-deploy.ts:765-769`); but no timeout loop and no `DEPLOYMENT_FAILED` transition
- [ ] 4.3 Retry cross-module capability calls with bounded exponential backoff before failing — not done: no backoff/retry around capability calls
- Note: a health-check failure IS surfaced on its own event channel (`module-deploy.ts:302,emitHealthCheckFailed`), but that is notification, not the retry/timeout behavior 4.1/4.3 require.

## 5. Cleanup on failure

- [ ] 5.1 Destroy Terraform resources for a failed module (continue on destroy error) — not done: no failure-triggered destroy (the only `terraform destroy` is operator-initiated `module remove`)
- [ ] 5.2 Delete generated Terraform/Ansible dirs and `module_config_data` / `secrets` rows — not done
- [ ] 5.3 Return the installation to `IMPORTED` after cleanup — not done: failed deploys stay in `DEPLOYING`/`ERROR` (`module-deploy.ts:744`)

## 6. Messaging + verification

- [x] 6.1 Actionable error messages naming phase/task and next steps — DONE (superseded): messages exist but not via the full phase taxonomy — `parseTerraformError` gives clear TF messages, and deploy failures print the failing hook plus exact retry commands (`module-deploy.ts:743-746`)
- [ ] 6.2 Chaos tests (kill Terraform mid-apply, force an Ansible task failure, 500 a health check) — not found in the repo
- [ ] 6.3 `bun test && bun run test:integration` — manual/runtime — not verified here
