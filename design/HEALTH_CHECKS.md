# Health Check System

## Context

Deployed plugins need verification that they're working correctly. The plugin lifecycle design (`TECHNICAL_DESIGN_PLUGIN_LIFECYCLE.md`, Step 11) defines a declarative health check system with post-deploy verification. This document extends that design with a CLI-accessible health check runner that can be invoked on-demand.

**From the lifecycle design:**
> Conductor performs health checks ONCE after deployment to verify the plugin is working. Ongoing monitoring is delegated to Prometheus/Grafana.
> - Conductor's role: Verify successful initial deployment
> - Prometheus's role: Continuous monitoring, alerting, metrics

This design adds: on-demand health checks via CLI, so users can verify status at any time without re-deploying.

## Existing Design (from TECHNICAL_DESIGN_PLUGIN_LIFECYCLE.md)

The lifecycle doc defines health checks as **declarative manifest entries** with typed checks:

```yaml
health_checks:
  - name: dns_tcp
    type: tcp
    target: $self:server.ip.primary
    port: 53
    timeout: 5

  - name: dns_query
    type: command
    command: "dig @$self:server.ip.primary example.com +short"
    expect_output_contains: "."

  - name: knot_service
    type: log
    log_file: /var/log/knot/knot.log
    pattern: "error|failed"
    expect: absent
```

Check types:
- **`tcp`** — Connect to host:port, pass if connection succeeds
- **`command`** — Run command on target via SSH, check output or exit code
- **`log`** — Read remote log file, check for pattern presence/absence

This approach runs checks **on the target machine** via SSH, not locally.

## What This Design Adds

### 1. CLI Command

```bash
# Check all deployed plugins
conductor plugin health

# Check one plugin
conductor plugin health dns-external

# Machine-readable output
conductor plugin health --json

# Watch mode (poll on interval)
conductor plugin health --watch [--interval 60]
```

### 2. On-Demand vs Post-Deploy

The lifecycle design runs health checks once after deploy. This design reuses the same check definitions for on-demand verification:

| Context | When | Blocking? | Retries |
|---------|------|-----------|---------|
| Post-deploy | After Ansible completes | Yes — blocks deploy | Yes, with timeout |
| On-demand CLI | User runs `plugin health` | No | Single attempt |
| Watch mode | Repeated on interval | No | Each poll is single attempt |

### 3. Health Check Runner

The `HealthChecker` service (from lifecycle design) is extended to support both contexts:

```typescript
interface HealthCheckOptions {
  /** Post-deploy mode: retry until all pass or timeout */
  mode: 'post-deploy' | 'on-demand';
  /** Timeout for post-deploy retries (default: 300s) */
  timeout?: number;
}

interface HealthCheckResult {
  pluginId: string;
  status: 'healthy' | 'degraded' | 'unhealthy' | 'no-checks';
  checks: HealthCheckItem[];
  timestamp: string;
}

interface HealthCheckItem {
  name: string;
  type: 'tcp' | 'command' | 'log';
  status: 'pass' | 'warn' | 'fail';
  message: string;
  details?: string;
}
```

### 4. Remote Execution

Commands run on the deployed infrastructure via SSH, NOT on the management machine. This is critical for security (no arbitrary code execution locally) and accuracy (checks run where the service lives).

```typescript
// Check runs on the target VPS, not locally
async function executeRemoteCheck(
  targetIp: string,
  sshUser: string,
  command: string,
  timeout: number,
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  // Uses the same SSH infrastructure as deploy-ssh.ts
}
```

### 5. Manifest Schema Extension

Add `health_checks` to the manifest schema alongside existing `hooks`:

```yaml
# In manifest.yml
health_checks:
  - name: knot_running
    type: command
    command: "systemctl is-active knot"
    expect_exit_code: 0

  - name: soa_serving
    type: command
    command: "dig {{ primary_domain }} SOA +short @{{ ip_primary }}"
    expect_output_contains: "."

  - name: ns_propagated
    type: command
    command: "dig {{ primary_domain }} NS +short @8.8.8.8"
    expect_output_contains: "ns1"
    # This check runs locally (no SSH needed — querying public DNS)
    local: true
```

The `local: true` flag runs the command on the management machine instead of via SSH. Useful for checks that query external services.

### 6. CLI Output

```
$ conductor plugin health

  dns-external ● healthy
    ✓ knot_running     Knot DNS service is active
    ✓ soa_serving      SOA: dns-ext.iamtheinternet.org. admin.iamtheinternet.org. ...
    ⚠ ns_propagated    NS records not yet visible from Google DNS (propagation pending)

  namecheap ● healthy
    ✓ session_valid    Namecheap session is valid
    ✓ api_enabled      API access is enabled

  gmail ● healthy
    ✓ oauth_token      OAuth token is valid
    ✓ email_access     Can search emails via Gmail API

  caddy — no health checks defined
```

### 7. Post-Deploy Integration

After Ansible completes successfully, the deploy flow runs health checks as a verification gate:

```typescript
// In plugin-deploy.ts, after executeAnsible:
if (manifest.health_checks && manifest.health_checks.length > 0) {
  const healthResult = await runHealthChecks(pluginId, manifest, db, {
    mode: 'post-deploy',
    timeout: 300000, // 5 minutes
  });

  if (healthResult.status === 'unhealthy') {
    return {
      success: false,
      error: `Deployment succeeded but health checks failed:\n${formatHealthResults(healthResult)}`,
      phases: { ...phases, healthCheck: false },
    };
  }

  phases.healthCheck = true;
}
```

### 8. Database Storage

Health check results are stored for history and dashboard display (from lifecycle design):

```sql
CREATE TABLE health_checks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  plugin_id TEXT NOT NULL REFERENCES plugins(id) ON DELETE CASCADE,
  check_name TEXT NOT NULL,
  check_type TEXT NOT NULL,
  status TEXT NOT NULL,  -- 'passing', 'failing', 'warning'
  last_check INTEGER NOT NULL DEFAULT (unixepoch()),
  last_message TEXT
);
```

## Implementation Plan

### Phase 1: Manifest Schema + Health Check Runner

- Add `health_checks` to `PluginManifestSchema`
- Implement `HealthChecker` service with TCP, command, and log check types
- SSH-based remote command execution
- Variable resolution in check definitions (`$self:` references)

### Phase 2: CLI Command

- `conductor plugin health [plugin-id]` command
- Formatted output with status symbols
- `--json` flag
- Tab completion

### Phase 3: Post-Deploy Integration

- Run health checks after Ansible in deploy flow
- Retry logic with timeout for post-deploy verification
- Store results in `health_checks` table

### Phase 4: Plugin Health Check Definitions

- dns-external: Knot running, SOA serving, NS propagation
- namecheap: session validity, API access
- gmail: OAuth token, email search

### Phase 5: Watch Mode

- `--watch` flag with configurable interval
- Status change detection and display

## Risks and Mitigations

**Risk: SSH key management for remote checks**
- Health checks need SSH access to deployed infrastructure
- Mitigation: Reuse the same SSH key management as deploy-ssh.ts

**Risk: Health checks timing out**
- Remote commands may hang (network issues, DNS timeout)
- Mitigation: Per-check timeout with sensible defaults (5s for TCP, 30s for commands)

**Risk: Security of remote command execution**
- Commands in manifest run on target machines
- Mitigation: Commands are defined by plugin authors (trusted), not user input. SSH access is already granted during deployment.

## Relationship to Prometheus

Health check definitions serve double duty:
1. Post-deploy verification (Conductor)
2. Monitoring configuration source (Prometheus)

When a monitoring plugin (future) is deployed, it can read health check definitions from other plugins to auto-generate Prometheus scrape configs and alert rules. This avoids maintaining monitoring configuration separately from deployment verification.
