## 1. Error states in the state machine

- [ ] 1.1 Add `VALIDATION_FAILED`, `PREREQ_FAILED`, `GENERATING_FAILED`, `DEPLOYMENT_FAILED` states
- [ ] 1.2 Persist structured error context (type, message, analysis, captured state) on the installation record when entering an error state
- [ ] 1.3 Implement `retryFromError(moduleId)` dispatching on state (re-validate / re-generate / retry-deploy)
- [ ] 1.4 Implement reconfigure (→ `CONFIGURED`), abort (cleanup), and `markAsFixed` (→ `INSTALLED`) transitions

## 2. Terraform failure handling

- [ ] 2.1 Detect failure via exit code + stderr; classify validate / plan / partial-apply
- [ ] 2.2 Capture and store the Terraform state on `DEPLOYMENT_FAILED`
- [ ] 2.3 Offer cleanup-and-retry with recovery actions in the failure notification
- [ ] 2.4 Serialize Terraform runs with a file-based lock and bounded wait

## 3. Ansible failure handling

- [ ] 3.1 Classify connection / task / syntax failures; capture failed task + output
- [ ] 3.2 Determine playbook idempotency and key the offered recovery actions on it
- [ ] 3.3 Retry-playbook path for idempotent playbooks; manual-fix path otherwise

## 4. Health check + capability-call handling

- [ ] 4.1 Retry health checks on a bounded timeout, tracking the set of still-failing checks
- [ ] 4.2 On timeout, fail to `DEPLOYMENT_FAILED` naming the failing checks
- [ ] 4.3 Retry cross-module capability calls with bounded exponential backoff before failing the install

## 5. Cleanup on failure

- [ ] 5.1 Destroy Terraform resources for a failed module (continue on destroy error)
- [ ] 5.2 Delete generated Terraform/Ansible dirs and `module_config_data` / `secrets` rows
- [ ] 5.3 Return the installation to `IMPORTED` after cleanup

## 6. Messaging + verification

- [ ] 6.1 Actionable error messages naming phase/task and next steps
- [ ] 6.2 Chaos tests: kill Terraform mid-apply, force an Ansible task failure, 500 a health check; assert recovery + consistent state
- [ ] 6.3 `bun test && bun run test:integration`
