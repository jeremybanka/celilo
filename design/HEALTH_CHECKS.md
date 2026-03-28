# Health Check System

## Context

Deployed modules need verification that they're working correctly. The module lifecycle design (`TECHNICAL_DESIGN_MODULE_LIFECYCLE.md`, Step 11) defines a health check concept. This document refines that design based on the hook infrastructure now available.

**Key principle:** Health checks do NOT gate deployment. A module transitions to `INSTALLED` after successful Ansible execution. If a subsequent health check passes, it transitions to `VERIFIED`. This separation prevents slow-propagating conditions (DNS, certificates) from blocking an otherwise successful deployment.

## Design Decisions

### 1. Hooks, Not Declarative Checks

The lifecycle doc proposed declarative health check definitions (`type: tcp`, `type: command`, `type: log`). Now that we have a full hook execution system, health checks use the same `health_check` hook mechanism:

```yaml
# manifest.yml
hooks:
  health_check:
    script: ./scripts/health-check.ts
    timeout: 60000
```

**Why hooks over declarative:**
- Hook infrastructure already exists and is tested
- Hooks can do anything: SSH, dig, API calls, capability functions
- More flexible than a fixed set of check types
- Security can be addressed uniformly for all hooks
- Simpler manifest schema (no new `health_checks` section)

**Future Prometheus integration:** When a monitoring module is added, health check hooks can export their check definitions in a standard format that generates Prometheus scrape configs. The hook knows what it checks — it can return metadata alongside results.

### 2. Module State: INSTALLED → VERIFIED

```
IMPORTED → CONFIGURED → GENERATING → DEPLOYING → INSTALLED → VERIFIED
```

- **INSTALLED**: Terraform + Ansible completed successfully. Infrastructure is deployed.
- **VERIFIED**: Health checks have passed. Everything is confirmed working.

State transitions:
- Deploy success → `INSTALLED`
- `conductor module health <id>` passes → `VERIFIED`
- `conductor module health <id>` fails after being VERIFIED → back to `INSTALLED`
- Re-deploy → back to `INSTALLED` (re-verification needed)

### 3. Health Check Hook Contract

The `health_check` hook returns structured results:

```typescript
interface HealthCheckResult {
  status: 'healthy' | 'degraded' | 'unhealthy';
  checks: HealthCheckItem[];
}

interface HealthCheckItem {
  name: string;                        // Machine-readable identifier
  status: 'pass' | 'warn' | 'fail';   // Individual check result
  message: string;                     // Human-readable description
  details?: string;                    // Optional debug info
}
```

Mapping:
- All pass → `healthy` → module state becomes `VERIFIED`
- Any warn, no fail → `degraded` → module stays `INSTALLED`
- Any fail → `unhealthy` → module stays `INSTALLED`

### 4. Local Execution with SSH for Remote Checks

Health check hooks run on the management machine (like all hooks). When they need to check something on remote infrastructure, they SSH in:

```typescript
export default async function healthCheck(context: HookContext): Promise<HealthCheckResult> {
  const ip = context.config.ip_primary as string;
  const checks: HealthCheckItem[] = [];

  // Local check: query DNS from management machine
  const { execSync } = await import('node:child_process');
  const digResult = execSync(`dig ${context.config.primary_domain} SOA +short @${ip}`, {
    encoding: 'utf-8',
    timeout: 10000,
  }).trim();

  checks.push({
    name: 'soa_serving',
    status: digResult.length > 0 ? 'pass' : 'fail',
    message: digResult.length > 0 ? `SOA: ${digResult}` : 'Knot is not serving SOA',
  });

  // Remote check: SSH into VPS to check service status
  const sshResult = execSync(`ssh -o StrictHostKeyChecking=no root@${ip} systemctl is-active knot`, {
    encoding: 'utf-8',
    timeout: 10000,
  }).trim();

  checks.push({
    name: 'knot_running',
    status: sshResult === 'active' ? 'pass' : 'fail',
    message: sshResult === 'active' ? 'Knot DNS is active' : `Knot status: ${sshResult}`,
  });

  // Local check: NS propagation from public DNS
  try {
    const nsResult = execSync(`dig ${context.config.primary_domain} NS +short @8.8.8.8`, {
      encoding: 'utf-8',
      timeout: 10000,
    }).trim();

    const propagated = nsResult.includes('ns1');
    checks.push({
      name: 'ns_propagated',
      status: propagated ? 'pass' : 'warn',
      message: propagated
        ? `NS: ${nsResult.split('\n').join(', ')}`
        : 'NS records not yet propagated (can take up to 48h)',
    });
  } catch {
    checks.push({
      name: 'ns_propagated',
      status: 'warn',
      message: 'Could not query Google DNS for NS records',
    });
  }

  return {
    status: checks.some(c => c.status === 'fail') ? 'unhealthy'
      : checks.some(c => c.status === 'warn') ? 'degraded'
      : 'healthy',
    checks,
  };
}
```

### 5. CLI Command

```bash
# Check all deployed modules
conductor module health

# Check one module
conductor module health dns-external

# Machine-readable output
conductor module health --json

# Watch mode (poll on interval)
conductor module health --watch [--interval 60]
```

### 6. CLI Output

```
$ conductor module health

  dns-external ● healthy → VERIFIED
    ✓ knot_running     Knot DNS is active
    ✓ soa_serving      SOA: dns-ext.iamtheinternet.org. admin.iamtheinternet.org. 2024010101 3600 900 604800 86400
    ⚠ ns_propagated    NS records not yet propagated (can take up to 48h)

  namecheap ● healthy → VERIFIED
    ✓ session_valid    Namecheap session is valid

  gmail ● healthy → VERIFIED
    ✓ oauth_token      OAuth token is valid
    ✓ email_access     Can search emails

  caddy — no health check defined (INSTALLED)
```

Note: `degraded` (warn but no fail) still results in VERIFIED — warnings are informational (like DNS propagation pending).

Actually, let me reconsider: should `degraded` still verify? It depends on whether warnings represent "working but not ideal" vs "not yet working." NS propagation is "not yet working" but we know it will resolve. Let's say: `healthy` OR `degraded` → VERIFIED.

### 7. Watch Mode

```
$ conductor module health --watch --interval 60

  [19:00:00] dns-external ⚠ degraded (2 pass, 1 warn)
  [19:01:00] dns-external ⚠ degraded (2 pass, 1 warn)
  [19:05:00] dns-external ✓ healthy (3 pass) → VERIFIED
```

## Implementation Plan

### Phase 1: CLI Command + Hook Invocation

**Files:**
```
conductor/backend/src/cli/commands/module-health.ts
conductor/backend/src/services/health-runner.ts
```

- `conductor module health [module-id]` command
- Invokes `health_check` hook on modules
- Parses structured return value
- Formatted output with status symbols
- Updates module state to VERIFIED on success
- `--json` flag

### Phase 2: Module Health Check Scripts

**Files:**
```
conductor/modules/dns-external/scripts/health-check.ts
conductor/modules/namecheap/scripts/health-check.ts
conductor/modules/gmail/scripts/health-check.ts
```

### Phase 3: Watch Mode

- `--watch` flag with configurable interval
- Clear/refresh terminal output
- Status change detection

### Phase 4: Post-Deploy Suggestion

After successful deploy, suggest running health check:
```
✓ Module 'dns-external' deployed successfully (INSTALLED)

  Run health checks: conductor module health dns-external
```

## Module-Specific Health Checks

**dns-external:**
- Knot service running (SSH: `systemctl is-active knot`)
- SOA record served (dig from management machine)
- NS propagation (dig @8.8.8.8) — warn if pending

**namecheap:**
- Session cookies valid (test API call with cookies)
- API access enabled (test API call)

**gmail:**
- OAuth token valid (list 1 message)
- Can search emails (test search)

**caddy (future):**
- Caddy service running (SSH)
- HTTPS certificate valid and not expiring soon
- Upstream services reachable

## Success Criteria

- [ ] `conductor module health` shows status for all deployed modules
- [ ] `conductor module health dns-external` runs health check hook, shows results
- [ ] Passing health check transitions module state to VERIFIED
- [ ] `--json` produces valid structured output
- [ ] Modules without health_check hooks show "no health check defined"
- [ ] dns-external health check verifies Knot + SOA + NS propagation
