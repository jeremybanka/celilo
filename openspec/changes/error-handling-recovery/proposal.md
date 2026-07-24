## Why

When a module deployment fails partway — Terraform partial-apply, a failed
Ansible task, a health check that never converges, or a cross-module capability
call that errors — Celilo currently has no defined error states, no recovery
path, and no cleanup. A failed install can leave orphaned Proxmox resources,
stale generated files, and DB records with no way for the operator to retry,
reconfigure, or abort cleanly. This change introduces explicit error states in
the module lifecycle state machine plus the recovery, cleanup, and manual-
intervention flows around them.

## What Changes

- Add error states to the module lifecycle state machine (`VALIDATION_FAILED`,
  `PREREQ_FAILED`, `GENERATING_FAILED`, `DEPLOYMENT_FAILED`) reachable from the
  corresponding phase, each carrying structured error context.
- Add `retryFromError` transitions: retry the failed step, reconfigure, abort, or
  mark-as-fixed after manual intervention.
- Classify and handle Terraform failures (validate / plan / partial-apply),
  surfacing the captured Terraform state and offering cleanup-and-retry.
- Classify and handle Ansible failures (connection / task / syntax), keying the
  offered recovery actions on whether the playbook is idempotent.
- Retry health checks with a bounded timeout; fail to `DEPLOYMENT_FAILED` with the
  still-failing checks named when the timeout elapses.
- Retry cross-module capability calls with bounded exponential backoff before
  failing the install.
- Provide cleanup-on-failure (destroy Terraform resources, delete generated files
  and DB records, return to `IMPORTED`) as the recovery model in place of rollback.
- Serialize Terraform runs with a file-based lock.
- Actionable, specific error messages that name the failed phase/task and next
  steps.

## Capabilities

### New Capabilities

- `module-error-recovery`: error states in the module lifecycle, per-phase failure
  classification, retry/cleanup/manual-fix transitions, and Terraform run locking.

### Modified Capabilities

<!-- none: introduces a new capability rather than modifying an existing contract -->

## Impact

- Module lifecycle state machine (`ModuleManager`) — new error states + transitions.
- Deploy pipeline — Terraform/Ansible failure classification and capture of
  partial state, health-check retry loop, capability-call retry.
- New cleanup path deleting generated Terraform/Ansible dirs and `module_config_data`
  / `secrets` rows for a failed module.
- File-based Terraform lock under the data dir.
- CLI: `celilo logs`, `celilo ssh`, state-inspection surfaces used for manual fixes.
