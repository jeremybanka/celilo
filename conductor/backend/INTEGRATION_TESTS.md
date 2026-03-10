# Conductor Integration Tests

This document describes the integration tests that verify end-to-end functionality.

## Test Suites

Conductor has two integration test suites:

### 1. Vitest-Based Tests (Recommended for Development)

**Location:** `test-integration/**/*.test.ts`

**Run with:**
```bash
cd conductor/backend
bun run test:integration
```

**Characteristics:**
- ✅ **Proper isolation** - Each test gets fresh database and data directory
- ✅ **Parallel execution** - 4 tests run concurrently
- ✅ **Modern tooling** - Vitest with watch mode, filtering, debugging
- ✅ **Reliable** - No test cross-contamination
- ⏱️ **Duration:** ~75 seconds (47 tests)

**Coverage:**
- System configuration (13 tests)
- Plugin lifecycle (8 tests)
- Plugin packaging and integrity (15 tests)
- Path handling with spaces (8 tests)
- Plugin generation errors (3 tests)

**Use for:**
- Day-to-day development
- Testing new features
- Debugging specific functionality
- CI/CD (recommended)

See `test-integration/README.md` for detailed documentation.

### 2. Legacy Test Suite (Comprehensive Coverage)

**Location:** `test-integration.ts` and `test-integration-slow.ts`

**Run with:**
```bash
cd conductor/backend
bun run test:integration        # Fast tests (skip Caddy build)
bun run test:integration-slow   # Full tests (include Caddy build)
```

**Characteristics:**
- ✅ **Comprehensive** - 250 tests covering all functionality
- ✅ **Fast** - 10-15 seconds (shared database, no isolation)
- ✅ **Golden files** - Byte-for-byte comparison with reference output
- ⚠️ **Shared state** - Tests run sequentially, share database
- ⏱️ **Duration:** 10-15 seconds (fast), 3-5 minutes (slow)

**Use for:**
- Pre-commit verification (fast suite)
- Pre-release validation (slow suite)
- Golden file comparison
- Full coverage verification

**Migration status:**
- New Vitest suite covers ~28% of test cases
- Remaining tests deferred until plugin fixtures available
- Both suites will coexist until full migration complete

## Automated Integration Tests

### Fast Integration Tests (Regular Development)

**Quick run:**
```bash
cd conductor/backend
bun run test:integration
```

This runs the full automated test suite defined in `test-integration.ts`. The automated tests cover:
- **Plugin Lifecycle** - Import, configure, generate workflow for homebridge and dns-external
- **Plugin Packaging** - Build, import, and audit .netapp packages
- **Golden File Testing** - Compares generated output against reference files
- **Value Extraction Testing** - Validates that correct values are substituted
- **Ansible Validation** - Lint, syntax check, and inventory parsing

**Duration**: ~10-15 seconds
**Tests**: 250 tests

**What gets skipped**:
- Caddy plugin build (too slow - takes 2-3 minutes)
- Tests dependent on Caddy build (IPAM, inventory, capability resolution)

### Slow Integration Tests (Pre-Release)

**For comprehensive testing before releases:**
```bash
cd conductor/backend
bun run test:integration-slow
```

This runs the slow test suite defined in `test-integration-slow.ts`, which includes:
- **All fast integration tests** (250 tests)
- **Caddy plugin build** - Full build with Nix + Go + xcaddy (2-3 minutes)
- **Build artifact verification** - Ensures artifact exists and is valid
- **Complete test coverage** - Re-runs all tests with build complete (no skips)
  - IPAM allocation verification
  - Auto-derived inventory
  - Capability data resolution

**Duration**: 3-5 minutes
**Tests**: 250 tests (same tests, but now all pass without skips)

**Requirements**:
- Nix package manager
- Go toolchain (installed via Nix)
- xcaddy (installed via Nix)

**When to run**:
- Before major releases
- When testing build system changes
- When testing capability system changes
- In CI/CD (nightly or pre-release)

### Timeout Protection

Each test command has a **60-second timeout** to prevent hanging tests from blocking the entire suite:

- Hanging commands are automatically killed after 60s
- Test is marked as FAILED with "TIMEOUT" indicator
- **Tests continue running** - one hang doesn't block 247 other tests
- See `INTEGRATION_TEST_TIMEOUTS.md` for details on configuration and debugging

**Example timeout error:**
```
✗ FAIL (TIMEOUT): bun run src/cli/index.ts plugin generate caddy
  Command exceeded timeout of 60000ms
  This test was killed to prevent hanging the entire suite
```

### Test Layers

The automated tests validate three layers:

1. **Functional Testing** (54 tests)
   - CLI commands work correctly
   - Plugin workflow (import → configure → generate)
   - System config management
   - Terraform/Ansible syntax validation

2. **Golden File Testing** (1 test)
   - Byte-for-byte comparison against reference output
   - Catches any unintended changes to generated files
   - Compares 6 files (skips 1 with encrypted secrets)

3. **Value Extraction Testing** (1 test)
   - Validates 12 specific values (9 terraform + 3 ansible)
   - Ensures correct variable substitution
   - Detects wrong values even if structure matches

### Golden File Management

```bash
# Update golden reference files (when intentionally changing output)
bun run test:golden

# This regenerates the reference files in test-fixtures/golden/
# Only run this when you've verified the new output is correct
```

See `test-fixtures/README.md` for detailed documentation on golden file testing.

---

## Manual Integration Tests

For debugging or when you need to run tests step-by-step, follow the manual tests below.

### Prerequisites

- Working directory: `conductor` (the root conductor directory)
- Database: `backend/data/conductor.db` (will be created if not exists)
- Master key: `backend/data/master.key` (will be created if not exists)

## Running Commands

You can run commands in three ways:

1. **Using the wrapper script** (recommended, works from anywhere):
   ```bash
   /path/to/conductor/conductor <command>
   # Or from conductor directory:
   ./conductor <command>
   ```

2. **Using bun directly** (from backend directory):
   ```bash
   ./conductor <command>
   ```

3. **Using npm script** (from backend directory):
   ```bash
   bun run dev -- <command>
   ```

The examples below use method #1 (wrapper script) from the conductor directory, but you can substitute any method.

## Phase 0 Integration Test Suite

### Test 0: Basic CLI Features

Verify help system and command-line interface basics.

```bash
# Help command variants
./conductor help
./conductor --help
./conductor -h
./conductor plugin --help

# All should display the same help text
```

**Success criteria:**
- All help variants display usage information
- Help includes all commands: plugin, secret, system
- Examples section is present

---

### Test 1: System Configuration

Verify system-wide configuration can be set and retrieved from database.

```bash
# Set system config values
./conductor system config set dns.primary 192.168.0.1
./conductor system config set dns.fallback "8.8.8.8 1.1.1.1"
./conductor system config set routing.internal_gateway 192.168.0.254

# Verify retrieval
./conductor system config get dns.primary
# Expected: dns.primary = 192.168.0.1

./conductor system config get
# Expected: All three key-value pairs displayed
```

**Success criteria:**
- All three values set without errors
- Individual get returns correct value
- Bulk get returns all three values

---

### Test 2: Homebridge Plugin - Full Workflow

Verify the complete plugin workflow: remove → import → configure → generate.

#### 2a. Remove Existing Plugin (if present)

```bash
# Remove any existing homebridge plugin
./conductor plugin remove homebridge
# Expected: "Successfully removed plugin: homebridge" (or error if not present)
```

**Success criteria:**
- Command succeeds or reports plugin not found
- `./conductor plugin list` no longer shows homebridge

#### 2b. Import Plugin

```bash
# Using relative path (wrapper handles path resolution)
./conductor plugin import plugins/homebridge
```

**Success criteria:**
- Exit code 0
- Output: "Successfully imported plugin: homebridge"
- Plugin appears in `./conductor plugin list`

#### 2c. Configure Plugin

```bash
# Container infrastructure
./conductor plugin config set homebridge vmid 2110
./conductor plugin config set homebridge hostname iot
./conductor plugin config set homebridge container_ip "192.168.0.110/24"
./conductor plugin config set homebridge gateway 192.168.0.254
./conductor plugin config set homebridge vlan 192

# Homebridge settings
./conductor plugin config set homebridge bridge_name "Home Bridge"
./conductor plugin config set homebridge bridge_username "0E:21:4A:BC:DE:F0"
./conductor plugin config set homebridge bridge_pin "031-45-154"

# Optional with defaults
./conductor plugin config set homebridge cores 1
./conductor plugin config set homebridge memory 1024
./conductor plugin config set homebridge storage datacenter
./conductor plugin config set homebridge rootfs_size 20G
./conductor plugin config set homebridge bridge_port 51826

# Ansible inventory configuration
./conductor plugin config set homebridge inventory.hostname iot
./conductor plugin config set homebridge inventory.ansible_host 192.168.0.110
./conductor plugin config set homebridge inventory.ansible_user root
./conductor plugin config set homebridge inventory.groups '["homebridge"]'
```

**Success criteria:**
- All config set commands succeed
- `./conductor plugin config get homebridge` shows all values including inventory settings

#### 2d. Set Secrets

```bash
# Placeholder values for optional device platforms (VeSync, Leviton, Lutron, TP-Link, Tuya)
./conductor secret set homebridge vesync_username "CONFIGURE_IN_UI"
./conductor secret set homebridge vesync_password "CONFIGURE_IN_UI"
./conductor secret set homebridge leviton_email "CONFIGURE_IN_UI"
./conductor secret set homebridge leviton_password "CONFIGURE_IN_UI"
./conductor secret set homebridge lutron_bridge_id "CONFIGURE_IN_UI"
./conductor secret set homebridge lutron_ca_cert "CONFIGURE_IN_UI"
./conductor secret set homebridge lutron_client_cert "CONFIGURE_IN_UI"
./conductor secret set homebridge lutron_client_key "CONFIGURE_IN_UI"
./conductor secret set homebridge lutron_bridge_username "CONFIGURE_IN_UI"
./conductor secret set homebridge lutron_bridge_port "443"
./conductor secret set homebridge tplink_username "CONFIGURE_IN_UI"
./conductor secret set homebridge tplink_password "CONFIGURE_IN_UI"
./conductor secret set homebridge tuya_access_id "CONFIGURE_IN_UI"
./conductor secret set homebridge tuya_access_key "CONFIGURE_IN_UI"
```

**Success criteria:**
- All secret set commands succeed
- No plaintext secrets visible in database file

#### 2e. Generate Templates

```bash
./conductor plugin generate homebridge
```

**Success criteria:**
- Exit code 0
- Output shows 11 files generated:
  - `terraform/main.tf`
  - `terraform/variables.tf`
  - `terraform/outputs.tf`
  - `ansible/roles/homebridge/tasks/main.yml`
  - `ansible/roles/homebridge/templates/config.json`
  - `ansible/roles/homebridge/handlers/main.yml`
  - `ansible/playbook.yml`
  - `ansible/inventory/hosts.ini`
  - `ansible/inventory/host_vars/iot.yml`
  - `ansible/inventory/group_vars/all.yml`
  - `ansible/secrets.yml` (encrypted with ansible-vault)
- Output directory: `/tmp/conductor/plugins/homebridge/generated`

#### 2f. Verify Generated Output

Compare generated files with reference implementation to ensure semantic equivalence.

**Terraform validation:**
```bash
cd /tmp/conductor/plugins/homebridge/generated/terraform
terraform fmt -check
# Expected: No output (files are valid HCL)
```

**Ansible inventory structure check:**
```bash
ls -la /tmp/conductor/plugins/homebridge/generated/ansible/inventory/
# Expected: hosts.ini, host_vars/, group_vars/

cat /tmp/conductor/plugins/homebridge/generated/ansible/inventory/hosts.ini
# Expected: [homebridge] group with iot host

cat /tmp/conductor/plugins/homebridge/generated/ansible/inventory/host_vars/iot.yml
# Expected: YAML with vmid, container_ip, bridge settings, etc.

cat /tmp/conductor/plugins/homebridge/generated/ansible/inventory/group_vars/all.yml
# Expected: YAML with system-wide variables (dns_primary, dns_fallback, routing_internal_gateway)
```

**Ansible variable usage check:**
```bash
grep "DNS={{ dns_primary }}" /tmp/conductor/plugins/homebridge/generated/ansible/roles/homebridge/tasks/main.yml
grep "Gateway={{ routing_internal_gateway }}" /tmp/conductor/plugins/homebridge/generated/ansible/roles/homebridge/tasks/main.yml
# Expected: Templates use Ansible Jinja2 syntax for system variables
```

**Success criteria:**
- Terraform files are valid HCL (terraform fmt passes)
- Inventory files exist: `hosts.ini`, `host_vars/iot.yml`, `group_vars/all.yml`
- host_vars contains actual values (not templates): `vmid: 2110`
- Templates use Ansible Jinja2 syntax: `{{ dns_primary }}` not `$system:dns.primary`
- System config variables resolved correctly in group_vars
- Plugin config variables resolved correctly in host_vars
- Secret variables encrypted in secrets.yml
- Generated structure matches reference implementation in `reference_implementation/`

---

## Running All Tests (Automated + Manual)

### Quick Test Run (Recommended)

```bash
# From conductor/backend directory
cd conductor/backend

# 1. Run unit tests
bun test
# Expected: All 203 tests pass

# 2. Run automated integration tests
bun run test:integration
# Expected: All 56 integration tests pass

# 3. Update golden files if output intentionally changed
# (Only run if you verified the new output is correct)
bun run test:golden
```

### Manual Step-by-Step Test Run

```bash
# From conductor root directory
cd conductor

# 1. Clean state (optional)
rm -rf backend/data/conductor.db backend/data/conductor.db-wal backend/data/conductor.db-shm
rm -rf /tmp/conductor

# 2. Run manual tests (Test 0, Test 1, Test 2 above)
./conductor help
./conductor system config set dns.primary 192.168.0.1
# ... (execute all commands from manual tests above)

# 3. Verify output
ls -la /tmp/conductor/plugins/homebridge/generated
```

---

## Regression Test Checklist

Before committing any changes:

- [ ] Unit tests pass: `bun test`
- [ ] Integration tests pass: `bun run test:integration`
  - [ ] Golden file comparison passes (homebridge and dns-external)
  - [ ] Value extraction testing passes
  - [ ] Ansible validation passes (lint, syntax, inventory)
- [ ] Help flags work: `--help`, `-h`, `help` command
- [ ] Plugin remove command works
- [ ] Relative paths work for plugin import
- [ ] System config can be set and retrieved
- [ ] Homebridge plugin workflow succeeds (remove → import → configure → generate)
  - [ ] Generated Terraform is valid HCL
  - [ ] Generated Ansible contains correct system config values
  - [ ] Inventory files generated (hosts.ini, host_vars, group_vars)
- [ ] DNS External plugin workflow succeeds (import → configure → generate)
  - [ ] Generated Ansible uses Jinja2 syntax ({{ var }}, not $self:var)
  - [ ] Inventory files generated correctly
  - [ ] host_vars contains actual values
  - [ ] Templates remain as templates ({{ var }})
- [ ] Generated Ansible passes ansible-lint (strict mode)
- [ ] Generated Ansible has valid syntax (ansible-playbook --syntax-check)
- [ ] Generated inventory is parseable (ansible-inventory --list)
- [ ] No regressions in generated output (caught by golden files)
- [ ] Multi-plugin configs don't interfere with each other

### If Integration Tests Fail

**Golden file mismatch:**
1. Review the diff - test output shows differences
2. Determine if changes are intentional
3. If correct: Update golden files with `bun run test:golden`
4. If incorrect: Fix the code causing the regression

**Value extraction mismatch:**
1. Check which values don't match (test shows expected vs actual)
2. Trace back to variable resolution or template code
3. Fix the substitution logic
4. Verify with `bun run test:integration`

---

## Testing Architecture

### What Each Layer Catches

**Layer 1: Functional Tests**
- ✓ CLI commands execute without errors
- ✓ Database operations succeed
- ✓ File generation completes
- ✓ Syntax is valid (terraform fmt, yaml parse)
- ✗ Does NOT catch: wrong values, regressions

**Layer 2: Golden File Tests**
- ✓ Generated output matches reference files byte-for-byte
- ✓ Detects any unintended changes
- ✓ Catches: formatting changes, missing/extra files, content drift
- ✗ Does NOT catch: semantic errors if reference is also wrong

**Layer 3: Value Extraction Tests**
- ✓ Specific values are correct (vmid=2110, not 9999)
- ✓ Variable substitution works correctly
- ✓ Catches: wrong values even if structure matches
- ✗ Does NOT catch: structural issues if values are right

**Layer 4: Ansible Validation Tests**
- ✓ Generated Ansible is actually runnable
- ✓ Passes ansible-lint (warnings AND errors - strict mode)
- ✓ Valid YAML and Jinja2 syntax
- ✓ Inventory structure is parseable
- ✓ Catches: missing inventory files, invalid Ansible syntax, lint issues
- ✗ Does NOT catch: logical errors in playbooks (requires actual execution)

### Why All Four Layers?

Each layer catches different types of bugs:

- **Functional tests** catch crashes and syntax errors
- **Golden file tests** catch regressions and unintended changes
- **Value extraction tests** verify semantic correctness
- **Ansible validation tests** verify generated code is actually runnable

Example: A bug that substitutes the wrong IP address would:
- ✓ Pass functional tests (syntax is valid)
- ✓ Pass golden file tests (if you updated golden with the bug)
- ✗ **Fail value extraction tests** (catches the wrong IP)

Example: Missing inventory structure would:
- ✓ Pass functional tests (files were generated)
- ✓ Pass golden file tests (if golden files also missing inventory)
- ✓ Pass value extraction tests (if they don't check inventory)
- ✗ **Fail Ansible validation tests** (ansible-inventory parsing fails)

Example: Plugin config query bug (fixed 2026-03-07) where chained .where() clauses didn't AND properly:
- ✓ Pass functional tests for single plugin (works with one plugin)
- ✗ **Fail functional tests for multiple plugins** (configs get mixed up)
- ✗ **Fail inventory validation** (wrong hostname/host in inventory files)
- ✗ **Fail golden file tests** (if golden files have correct config)

All four layers together provide comprehensive validation.

### Critical Bug Fixes

#### Plugin Config Query Bug (Fixed 2026-03-07)

**Issue:** Plugin configuration queries were not properly filtering by both `pluginId` AND `key`, causing cross-plugin config contamination.

**Root cause:** In `src/cli/commands/plugin-config.ts`, chained `.where()` calls don't AND conditions together in Drizzle ORM:

```typescript
// BROKEN - only applies the last where() clause
.where(eq(pluginConfigs.pluginId, pluginId))
.where(eq(pluginConfigs.key, key))
```

This caused setting `dns-external` inventory configs to update `homebridge` inventory configs instead, because it only matched on key name.

**Fix:** Use Drizzle's `and()` operator to properly combine conditions:

```typescript
// FIXED - properly ANDs both conditions
import { and, eq } from 'drizzle-orm';

.where(and(eq(pluginConfigs.pluginId, pluginId), eq(pluginConfigs.key, key)))
```

**Impact:** Without this fix, multi-plugin configurations would corrupt each other's settings. Particularly critical for inventory configuration (inventory.hostname, inventory.ansible_host, etc.) where multiple plugins use the same key names.

**Verification:** Run `bun run test:integration` - dns-external inventory tests should now pass.

---

### Test Configuration

All tests use canonical configuration from `test-fixtures/test-values.yml`:

```yaml
system:
  dns:
    primary: "192.168.0.1"
  routing:
    internal_gateway: "192.168.0.254"

plugins:
  homebridge:
    vmid: 2110
    hostname: "iot"
    container_ip: "192.168.0.110/24"
    # ... etc
```

This ensures:
- Consistent test values across all test runs
- Reproducible golden files
- Clear expected values for validation

---

## Ansible Validation Tests

Generated Ansible configurations must be validated to ensure they are actually runnable. These tests verify that Ansible can parse and execute the generated files.

### Prerequisites

To run Ansible validation tests, you need:

```bash
# Install Ansible
pip install ansible

# Install ansible-lint (strict mode validation)
# Recommended: Use pipx for isolated installation
pipx install ansible-lint

# Or use pip
pip install ansible-lint
```

**Ansible Collections:**

Conductor **automatically installs** required Ansible collections to `~/.ansible/collections` during plugin import. This location is the standard user directory and works with:
- ✅ Homebrew ansible
- ✅ Pipx ansible-lint
- ✅ System ansible (pip/apt/yum)
- ✅ Any other installation method

Collections are installed with:
```bash
conductor plugin import plugins/<plugin-id>
# → Auto-installs collections defined in manifest.yml
```

**Manual Installation (if needed):**

If you're running ansible-lint outside of the Conductor workflow, install collections manually:

```bash
ansible-galaxy collection install community.general -p ~/.ansible/collections
ansible-galaxy collection install ansible.posix -p ~/.ansible/collections
```

Or use the generated `requirements.yml`:

```bash
cd generated/ansible
ansible-galaxy collection install -r requirements.yml
```

**Troubleshooting:** If ansible-lint can't find collections, verify they're installed in the correct location:

```bash
# Check installation location
ansible-galaxy collection list

# Should show collections in ~/.ansible/collections
# If collections are only in system locations (e.g., /opt/homebrew/...),
# reinstall to user directory:
ansible-galaxy collection install <name> -p ~/.ansible/collections --force
```

If these tools are not installed, the tests will be skipped with warnings.

**Note:** For quick structural checks without collection validation, you can use `ANSIBLE_LINT_NODEPS=1` to skip module resolution.

### Validation Layers

#### 1. ansible-lint (Strict Mode)

Validates generated playbooks against Ansible best practices and style guidelines.

**Runs:** `ansible-lint playbook.yml`

**Validates:**
- YAML syntax and formatting
- Ansible best practices
- Common anti-patterns
- Task naming conventions
- Module usage

**Strictness:** Fails on BOTH warnings AND errors. We can discuss specific warnings case-by-case and add ignore rules where justified, but default to strict validation.

**What it catches:**
- Syntax errors in playbooks
- Missing required fields
- Deprecated module usage
- Style violations

#### 2. Playbook Syntax Check

Validates that Ansible can parse the playbook and inventory.

**Runs:** `ansible-playbook --syntax-check -i inventory playbook.yml`

**Validates:**
- Valid YAML structure
- Valid Jinja2 template syntax
- Playbook structure correctness
- Variable references are syntactically valid

**What it catches:**
- YAML parsing errors
- Jinja2 template errors
- Invalid task structures
- Missing required playbook fields

#### 3. Inventory Parsing

Validates that the inventory structure is parseable and well-formed.

**Runs:** `ansible-inventory -i inventory --list`

**Validates:**
- Inventory structure is valid
- host_vars are loadable
- group_vars are loadable
- JSON output is parseable

**What it catches:**
- Missing inventory files (hosts.ini, host_vars/, group_vars/)
- Invalid INI syntax in hosts.ini
- Invalid YAML in host_vars/group_vars
- Circular group dependencies

### Expected Behavior

Both homebridge and dns-external plugins should:
- ✅ PASS all three validation tests
- Generate complete inventory structure (hosts.ini, host_vars/, group_vars/)
- Use Ansible Jinja2 syntax in templates ({{ var }})
- Provide actual values in host_vars and group_vars
- Ansible can parse and execute the generated playbooks

### Manual Ansible Validation

To manually run Ansible validation tools on generated output:

#### Option 1: Test Environment (Easiest)

```bash
cd conductor/backend

# Run integration tests (generates output and vault password file)
bun run test:integration

# Manually validate test output
cd data/conductor-test-data/plugins/dns-external/generated/ansible

# Run ansible-lint (uses ANSIBLE_VAULT_PASSWORD_FILE env var)
ANSIBLE_VAULT_PASSWORD_FILE=../../../../vault-password.txt ansible-lint playbook.yml

# Run syntax check
ansible-playbook --syntax-check -i inventory --vault-password-file ../../../../vault-password.txt playbook.yml

# Parse inventory (no vault password needed)
ansible-inventory -i inventory --list
```

#### Option 2: Production Output

For validating production-generated files in `~/Library/Application Support/conductor/`:

```bash
# Navigate to the generated ansible directory
cd ~/Library/Application\ Support/conductor/plugins/dns-external/generated/ansible

# Extract vault password to temp file
conductor system vault-password > /tmp/vault-password.txt

# Run all validations
ANSIBLE_VAULT_PASSWORD_FILE=/tmp/vault-password.txt ansible-lint playbook.yml
ansible-playbook --syntax-check -i inventory --vault-password-file /tmp/vault-password.txt playbook.yml
ansible-inventory -i inventory --list

# Clean up
rm /tmp/vault-password.txt
```

**One-liner for quick checks:**

```bash
conductor system vault-password > /tmp/vault-password.txt && \
  ANSIBLE_VAULT_PASSWORD_FILE=/tmp/vault-password.txt ansible-lint playbook.yml && \
  rm /tmp/vault-password.txt
```

**Quick check without installing Ansible collections:**

If you get "couldn't resolve module/action" errors and don't want to install collections:

```bash
conductor system vault-password > /tmp/vault-password.txt && \
  ANSIBLE_VAULT_PASSWORD_FILE=/tmp/vault-password.txt \
  ANSIBLE_LINT_NODEPS=1 \
  ansible-lint playbook.yml && \
  rm /tmp/vault-password.txt
```

This skips module resolution checks but still validates YAML syntax, Jinja2 templates, and Ansible best practices.

**Note:** Process substitution (`<(command)`) does NOT work with `ansible-lint` because it spawns `ansible-playbook` as a subprocess which cannot access the file descriptor. You must use a temp file for `ansible-lint`. However, process substitution does work when calling `ansible-playbook` directly:

```bash
# This works (direct call to ansible-playbook)
ansible-playbook --syntax-check -i inventory --vault-password-file <(conductor system vault-password) playbook.yml

# This does NOT work (ansible-lint spawns subprocess)
ANSIBLE_VAULT_PASSWORD_FILE=<(conductor system vault-password) ansible-lint playbook.yml
```

#### Option 3: Skip Secrets Validation

For quick checks without decrypting secrets.yml:

```bash
cd ~/Library/Application\ Support/conductor/plugins/dns-external/generated/ansible

# Temporarily rename secrets.yml
mv secrets.yml secrets.yml.bak

# Run validation (will skip secrets)
ansible-lint playbook.yml
ansible-playbook --syntax-check -i inventory playbook.yml
ansible-inventory -i inventory --list

# Restore secrets.yml
mv secrets.yml.bak secrets.yml
```

### Debugging Failed Validation

**Common Issues:**

1. **"Attempting to decrypt but no vault secrets found"**
   - Cause: Playbook references `secrets.yml` (vault-encrypted file) but no password provided
   - Solution for `ansible-lint`: Set `ANSIBLE_VAULT_PASSWORD_FILE` environment variable
   - Solution for `ansible-playbook`: Add `--vault-password-file` flag
   - Get vault password: `conductor system vault-password`

2. **"No inventory was parsed"**
   - Solution: Add `-i inventory` flag to specify inventory directory

3. **"ansible-lint: internal-error"**
   - Check the detailed error output - often caused by missing vault password or invalid YAML

4. **"ansible-lint: error: unrecognized arguments: --vault-password-file"**
   - `ansible-lint` doesn't support `--vault-password-file` flag
   - Use environment variable instead: `ANSIBLE_VAULT_PASSWORD_FILE=/path/to/password.txt ansible-lint playbook.yml`

5. **"couldn't resolve module/action 'community.general.timezone'" (or similar collection errors)**
   - Cause: Collections installed in location not searched by ansible-lint
   - Common with pipx-installed ansible-lint (uses isolated environment)
   - Solution 1: Install to user directory: `ansible-galaxy collection install community.general -p ~/.ansible/collections --force`
   - Solution 2: Skip module checks: `ANSIBLE_LINT_NODEPS=1 ansible-lint playbook.yml`
   - Solution 3: Reimport plugin to auto-install collections: `conductor plugin remove <id> && conductor plugin import plugins/<id>`
   - **Note:** Conductor auto-installs collections to `~/.ansible/collections` which works with all Ansible installations. If you manually installed collections elsewhere, ansible-lint may not find them.

**Detailed debugging:**

```bash
# ansible-lint with verbose output
ansible-lint -v playbook.yml

# Syntax check with verbose output
ansible-playbook --syntax-check -vv -i inventory playbook.yml

# Inventory parsing with graph view
ansible-inventory -i inventory --graph
```

---

---

### Test 3: DNS External Plugin - Full Workflow

Verify the dns-external plugin workflow with Ansible inventory generation.

#### 3a. Import Plugin

```bash
./conductor plugin import plugins/dns-external
```

**Success criteria:**
- Exit code 0
- Output: "Successfully imported plugin: dns-external"
- Plugin appears in `./conductor plugin list`

#### 3b. Configure Plugin

```bash
# Ansible inventory configuration
./conductor plugin config set dns-external inventory.hostname dns-ext
./conductor plugin config set dns-external inventory.ansible_host 192.0.2.20
./conductor plugin config set dns-external inventory.ansible_user root
./conductor plugin config set dns-external inventory.groups '["dns_external"]'

# VPS configuration
./conductor plugin config set dns-external vps_ip 192.0.2.20
./conductor plugin config set dns-external vps_hostname dns-ext.example.net
./conductor plugin config set dns-external primary_domain example.net

# Tunnel configuration
./conductor plugin config set dns-external tunnel_type wireguard
./conductor plugin config set dns-external home_gateway_ip 203.0.113.10
./conductor plugin config set dns-external home_tunnel_ip 10.255.254.1/30
./conductor plugin config set dns-external vps_tunnel_ip 10.255.254.2/30
./conductor plugin config set dns-external tunnel_listen_port 51821
./conductor plugin config set dns-external home_networks "10.0.10.0/24,10.0.20.0/24,10.0.30.0/24"
```

**Success criteria:**
- All config set commands succeed
- `./conductor plugin config get dns-external` shows all values including inventory settings

#### 3c. Set Secrets

```bash
./conductor secret set dns-external knot_ddns_tsig_secret "dGVzdC1rbm90LWRkbnMtdHNpZy1zZWNyZXQtYmFzZTY0LWVuY29kZWQ="
./conductor secret set dns-external wireguard_vps_private_key "YBoqvRF1v8nHKUqg4H5L2BO3WMlE5p7C5L2jYvEOzWE="
./conductor secret set dns-external wireguard_home_public_key "jF9xE8HqKSfF5dqR6S9L6L5V7R8S9L0K1M2N3O4P5Q6="
```

**Success criteria:**
- All secret set commands succeed
- No plaintext secrets visible in database file

#### 3d. Generate Templates

```bash
./conductor plugin generate dns-external
```

**Success criteria:**
- Exit code 0
- Output shows 11 files generated:
  - `ansible/playbook.yml`
  - `ansible/roles/dns_authoritative/tasks/main.yml`
  - `ansible/roles/dns_authoritative/tasks/wireguard_tunnel.yml`
  - `ansible/roles/dns_authoritative/templates/knot.conf`
  - `ansible/roles/dns_authoritative/templates/wg1.conf`
  - `ansible/roles/dns_authoritative/templates/zonefile`
  - `ansible/roles/dns_authoritative/handlers/main.yml`
  - `ansible/inventory/hosts.ini`
  - `ansible/inventory/host_vars/dns-ext.yml`
  - `ansible/inventory/group_vars/all.yml`
  - `ansible/secrets.yml` (encrypted with ansible-vault)

#### 3e. Verify Generated Output

**Ansible inventory structure check:**
```bash
ls -la /tmp/conductor/plugins/dns-external/generated/ansible/inventory/
# Expected: hosts.ini, host_vars/, group_vars/

cat /tmp/conductor/plugins/dns-external/generated/ansible/inventory/hosts.ini
# Expected: [dns_external] group with dns-ext host

cat /tmp/conductor/plugins/dns-external/generated/ansible/inventory/host_vars/dns-ext.yml
# Expected: YAML with vps_ip, primary_domain, tunnel config, etc.

cat /tmp/conductor/plugins/dns-external/generated/ansible/inventory/group_vars/all.yml
# Expected: YAML with system-wide variables (dns_primary, dns_fallback, routing_internal_gateway)
```

**Ansible variable usage check:**
```bash
grep "{{ vps_ip }}" /tmp/conductor/plugins/dns-external/generated/ansible/roles/dns_authoritative/templates/knot.conf
grep "{{ primary_domain }}" /tmp/conductor/plugins/dns-external/generated/ansible/roles/dns_authoritative/templates/knot.conf
# Expected: Templates use Ansible Jinja2 syntax, not Conductor $self: syntax
```

**Success criteria:**
- Inventory files exist: `hosts.ini`, `host_vars/dns-ext.yml`, `group_vars/all.yml`
- host_vars contains actual values (not templates): `vps_ip: 192.0.2.20`
- Templates use Ansible Jinja2 syntax: `{{ vps_ip }}` not `$self:vps_ip`
- System config values appear in group_vars/all.yml
- Generated structure matches Ansible inventory pattern

---

## Future Integration Tests

As new plugins are added, document their integration test procedures here:

### Test 4: Capability Provider/Consumer Pattern
*To be documented when implemented*
