# Unit Test Candidates

This document tracks unit tests that should be added based on bugs found or edge cases discovered during development.

## Phase 10: Infrastructure-Derived Variables

### IPAM Provider Filtering
**File:** `src/templates/generator.ts`
**Issue:** IPAM was running for Digital Ocean services when it should only run for Proxmox
**Root Cause:** Generator checked `isContainerService` but didn't check provider type
**Test Needed:**
```typescript
describe('IPAM Auto-Allocation', () => {
  test('should skip IPAM for Digital Ocean container services', async () => {
    // Setup: Create Digital Ocean service, plugin with zone
    // Expected: IPAM allocator NOT called, no vmid/container_ip in config
  });

  test('should run IPAM for Proxmox container services', async () => {
    // Setup: Create Proxmox service, plugin with zone
    // Expected: IPAM allocator called, vmid/container_ip allocated
  });

  test('should skip IPAM for machine infrastructure', async () => {
    // Setup: Plugin with machine infrastructure selected
    // Expected: IPAM allocator NOT called
  });
});
```

### Infrastructure Variable Resolution
**Files:** `src/services/infrastructure-variable-resolver.ts`, `src/services/plugin-deploy.ts`
**Coverage:** Good (22 passing unit tests)
**Gap:** Integration test needed for full deploy workflow with Terraform output parsing

### Target Host Extraction with Infrastructure Variables
**File:** `src/services/deploy-planner.ts`
**Issue:** `extractTargetHost()` only checked `container_ip` and `vps_ip`, not `ip.primary`
**Root Cause:** Function written before Phase 10 infrastructure variable standards
**Additional Issue:** Function called during planning (before infrastructure variables resolved), so `ip.primary` didn't exist yet
**Fix:** Re-extract target host after infrastructure variable resolution in deploy workflow
**Test Needed:**
```typescript
describe('extractTargetHost', () => {
  test('should extract IP from ip.primary (Phase 10 standard)', async () => {
    // Setup: Plugin with ip.primary = "203.0.113.42"
    // Expected: targetHost.ip = "203.0.113.42"
  });

  test('should fall back to container_ip for backward compatibility', async () => {
    // Setup: Plugin with container_ip = "10.0.10.5/24", no ip.primary
    // Expected: targetHost.ip = "10.0.10.5" (CIDR stripped)
  });

  test('should fall back to vps_ip for backward compatibility', async () => {
    // Setup: Plugin with vps_ip = "198.51.100.10", no ip.primary or container_ip
    // Expected: targetHost.ip = "198.51.100.10"
  });

  test('should prioritize container_ip over ip.primary', async () => {
    // Setup: Plugin with both container_ip and ip.primary
    // Expected: Uses container_ip (maintains existing behavior)
  });
});
```

### Terraform Output Parsing
**File:** `src/services/deploy-terraform.ts`
**Function:** `parseTerraformOutputs()`
**Current:** Placeholder test file exists but skipped (requires mocking)
**Test Needed:**
```typescript
describe('parseTerraformOutputs', () => {
  test('should parse wrapped Terraform output format', async () => {
    // Mock executeBuildWithProgress to return wrapped output
    // Verify correct parsing of { value, type, sensitive } format
  });

  test('should return null when no outputs defined', async () => {
    // Mock terraform returning "no outputs" message
    // Verify null return (not an error)
  });

  test('should throw on invalid JSON', async () => {
    // Mock terraform returning malformed JSON
    // Verify descriptive error thrown
  });
});
```

**Implementation Note:** Requires refactoring to inject executor dependency or mock `executeBuildWithProgress`

### Command Execution with Script Wrappers
**File:** `src/services/build-stream.ts`
**Issue:** `spawn()` couldn't execute terraform because it's a bash script (tfenv wrapper)
**Fix:** Added `shell: true` to spawn options
**Test Needed:**
```typescript
describe('executeBuildWithProgress', () => {
  test('should execute shell script commands via shell', async () => {
    // Create a test shell script in temp directory
    // Verify it can be executed via executeBuildWithProgress
  });

  test('should execute native binaries directly', async () => {
    // Test with a native binary (e.g., /bin/ls)
    // Verify execution works
  });
});
```

### Infrastructure Variable Validation Timing
**File:** Variable validation during deployment
**Issue:** Infrastructure variables marked `required: true` fail validation before being resolved
**Root Cause:** Validation runs during auto-generation, before infrastructure variables are derived
**Fix:** Infrastructure variables should use `required: false` (they throw during resolution if truly missing)
**Test Needed:**
```typescript
describe('Infrastructure Variable Validation', () => {
  test('should allow generation when infrastructure variables are not yet resolved', async () => {
    // Setup: Plugin with source: infrastructure, required: false
    // Expected: Generation succeeds, validation deferred to deploy phase
  });

  test('should throw during resolution if required infrastructure property unavailable', async () => {
    // Setup: Plugin requires nonexistent.property from infrastructure
    // Expected: resolveInfrastructureVariables throws with clear error
    // (already tested in infrastructure-variable-resolver.test.ts)
  });
});
```

### Inventory Group Naming Convention
**File:** `src/ansible/inventory.ts`
**Issue:** Auto-generated inventory used plugin ID as group name (`[dns-external]`) but playbook expected snake_case (`dns_external`)
**Root Cause:** No convention established for inventory group names vs plugin IDs
**Fix:** Updated playbook to use plugin ID (kebab-case) to match auto-derived group name
**Note:**
- Plugin IDs use kebab-case per CLAUDE.md naming conventions
- Ansible warns about hyphens in group names but still works
- Alternative: Could auto-convert kebab-case to snake_case for group names
**Test Needed:**
```typescript
describe('extractInventoryHost', () => {
  test('should use plugin ID as default group name', async () => {
    // Setup: Plugin with ID "dns-external"
    // Expected: inventory.groups = ["dns-external"] (kebab-case, matches plugin ID)
  });

  test('should allow user override of group name', async () => {
    // Setup: Plugin with inventory.groups set to custom value
    // Expected: Uses user-provided group name
  });
});
```

### Ansible Meaningless Configuration Variables
**File:** Plugin Ansible tasks (e.g., `dns-external/ansible/roles/*/tasks/main.yml`)
**Issue:** Task failed with "'tunnel_type' is undefined" when checking `when: tunnel_type == "wireguard"`
**Root Cause:** Variable `tunnel_type` was meaningless - only one tunnel type exists (Wireguard)
**Fix:** Removed conditional entirely - Wireguard is always configured for dns-external plugin
**Best Practice:** Don't create configuration variables with only one possible value
**Lesson:** If a feature is always enabled for a plugin, don't make it conditional

### Ansible SSH Host Key Verification
**File:** `src/ansible/inventory.ts`
**Issue:** Ansible failed with "Host key verification failed" even though SSH wait succeeded
**Root Cause:** SSH wait used `-o StrictHostKeyChecking=no` but Ansible used default SSH settings
**Fix:** Added `ansible_ssh_common_args=-o StrictHostKeyChecking=no` to inventory `[all:vars]`
**Test Needed:**
```typescript
describe('generateHostsIni', () => {
  test('should include SSH options to skip host key verification', () => {
    const hosts = [{ hostname: 'test', ansibleHost: '1.2.3.4', ansibleUser: 'root', groups: ['test'] }];
    const ini = generateHostsIni(hosts);
    expect(ini).toContain('ansible_ssh_common_args=-o StrictHostKeyChecking=no');
  });
});
```

### Ansible Path Escaping
**File:** `src/services/deploy-ansible.ts`
**Issue:** Ansible command failed when paths contained spaces (macOS "Application Support" directory)
**Root Cause:** `executeBuildWithProgress` uses `shell: true`, but paths weren't escaped
**Fix:** Use `shellEscape()` on inventory and playbook paths
**Test Needed:**
```typescript
describe('executeAnsible', () => {
  test('should handle paths with spaces', async () => {
    // Setup: Plugin in directory with spaces (e.g., "test plugin")
    // Expected: Ansible executes successfully, paths properly escaped
  });

  test('should pass vault password via stdin', async () => {
    // Setup: Plugin with encrypted secrets
    // Expected: Vault password passed correctly, playbook runs
  });
});
```

### Terraform Auto-Import with Provider Credentials
**File:** `src/services/deploy-terraform.ts`
**Function:** `attemptAutoImport()`
**Issue:** Automatic recovery import failed with "No value for required variable" when trying to import existing resource
**Root Cause:** Import command only passed `TF_IN_AUTOMATION=1` but not the provider credentials (TF_VAR_*) from original apply
**Fix:** Pass `terraformEnv` (containing all provider credentials) to import command
**Bug Fixed:** 2026-03-21 (commit 717350b)
**Test Needed:**
```typescript
describe('attemptAutoImport', () => {
  test('should pass provider credentials to terraform import', async () => {
    // Setup: Mock terraform error with "CT 200 already exists on node 'node2'"
    // Mock executeBuildWithProgress to capture environment variables
    // Expected: Import called with TF_VAR_proxmox_api_url, TF_VAR_proxmox_token_id, etc.
  });

  test('should parse Proxmox LXC "already exists" error correctly', async () => {
    const errorOutput = `Error: CT 200 already exists on node 'node2'
      with proxmox_lxc.caddy,
      on main.tf line 17`;
    // Expected: resourceName = "proxmox_lxc.caddy", resourceId = "node2/lxc/200"
  });

  test('should return suggestion when resource pattern not recognized', async () => {
    const errorOutput = `Error: Unknown resource already exists`;
    // Expected: success = false, suggestion provided for manual import
  });

  test('should handle import success and allow retry', async () => {
    // Setup: Mock successful import
    // Expected: Returns success = true, allowing apply retry
  });
});
```

**Integration Test Needed:**
```typescript
describe('Terraform Recovery Workflow', () => {
  test('should recover from state drift when resource exists', async () => {
    // Setup: Create resource manually in Proxmox (simulating state drift)
    // Attempt deploy (should fail with "already exists")
    // Expected: Automatic import succeeds, retry succeeds, state synchronized
  });
});
```

### Proxmox State Recovery After Terraform Apply
**File:** `src/services/proxmox-state-recovery.ts`
**Issue:** When container deleted outside Terraform, vmid/container_ip missing from plugin_configs after recreate
**Root Cause:** Terraform state has container info but plugin_configs table doesn't get repopulated
**Fix:** Read Terraform state after successful apply and ensure vmid/container_ip exist in plugin_configs
**Bug Fixed:** 2026-03-21
**Test Needed:**
```typescript
describe('ensureProxmoxConfigFromState', () => {
  test('should recover vmid and container_ip from Terraform state', async () => {
    // Setup: Plugin exists, Terraform state has proxmox_lxc with vmid and network IP
    // Expected: vmid and container_ip written to plugin_configs
  });

  test('should skip recovery if vmid and container_ip already exist', async () => {
    // Setup: plugin_configs already has vmid=100, container_ip=10.0.10.5/24
    // Expected: Doesn't read Terraform state, preserves existing values
  });

  test('should throw error if Terraform state has no proxmox_lxc resource', async () => {
    // Setup: Terraform state exists but has no proxmox_lxc resource
    // Expected: Throws descriptive error
  });
});
```

### Infrastructure Variable Resolver Provider Detection
**File:** `src/services/infrastructure-variable-resolver.ts`
**Issue:** Digital Ocean output validation applied to Proxmox deployments
**Root Cause:** Checked `if (terraformOutputs)` instead of `service.providerName` to distinguish providers
**Fix:** Explicitly check `service.providerName === 'digitalocean'` vs `'proxmox'`
**Bug Fixed:** 2026-03-21
**Test Needed:**
```typescript
describe('resolveInfrastructureVariables', () => {
  test('should use Proxmox path for Proxmox services', async () => {
    // Setup: Container service with providerName='proxmox', plugin with vmid/container_ip
    // Expected: Uses extractProxmoxProperties, not extractTerraformProperties
  });

  test('should use Digital Ocean path for Digital Ocean services', async () => {
    // Setup: Container service with providerName='digitalocean', Terraform outputs exist
    // Expected: Uses extractTerraformProperties
  });

  test('should throw error for unsupported providers', async () => {
    // Setup: Container service with providerName='aws'
    // Expected: Throws "Unsupported container service provider: aws"
  });

  test('should throw error if Digital Ocean missing Terraform outputs', async () => {
    // Setup: Digital Ocean service but terraformOutputs is null
    // Expected: Throws "Terraform outputs not found for Digital Ocean service"
  });
});
```

## General Testing Gaps

### Schema Migration: vm → machine
**Files:** Multiple test files
**Status:** 31 tests failing after rename
**Action Required:** Update test fixtures and assertions to use `resources.machine` instead of `resources.vm`
**Priority:** Medium (tests need fixing but functionality works)

---

## Adding Tests

When implementing tests from this list:
1. Mark the section with ✅ when complete
2. Note the test file location
3. Move to "Completed" section at bottom with completion date

## Completed

_(Tests that have been implemented)_

<!-- Template for completed entries:
### Test Name
**Completed:** YYYY-MM-DD
**File:** path/to/test.ts
**Coverage:** Brief description of what was tested
-->

### Infrastructure Selection for Ansible-Only Plugins
**File:** `src/services/infrastructure-selector.ts`
**Issue:** Selector chose container service for plugin without Terraform templates
**Root Cause:** Didn't check `resources.terraform` array before selecting container services
**Fix:** Skip container services if `resources.terraform` is empty, only consider machines
**Test Needed:**
```typescript
describe('selectInfrastructure', () => {
  test('should prefer machines over container services for Ansible-only plugins', async () => {
    // Setup: Plugin with resources.terraform: [], container service + machine available
    // Expected: Selects machine (not container service)
  });

  test('should prefer container services for plugins with Terraform', async () => {
    // Setup: Plugin with resources.terraform: ['main.tf'], both available
    // Expected: Selects container service
  });

  test('should provide helpful error for Ansible-only plugin with no machines', async () => {
    // Setup: Plugin without Terraform, only container service available
    // Expected: Error message suggests adding machine, not container service
  });
});
```

### Service Credentials for Terraform
**File:** `src/services/plugin-deploy.ts`, `src/services/deploy-terraform.ts`
**Issue:** Terraform templates tried to read service credentials from system_secrets instead of service record
**Root Cause:** No mechanism to pass service credentials to Terraform as environment variables
**Fix:** Extract credentials from selected container service and pass as TF_VAR_* environment variables
**Test Needed:**
```typescript
describe('Terraform with Service Credentials', () => {
  test('should pass service credentials as TF_VAR_* environment variables', async () => {
    // Setup: Container service with api_token, plugin requiring Terraform
    // Expected: executeTerraform called with TF_VAR_digitalocean_token set
  });

  test('should work without credentials for machine infrastructure', async () => {
    // Setup: Machine infrastructure, no service
    // Expected: executeTerraform called without service credentials
  });
});
```

### Terraform File Discovery and Copying
**File:** `src/templates/generator.ts`
**Issue:** Regular .tf files weren't being copied to generated directory (only .tpl files processed)
**Root Cause:** `isProcessableFile()` only checked for template extensions (.tpl, .j2) and Ansible (.yml, .yaml), not regular Terraform files (.tf)
**Fix:** Added .tf to COPY_AS_IS_EXTENSIONS (renamed from ANSIBLE_EXTENSIONS)
**Test Needed:**
```typescript
describe('discoverTemplateFiles', () => {
  test('should discover .tf files for copying', async () => {
    // Setup: Plugin with terraform/main.tf, terraform/variables.tf
    // Expected: Both files discovered and copied to generated/terraform/
  });

  test('should process .tpl files with variable resolution', async () => {
    // Setup: Plugin with terraform/terraform.tfvars.tpl
    // Expected: File processed, variables resolved, saved as terraform.tfvars
  });

  test('should copy .yml files as-is without resolution', async () => {
    // Setup: Plugin with ansible/playbook.yml
    // Expected: File copied without Conductor variable resolution
  });
});
```

### Terraform Safety Validation for Multiple Providers
**File:** `src/services/terraform-safety.ts`
**Issue:** Safety validator only allowed Proxmox resources, blocked Digital Ocean droplets
**Root Cause:** Hardcoded check for `proxmox_lxc` and `proxmox_vm` only
**Fix:** Added whitelist of allowed resource prefixes (proxmox_lxc, proxmox_vm, digitalocean_*)
**Test Needed:**
```typescript
describe('validateTerraformPlanSafety', () => {
  test('should allow Proxmox LXC creation', () => {
    const plan = '# proxmox_lxc.caddy will be created';
    const result = validateTerraformPlanSafety(plan);
    expect(result.safe).toBe(true);
  });

  test('should allow Digital Ocean droplet creation', () => {
    const plan = '# digitalocean_droplet.dns_external will be created';
    const result = validateTerraformPlanSafety(plan);
    expect(result.safe).toBe(true);
  });

  test('should block unapproved provider resources', () => {
    const plan = '# aws_instance.web will be created';
    const result = validateTerraformPlanSafety(plan);
    expect(result.safe).toBe(false);
    expect(result.error).toContain('Unexpected resource type');
  });

  test('should block UPDATE operations', () => {
    const plan = '# proxmox_lxc.caddy will be updated in-place';
    const result = validateTerraformPlanSafety(plan);
    expect(result.safe).toBe(false);
    expect(result.error).toContain('UPDATE operations');
  });

  test('should block DELETE operations', () => {
    const plan = '# proxmox_lxc.caddy will be destroyed';
    const result = validateTerraformPlanSafety(plan);
    expect(result.safe).toBe(false);
    expect(result.error).toContain('DELETE operations');
  });
});
```
