# Technical Design: Error Handling & Recovery

## Status
🚧 **DRAFT** - Not yet reviewed

## Document Purpose

This document defines how Conductor handles errors gracefully and allows recovery from failure states.

Covers:
1. **State Machine Error States**: What happens when transitions fail
2. **Terraform Failure Handling**: Partial applies, state corruption
3. **Ansible Failure Handling**: Failed tasks, unreachable hosts
4. **Rollback Strategies**: Can we undo failed operations?
5. **Manual Intervention**: When user needs to fix things manually
6. **Monitoring & Alerts**: How do we detect failures?

## Related Documents
- [Plugin Lifecycle](./TECHNICAL_DESIGN_PLUGIN_LIFECYCLE.md) - State machine definition

## Error Handling Philosophy

1. **Fail Fast**: Detect errors early (validation phase, not deployment)
2. **Provide Context**: Error messages must be actionable
3. **Enable Recovery**: User should be able to retry or fix manually
4. **Don't Hide Failures**: Show full error output, don't abstract too much
5. **Log Everything**: All errors logged with full context

## 1. State Machine Error States

### Current State Machine

```
IMPORTED → VALIDATED → INSTALL_REQUESTED → CONFIGURED → GENERATING → DEPLOYING → INSTALLED
```

### Error States

Each state can transition to an error state:

```
IMPORTED → VALIDATED → INSTALL_REQUESTED → CONFIGURED → GENERATING → DEPLOYING → INSTALLED
              ↓              ↓                  ↓            ↓            ↓
         VALIDATION_     PREREQ_          GENERATING_  DEPLOYMENT_
         FAILED         FAILED           FAILED       FAILED
```

### Error State Details

**VALIDATION_FAILED**:
- Manifest invalid (schema errors)
- Required files missing
- Capability schemas don't exist
- **Recovery**: Fix manifest and re-import

**PREREQ_FAILED**:
- Required capabilities not available
- Dependency cycle detected
- **Recovery**: Install missing plugins first, or wait for dependencies

**GENERATING_FAILED**:
- Variable resolution failed (missing variables)
- Template processing error
- Build script failed
- **Recovery**: Fix configuration, check logs, retry

**DEPLOYMENT_FAILED**:
- Terraform apply failed
- Ansible playbook failed
- Health checks failed
- **Recovery**: Depends on what failed (see below)

### State Transitions from Error States

From error states, user can:
1. **Retry**: Re-run the failed step (only if safe)
2. **Reconfigure**: Go back to CONFIGURED state, change config
3. **Abort**: Cancel installation, clean up resources
4. **Manual Fix**: User fixes issue manually, marks as resolved

```typescript
// PluginManager.ts
async retryFromError(pluginId: string): Promise<void> {
  const installation = await this.getInstallation(pluginId);

  switch (installation.state) {
    case 'VALIDATION_FAILED':
      // Re-import the plugin
      return this.validatePlugin(pluginId);

    case 'GENERATING_FAILED':
      // Re-run generation
      return this.generateConfigs(pluginId);

    case 'DEPLOYMENT_FAILED':
      // This is tricky - need to determine if safe to retry
      return this.retryDeployment(pluginId);

    default:
      throw new Error(`Cannot retry from state: ${installation.state}`);
  }
}
```

## 2. Terraform Failure Handling

### Types of Terraform Failures

**1. Validation Errors**:
- Invalid Terraform syntax
- Resource type doesn't exist
- **When**: During `terraform validate`
- **Impact**: Nothing created yet, safe to fix and retry

**2. Planning Errors**:
- Can't fetch provider
- Missing variables
- **When**: During `terraform plan`
- **Impact**: Nothing created yet, safe to fix and retry

**3. Apply Errors (Partial Apply)**:
- Resource creation failed midway
- Some resources created, others failed
- **When**: During `terraform apply`
- **Impact**: **PARTIAL STATE** - some resources exist in Proxmox
- **Example**: LXC container created, but network configuration failed

### Handling Partial Terraform State

**Terraform State File**:
- Conductor maintains Terraform state at `/data/terraform.tfstate`
- State tracks what resources actually exist
- If apply fails, state file reflects partial reality

**Recovery Options**:

**Option A: Terraform Taint & Retry**:
```bash
# Mark failed resource as tainted
terraform taint proxmox_lxc.plugin_container

# Retry apply - will recreate tainted resource
terraform apply
```

**Option B: Manual Cleanup + Retry**:
```bash
# Manually delete partially created resources in Proxmox
pct destroy 101

# Remove from Terraform state
terraform state rm proxmox_lxc.plugin_container

# Retry apply - will create from scratch
terraform apply
```

**Option C: Accept Partial State**:
- Leave what was created
- Try to continue from where it failed
- Risky - might leave system in inconsistent state

**Conductor's Approach**:
1. **Detect Failure**: Check Terraform exit code and stderr
2. **Parse Error**: Try to understand what failed
3. **User Decision**: Show user the state and options
4. **Recommended Action**: Usually "cleanup and retry"

```typescript
async handleTerraformFailure(
  pluginId: string,
  error: TerraformError
): Promise<void> {
  // Log full error
  await this.logError(pluginId, 'terraform', error);

  // Parse error message to understand what failed
  const analysis = this.analyzeTerraformError(error);

  // Update installation state
  await this.updateInstallationState(pluginId, 'DEPLOYMENT_FAILED', {
    error_type: 'terraform',
    error_message: error.message,
    error_analysis: analysis,
    terraform_state: await this.getTerraformState(pluginId),
  });

  // Notify user with recovery options
  await this.notifyUser(pluginId, {
    title: 'Terraform Apply Failed',
    message: error.message,
    analysis: analysis.explanation,
    actions: [
      { label: 'View Logs', action: 'view-logs' },
      { label: 'Cleanup & Retry', action: 'cleanup-retry' },
      { label: 'Manual Fix', action: 'manual-fix' },
    ],
  });
}
```

### Terraform State Locking

**Problem**: Multiple Conductor processes trying to run Terraform simultaneously

**Solution**: Use Terraform state locking
- SQLite doesn't support native locking
- Use file-based lock: `/data/terraform.lock`
- Or: Use Terraform Cloud for remote state (overkill?)

```typescript
async acquireTerraformLock(pluginId: string): Promise<void> {
  const lockFile = `/data/terraform-${pluginId}.lock`;
  const maxWaitTime = 30000; // 30 seconds
  const startTime = Date.now();

  while (fs.existsSync(lockFile)) {
    if (Date.now() - startTime > maxWaitTime) {
      throw new Error('Could not acquire Terraform lock');
    }
    await sleep(1000);
  }

  fs.writeFileSync(lockFile, process.pid.toString());
}
```

## 3. Ansible Failure Handling

### Types of Ansible Failures

**1. Connection Failures**:
- SSH connection refused
- Host unreachable
- SSH key rejected
- **When**: Before tasks run
- **Impact**: No changes made, safe to retry after fixing network/SSH

**2. Task Failures**:
- Task returned non-zero exit code
- Module failed to execute
- **When**: During playbook execution
- **Impact**: **PARTIAL STATE** - some tasks ran, others didn't

**3. Syntax Errors**:
- Invalid YAML
- Undefined variable
- **When**: Ansible playbook parse
- **Impact**: Nothing executed, safe to fix and retry

### Handling Partial Ansible State

**Ansible Idempotency**:
- Most Ansible modules are idempotent
- Can safely re-run playbook, it will skip completed tasks
- **Recovery**: Just retry the playbook

**Non-Idempotent Tasks**:
- Some tasks can't be safely re-run (e.g., `shell` commands)
- Need to be written with idempotency in mind
- Use `creates` or `when` conditions

**Example Problem**:
```yaml
- name: Initialize database
  shell: psql -c "CREATE DATABASE myapp"
  # Problem: If this runs twice, it fails with "database already exists"

- name: Initialize database (idempotent)
  shell: psql -c "CREATE DATABASE myapp"
  args:
    creates: /var/lib/postgresql/myapp_initialized
  # Better: Only runs if file doesn't exist
```

**Conductor's Approach**:
```typescript
async handleAnsibleFailure(
  pluginId: string,
  error: AnsibleError
): Promise<void> {
  // Log full error
  await this.logError(pluginId, 'ansible', error);

  // Check if playbook is idempotent (heuristic)
  const isIdempotent = await this.checkPlaybookIdempotency(pluginId);

  // Update installation state
  await this.updateInstallationState(pluginId, 'DEPLOYMENT_FAILED', {
    error_type: 'ansible',
    error_message: error.message,
    failed_task: error.task,
    ansible_output: error.stdout,
  });

  // Notify user with recovery options
  const actions = isIdempotent
    ? [
        { label: 'View Logs', action: 'view-logs' },
        { label: 'Retry Playbook', action: 'retry' },
        { label: 'SSH to Host', action: 'ssh' },
      ]
    : [
        { label: 'View Logs', action: 'view-logs' },
        { label: 'Manual Fix Required', action: 'manual-fix' },
      ];

  await this.notifyUser(pluginId, {
    title: 'Ansible Playbook Failed',
    message: `Task "${error.task}" failed: ${error.message}`,
    actions,
  });
}
```

## 4. Health Check Failures

### When Health Checks Fail

**After Initial Deployment**:
- Terraform and Ansible succeeded
- But health checks are failing
- Service might not be fully started yet

**Strategy**: Retry with timeout
```typescript
async executeHealthChecks(
  pluginId: string,
  timeoutMs: number = 300000
): Promise<void> {
  const startTime = Date.now();
  const checks = await this.getHealthChecks(pluginId);
  const failingChecks = new Set(checks.map(c => c.name));

  while (failingChecks.size > 0) {
    // Check timeout
    if (Date.now() - startTime > timeoutMs) {
      throw new HealthCheckTimeoutError(
        `Health checks timed out after ${timeoutMs}ms. ` +
        `Still failing: ${Array.from(failingChecks).join(', ')}`
      );
    }

    // Try all failing checks
    for (const checkName of Array.from(failingChecks)) {
      const check = checks.find(c => c.name === checkName);
      const result = await this.executeHealthCheck(pluginId, check);

      if (result.passed) {
        failingChecks.delete(checkName);
      }
    }

    // Wait before retrying
    if (failingChecks.size > 0) {
      await sleep(5000);
    }
  }
}
```

**If Still Failing After Timeout**:
- Mark installation as DEPLOYMENT_FAILED
- Show user which health checks failed
- Provide SSH access to debug

## 5. Cross-Plugin Function Call Failures

### When Function Calls Fail

**During Installation**:
- Grafana plugin calls `capability: idp` → `create_oidc_client`
- IDP plugin API returns error (e.g., Authentik API is down)

**Recovery Options**:

**Option A: Automatic Retry**:
```typescript
async executeFunctionCall(
  sourcePluginId: string,
  call: FunctionCallSpec
): Promise<any> {
  const maxRetries = 3;
  const retryDelayMs = 2000;

  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      return await this.doFunctionCall(sourcePluginId, call);
    } catch (error) {
      if (attempt === maxRetries) {
        throw error; // Give up after max retries
      }

      // Log retry attempt
      console.warn(
        `Function call failed (attempt ${attempt}/${maxRetries}): ${error.message}`
      );

      await sleep(retryDelayMs * attempt); // Exponential backoff
    }
  }
}
```

**Option B: Fail Installation**:
- Mark installation as DEPLOYMENT_FAILED
- Show user the error from the function call
- User can fix the underlying issue (e.g., restart Authentik) and retry

## 6. Rollback Strategies

### Can We Rollback?

**Challenge**: Distributed state across multiple systems
- Resources created in Proxmox
- Services running in LXC containers
- Configuration files deployed
- Database records created

**Terraform Rollback**: Not really supported
- Can destroy resources, but can't "undo" an apply
- Would need to run `terraform destroy` on the plugin

**Ansible Rollback**: Not supported
- Would need to write "undo" tasks manually
- Most modules don't have an "undo" operation

**Conductor's Approach**: **Cleanup, not Rollback**

### Cleanup on Failure

```typescript
async cleanupFailedInstallation(pluginId: string): Promise<void> {
  const installation = await this.getInstallation(pluginId);

  if (installation.state !== 'DEPLOYMENT_FAILED') {
    throw new Error('Can only cleanup failed installations');
  }

  // 1. Destroy Terraform resources
  try {
    await this.terraform.destroy(pluginId);
  } catch (error) {
    console.error('Terraform destroy failed:', error);
    // Continue with other cleanup steps
  }

  // 2. Delete generated files
  await fs.rm(`/data/generated/terraform/${pluginId}`, { recursive: true });
  await fs.rm(`/data/generated/ansible/${pluginId}`, { recursive: true });

  // 3. Delete database records
  await this.db.delete(plugin_config_data).where(eq(plugin_config_data.plugin_id, pluginId));
  await this.db.delete(secrets).where(eq(secrets.plugin_id, pluginId));

  // 4. Update installation state
  await this.updateInstallationState(pluginId, 'IMPORTED', {
    cleanup_completed: new Date(),
  });

  // User can now try installing again
}
```

## 7. Manual Intervention

### When Manual Fix is Needed

Some failures require human judgment:
- Firewall blocking traffic
- DNS misconfiguration
- Service won't start due to port conflict
- Resource limits exceeded

**Provide Tools for Manual Fix**:

**SSH Access**:
```bash
# From management UI
conductor ssh <plugin-id>

# Directly
ssh root@<container-ip>
```

**Log Access**:
```bash
# View deployment logs
conductor logs <plugin-id> --phase deployment

# View service logs
conductor logs <plugin-id> --service
```

**State Inspection**:
```bash
# View Terraform state
conductor terraform state show <plugin-id>

# View Ansible facts
conductor ansible facts <plugin-id>
```

**Mark as Fixed**:
After manual fix, user can mark installation as resolved:
```typescript
await pluginManager.markAsFixed(pluginId, {
  resolution: 'Manually restarted service',
  fixed_by: 'admin',
});

// This transitions state to INSTALLED
```

## 8. Monitoring & Alerts

### Error Detection

**Real-Time Monitoring**:
- WebSocket push to UI when state changes to error
- Show error notification immediately

**Error Metrics**:
- Track failure rates per plugin
- Track failure rates per phase (Terraform, Ansible, Health Checks)
- Alert if failure rate spikes

**Error Aggregation**:
- Group similar errors together
- "5 plugins failed with 'connection timeout'"
- Helps identify systemic issues

## 9. Error Messages & User Communication

### Principles

**Be Specific**:
❌ "Deployment failed"
✅ "Terraform apply failed: LXC container creation timed out after 60s"

**Be Actionable**:
❌ "Ansible task failed"
✅ "Ansible task 'Install Docker' failed: Package not found. Check if universe repository is enabled."

**Show Context**:
- Include relevant log excerpts
- Show what was happening when error occurred
- Link to related resources (container ID, IP address)

**Provide Next Steps**:
```
Error: Health check 'HTTP Service' is failing

Possible causes:
1. Service is still starting up (normal, will retry)
2. Service crashed on startup (check logs)
3. Firewall blocking port 8080 (check firewall rules)

Actions:
- [View Service Logs]
- [SSH to Container]
- [Retry Health Checks]
- [Force Mark as Installed] (dangerous)
```

## 10. Testing Error Handling

### Chaos Testing

**Simulate Failures**:
- Kill Terraform midway through apply
- Make Ansible playbook fail on specific task
- Make health check endpoint return 500
- Disconnect network during deployment

**Verify Recovery**:
- Can user retry?
- Is state consistent?
- Are errors logged correctly?
- Is cleanup working?

## Open Questions

1. **Automatic Rollback**: Should we attempt automatic rollback for certain failures?
2. **Partial Success**: Should we allow plugins to be partially installed?
3. **Error Reporting**: Should we send error reports to a central service (for debugging)?
4. **Recovery Workflows**: Should we have guided recovery workflows in the UI?
5. **Timeout Values**: What are appropriate timeouts for each phase?
6. **State Corruption**: What if database gets corrupted? How do we recover?

## Next Steps

1. Implement error state transitions in state machine
2. Add Terraform/Ansible error parsing
3. Build cleanup/retry functionality
4. Design error UI components
5. Write chaos tests for common failure scenarios
