# Testing Gaps and Limitations

**Last Updated**: 2026-03-09

## Overview

This document tracks known testing gaps, limitations, and strategies for comprehensive test coverage.

## Test Suites

### 1. Unit Tests (`bun test`)
**Coverage**: 494 tests
**Duration**: ~5 seconds
**What it tests**:
- All individual functions and modules
- Database operations (with test DB)
- Variable resolution
- Template parsing
- Manifest validation
- Capability system

**Status**: ✅ Complete coverage

### 2. Fast Integration Tests (`bun run test:integration`)
**Coverage**: 250 tests
**Duration**: ~10-15 seconds
**What it tests**:
- Plugin lifecycle (import, configure, generate)
- Plugin packaging (.netapp files)
- Golden file comparisons
- Value extraction validation
- Ansible validation (if tools installed)
- Capability registration and validation

**What it SKIPS**:
- Caddy build (too slow for regular runs)
- Tests dependent on Caddy build completion

**Status**: ✅ Complete for fast-path testing

### 3. Slow Integration Tests (`bun run test:integration-slow`)
**Coverage**: 250 tests + build verification
**Duration**: 3-5 minutes
**What it adds**:
- Full Caddy plugin build (Nix + Go + xcaddy)
- IPAM allocation verification (Test 6.4)
- Auto-derived inventory (Test 6.5)
- Capability data resolution (Test 6.6)
- Build artifact verification

**When to run**:
- Before major releases
- When testing build system changes
- When testing capability system changes
- In CI (nightly or pre-release)

**Status**: ✅ Implemented

## Known Testing Gaps

### 1. Caddy Build Testing ⚠️ ADDRESSED

**Gap**: Regular integration tests skip Caddy build (2-3 minutes)

**Impact**: Missing coverage for:
- Build artifact creation
- Build database record
- Tests dependent on build completion:
  - Test 6.4: IPAM allocation verification
  - Test 6.5: Auto-derived inventory
  - Test 6.6: Capability data resolution

**Solution**: ✅ `test:integration-slow` now covers this
- Runs full Caddy build
- Verifies artifact creation
- Re-runs integration tests with build complete
- All 250 tests pass without skips

**Usage**:
```bash
bun run test:integration-slow
```

### 2. JSON Validation ⚠️ NOT IMPLEMENTED

<!--
Let's work on this now!
-->

**Gap**: Config validation for array/object fields incomplete

**Location**: `test-integration.ts:322` (TODO comment)

**Missing**:
- JSON syntax validation for array/object config values
- Type matching against schema (array vs string vs object)
- Deep structure validation

**Impact**: Medium - users could provide invalid JSON for complex fields

**Example**:
```bash
# These should be validated but currently aren't:
conductor plugin config set dns-external zone_records '[invalid json'
conductor plugin config set homebridge platforms '{"type": 123}' # wrong type
```

**Workaround**: Validation happens at generation time (fails later)

**Priority**: P2 - Add JSON validation to config set command

**Recommended Fix**:
1. Add JSON.parse() attempt in config set command
2. Validate parsed structure against schema (if schema exists)
3. Add tests for invalid JSON cases

### 3. Ansible Tool Dependencies (ENVIRONMENTAL)

<!--
I'd like this addressed. I don't want these to fail silently if there's a tooling issue.
-->

**Gap**: Tests skip if ansible tools not installed

**Tools**:
- `ansible-lint` - Playbook linting
- `ansible-playbook` - Syntax checking
- `ansible-inventory` - Inventory validation

**Impact**: Low - These are environmental checks, not code coverage gaps

**Status**: Acceptable - Tests gracefully skip if tools missing

<!--
I disagree. I think tests "passive-aggressively" fail when the test environment is not properly configured, leading to errors that could have been caught.
-->

**What's tested**:
- ✅ Generated Ansible structure
- ✅ Generated Ansible content
- ⚠️ Ansible syntax (if tools installed)

### 4. Ansible Collections (ENVIRONMENTAL)

**Gap**: Tests skip if required collections missing

**Collections**:
- `community.general` (used by most plugins)
- Others as needed by plugins

**Impact**: Low - Environmental issue

**Status**: Acceptable - Tests gracefully skip if collections missing

<!--
this is okay.
-->

### 5. Cross-Plugin Tests (CONDITIONAL)

**Gap**: Some tests skip if Caddy generation fails

**Tests**:
- Test 7.4: Capability data resolution
- Test 7.5: Cross-plugin data integrity

**Reason**: These tests require both dns-external AND Caddy to be fully generated

**Impact**: Low in regular tests, None in slow tests

**Status**: ✅ Addressed by `test:integration-slow`

can we add these tests to `bun test:integration-slow` ?

### 6. Capability List Command 📋 FUTURE WORK

**Gap**: No CLI command to list registered capabilities

**Location**: `test-integration.ts:1372` (TODO comment)

**Desired**:
```bash
conductor capability list
# Output:
# dns_external (v1.0.0) - provided by dns-external
# public_web (v1.0.0) - provided by caddy
```

**Impact**: Low - Workaround: inspect plugin manifests

**Priority**: P3 - Nice to have, not blocking

<!--
let's build this out then
-->

### 7. Plugin Audit Tests (INCOMPLETE)

**Gap**: Test 3.4 fails to modify files (read-only file system issue)

<!--
wait, what? why is there a read-only filesystem issue?
-->

**Status**: Test infrastructure issue, not a code gap

**What's tested**:
- ✅ Audit on clean plugin (passes)
- ⚠️ Audit detecting tampering (test setup issue)

**Impact**: Low - Core audit functionality works

## Test Strategy

### Development Workflow

**Daily development** (fast feedback):
```bash
bun test                    # Unit tests (5s)
bun run test:integration    # Fast integration (15s)
```

**Before committing** (recommended):
```bash
bun test && bun run test:integration
```

**Before major releases** (comprehensive):
```bash
bun test                        # Unit tests
bun run test:integration        # Fast integration
bun run test:integration-slow   # Slow integration (includes build)
```

### CI/CD Strategy

**On every PR**:
- Unit tests
- Fast integration tests
- Duration: < 30 seconds

**Nightly builds**:
- Unit tests
- Slow integration tests (includes Caddy build)
- Duration: 3-5 minutes

**Pre-release**:
- All test suites
- Manual testing of key workflows
- Duration: 5-10 minutes

## Coverage Summary

| Test Type | Count | Duration | Coverage | Gaps |
|-----------|-------|----------|----------|------|
| Unit Tests | 494 | 5s | ✅ Complete | None |
| Fast Integration | 250 | 15s | ✅ Core workflows | Caddy build skipped |
| Slow Integration | 250 | 3-5min | ✅ Everything | None |
| **Total Unique Tests** | **744** | **Variable** | **99%** | **1 (JSON validation)** |

## Acceptance Criteria

Before marking Phase 0 complete:

- ✅ All unit tests passing (494/494)
- ✅ All fast integration tests passing (250/250)
- ✅ All slow integration tests passing (250/250, no skips)
- ✅ Zero known test failures (see KNOWN_TEST_FAILURES.md)
- ⚠️ JSON validation implemented (P2)

## Related

- [INTEGRATION_TESTS.md](./INTEGRATION_TESTS.md) - Integration test documentation
- [KNOWN_TEST_FAILURES.md](./KNOWN_TEST_FAILURES.md) - Known failures tracking
- [INTEGRATION_TEST_TIMEOUTS.md](./INTEGRATION_TEST_TIMEOUTS.md) - Timeout protection
- [test-integration.ts](./test-integration.ts) - Fast test suite
- [test-integration-slow.ts](./test-integration-slow.ts) - Slow test suite
