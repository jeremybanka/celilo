# Test Fixtures

This directory contains fixtures for integration and regression testing.

## Git Tracking

**Files to COMMIT** (source of truth for tests):
- ✅ `test-values.yml` - Canonical test configuration
- ✅ `golden/**/*` - Reference output files for regression testing
- ✅ `README.md` - This documentation
- ✅ `.gitignore` - Exclusion rules

**Files to IGNORE** (ephemeral test artifacts):
- ❌ `*.db`, `*.db-shm`, `*.db-wal` - Temporary test databases
- ❌ `golden-generation.db*` - Database used during golden file generation

## Structure

```
test-fixtures/
├── test-values.yml          # Canonical test configuration values
├── golden/                  # Reference "golden" output files
│   └── homebridge/          # Golden files for homebridge module
│       ├── terraform/       # Expected Terraform output
│       └── ansible/         # Expected Ansible output
├── .gitignore              # Git exclusion rules
└── README.md               # This file
```

## Golden File Testing

Golden file testing ensures that generated output doesn't regress unexpectedly. The workflow:

1. **Generate golden files** - Run once to create reference output
2. **Run tests** - Compare new output against golden files
3. **Update on changes** - Regenerate when intentional changes are made

### Commands

```bash
# Generate/update golden reference files
bun run test:golden

# Run integration tests (includes golden file comparison)
bun run test:integration
```

### How It Works

**Golden File Generation (`generate-golden-files.ts`):**
1. Loads canonical test values from `test-values.yml`
2. Configures module with test data
3. Generates templates
4. Saves output as "golden" reference files

**Golden File Comparison (in `test-integration.ts`):**
1. Generates fresh output using same test values
2. Compares against golden files byte-for-byte
3. Reports any differences as test failures
4. Excludes files with encrypted secrets (change each run due to random salts)

### Value Extraction Testing

In addition to byte-for-byte comparison, we extract and validate specific values:

**Terraform Values Extracted:**
- `vmid`, `hostname`, `ip`, `gateway`, `vlan`
- `cores`, `memory`, `storage`, `rootfs_size`

**Ansible Values Extracted:**
- `dns_primary`, `dns_fallback`, `gateway`

This ensures correct variable substitution even if file structure changes slightly.

## test-values.yml

Defines the canonical configuration used for both:
- Generating golden files
- Running integration tests
- Value extraction validation

**Format:**
```yaml
system:
  dns:
    primary: "192.168.0.1"
    fallback: "8.8.8.8 1.1.1.1"
  routing:
    internal_gateway: "192.168.0.254"

modules:
  homebridge:
    vmid: 2110
    hostname: "iot"
    container_ip: "192.168.0.110/24"
    # ... etc
```

## When to Update Golden Files

Update golden files when:
- ✅ Intentionally changing template output
- ✅ Fixing bugs that change generated files
- ✅ Adding new features that modify output
- ✅ Updating variable resolution logic

**Do NOT update golden files to:**
- ❌ Make failing tests pass without investigation
- ❌ Hide regressions or bugs
- ❌ Bypass proper code review

## Debugging Failed Golden Tests

When golden file tests fail:

1. **Review the diff** - Test output shows first 200 chars of differences
2. **Check if intentional** - Did you mean to change the output?
3. **Investigate** - If unintentional, find and fix the root cause
4. **Update if correct** - Run `bun run test:golden` to update references

## Adding New Module Tests

To add golden file testing for a new module:

1. Add module config to `test-values.yml`
2. Update `generate-golden-files.ts` to configure the new module
3. Update `test-integration.ts` to compare golden files
4. Update value extractors if testing specific values
5. Generate golden files: `bun run test:golden`

## Why Commit Golden Files?

Golden files **must be committed** to source control because:

1. **Regression Detection** - Catches unintended changes in CI
2. **Code Review** - Reviewers can see what output changed
3. **Reproducibility** - Anyone can run tests without manual setup
4. **History** - Git tracks how output evolves over time
5. **Documentation** - Shows expected output structure

Without committed golden files, tests would always pass (nothing to compare against).

## Excluded Files

Files excluded via `.gitignore`:

- **Test databases** - Created fresh for each test run
- **Temporary output** - Generated during tests, cleaned up after

These are ephemeral and should never be committed.
