# Conductor Integration Tests

This document describes the integration tests that verify end-to-end functionality.

## Automated Integration Tests

**Quick run:**
```bash
cd conductor/backend
bun run test:integration
```

This runs the full automated test suite (56 tests) defined in `test-integration.ts`. The automated tests cover all the manual tests described below, plus:
- **Golden File Testing** - Compares generated output against reference files
- **Value Extraction Testing** - Validates that correct values are substituted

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

# Or using absolute path
# ./conductor plugin import /Users/operator/hobby/infra/conductor/plugins/homebridge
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
```

**Success criteria:**
- All config set commands succeed
- `./conductor plugin config get homebridge` shows all values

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
- Output shows 7 files generated:
  - `terraform/main.tf`
  - `terraform/variables.tf`
  - `terraform/outputs.tf`
  - `ansible/roles/homebridge/tasks/main.yml`
  - `ansible/roles/homebridge/templates/config.json`
  - `ansible/roles/homebridge/handlers/main.yml`
  - `ansible/playbook.yml`
- Output directory: `/tmp/conductor/plugins/homebridge/generated`

#### 2f. Verify Generated Output

Compare generated files with reference implementation to ensure semantic equivalence.

**Terraform validation:**
```bash
cd /tmp/conductor/plugins/homebridge/generated/terraform
terraform fmt -check
# Expected: No output (files are valid HCL)
```

**Ansible DNS config check:**
```bash
grep -A5 "DNS=" /tmp/conductor/plugins/homebridge/generated/ansible/roles/homebridge/tasks/main.yml
```

**Expected output:**
```yaml
DNS=192.168.0.1
FallbackDNS=8.8.8.8 1.1.1.1
```

**Ansible routing config check:**
```bash
grep -A3 "Gateway=" /tmp/conductor/plugins/homebridge/generated/ansible/roles/homebridge/tasks/main.yml
```

**Expected output:**
```yaml
Gateway=192.168.0.254
```

**Success criteria:**
- Terraform files are valid HCL (terraform fmt passes)
- System config variables (`$system:dns.primary`, etc.) resolved correctly
- Plugin config variables (`$self:hostname`, etc.) resolved correctly
- Secret variables (`$secret:vesync_username`, etc.) resolved correctly
- Generated structure matches reference implementation in `reference_implementation/`

---

## Running All Tests (Automated + Manual)

### Quick Test Run (Recommended)

```bash
# From conductor/backend directory
cd /Users/operator/hobby/infra/conductor/backend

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
cd /Users/operator/hobby/infra/conductor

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
  - [ ] Golden file comparison passes
  - [ ] Value extraction testing passes
  - [ ] Ansible validation passes (lint, syntax, inventory)
- [ ] Help flags work: `--help`, `-h`, `help` command
- [ ] Plugin remove command works
- [ ] Relative paths work for plugin import
- [ ] System config can be set and retrieved
- [ ] Homebridge plugin workflow succeeds (remove → import → configure → generate)
- [ ] Generated Terraform is valid HCL
- [ ] Generated Ansible contains correct system config values
- [ ] Generated Ansible passes ansible-lint (strict mode)
- [ ] Generated Ansible has valid syntax (ansible-playbook --syntax-check)
- [ ] Generated inventory is parseable (ansible-inventory --list)
- [ ] No regressions in generated output (caught by golden files)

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

All four layers together provide comprehensive validation.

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
pip install ansible-lint
```

If these tools are not installed, the tests will be skipped with warnings.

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

**Current homebridge plugin (BEFORE fix):**
- ❌ Should FAIL ansible-inventory validation (missing inventory structure)
- ❌ Should FAIL ansible-playbook syntax check (no inventory to reference)
- May pass or fail ansible-lint depending on existing issues

**After implementing proper inventory generation (Phase 2-3):**
- ✅ Should PASS all three validation tests
- Generated structure matches reference implementation
- Ansible can actually execute the playbooks

### Debugging Failed Validation

**ansible-lint failures:**
```bash
cd /tmp/conductor/plugins/homebridge/generated/ansible
ansible-lint playbook.yml
# Review specific lint violations
```

**Syntax check failures:**
```bash
cd /tmp/conductor/plugins/homebridge/generated/ansible
ansible-playbook --syntax-check -i inventory playbook.yml
# Review YAML/Jinja2 errors
```

**Inventory parsing failures:**
```bash
cd /tmp/conductor/plugins/homebridge/generated/ansible
ansible-inventory -i inventory --list
# Review inventory structure
```

---

## Future Integration Tests

As new plugins are added, document their integration test procedures here:

### Test 3: DNS External Plugin (Phase 0 Part 3)
*To be documented when implemented*

### Test 4: Capability Provider/Consumer Pattern
*To be documented when implemented*
