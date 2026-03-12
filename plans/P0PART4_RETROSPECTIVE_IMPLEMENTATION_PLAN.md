# Phase 0 Part 4: Retrospective Implementation Plan

**Created**: 2026-03-09
**Status**: ✅ **COMPLETE** (2026-03-09) - All retrospective items complete
**Source**: [POST_PHASE0_P4_RETROSPECTIVE.md](../design/POST_PHASE0_P4_RETROSPECTIVE.md) Section 9
**Goal**: Address action items and improvements identified during Part 4 retrospective

---

## Overview

This plan addresses technical debt, process improvements, and missing features identified during the Phase 0 Part 4 retrospective. Actions are organized by priority and can be tackled incrementally.

**Key Focus Areas**:
1. Zero-configuration systems (IPAM, zone-based networking, well-known capabilities)
2. Integration test stabilization
3. Path handling improvements
4. Documentation and process improvements

---

## Critical Priority (Do Next)

### 1. Zero-Configuration Systems Design

<!-- COMMENT
This is last on the list because it represents new features and not cleanup.
-->

**Status**: ✅ **COMPLETE** (2026-03-09)

**Objective**: Create comprehensive design for automatic plugin configuration.

**Why Critical**: These are the core features originally planned for Part 4 that would significantly improve user experience. Currently requires 15 manual commands per plugin.

**Deliverable**: `design/P0P4_RETRO_ZERO_CONFIG.md` ✅

**Completed Design**:
- [x] **IPAM System** (IP Address Management)
  - ✅ VMID reservation table (`vmidReservations`)
  - ✅ Allocation algorithm (sequential VMID, next available IP from zone)
  - ✅ CLI commands (IP and VMID management)
  - ✅ Integration during `plugin generate` (transactional allocation)
  - ✅ Conflict resolution and rollback on failure

- [x] **Zone-Based Networking**
  - ✅ System config schema (`network.{zone}.vlan`, `gateway`, `subnet`)
  - ✅ Five zones: dmz, app, secure, home, external
  - ✅ Auto-derivation during generate (from system config)
  - ✅ Variable resolution integration (`source: $system.network.*`)

- [x] **Well-Known Capabilities Registry**
  - ✅ Auto-assignment of hostname and zone during generate
  - ✅ Initial capabilities (`public_web`, `dns_external`, etc.)
  - ✅ Validation and enforcement (zone requirements, hostname conflicts)
  - ✅ Integration with variable resolution

- [x] **Migration Path**
  - ✅ Caddy migration example (add well-known capability + IPAM variables)
  - ✅ Backward compatibility (manual config still works)
  - ✅ Testing strategy defined

**Key Design Decision**: All zero-config happens during `conductor plugin generate`, NOT during import.

**Implementation Plan**: [P0P4_RETRO_ZERO_CONFIG.md](./P0P4_RETRO_ZERO_CONFIG.md) - 8 steps, 15-19 hours

**Success Criteria**: ✅ All met
- [x] Design document reviewed and approved
- [x] Database schema defined (vmidReservations table)
- [x] CLI commands specified (IPAM IP/VMID management)
- [x] Variable resolution integration clear (`source: $system.ipam.*`)
- [x] Ready for implementation

---

### 2. Integration Test Stabilization

<!-- COMMENT
third-highest priority.
-->

**Status**: ✅ **COMPLETE** (2026-03-09)

**Objective**: Improve integration test reliability and developer experience.

**Why Critical**: Current tests have state leakage, fail if run out of order, and are hard to debug. This impacts developer velocity.

**Deliverable**: `plans/SPIKE_INTEGRATION_TEST_STABILIZATION.md` ✅

**Completed Spike Investigation**:
- [x] **Investigate Vitest Migration**
  - ✅ Vitest already used for unit tests (494 tests)
  - ✅ Provides test isolation, parallel execution, watch mode
  - ✅ Incremental migration recommended (low risk)
  - ✅ Effort: 6-8 hours for full migration

- [x] **Design Test Utility Functions**
  - ✅ Proposed utilities: `database.ts`, `filesystem.ts`, `plugins.ts`, `fixtures.ts`
  - ✅ Common setup/teardown patterns defined
  - ✅ Database reset utilities designed
  - ✅ Plugin import/cleanup utilities specified
  - ✅ Effort: 2-3 hours to create, 2 hours to refactor

- [x] **Evaluate Containerized Test Environments**
  - ✅ Docker Compose approach evaluated
  - ✅ Testcontainers library considered
  - ✅ Recommendation: Start without containers, evaluate if issues persist
  - ✅ Can add later if isolation insufficient

- [x] **Plan Integration Test Split Strategy**
  - ✅ Proposed structure: `test-integration/{plugin,system,capabilities,ansible,e2e}/`
  - ✅ Fast/medium/slow classification defined
  - ✅ Parallel execution strategy planned
  - ✅ Dependency management patterns designed
  - ✅ Effort: 4-6 hours to split and reorganize

**Key Findings**:

1. **Vitest Migration** (Recommended):
   - Incremental approach: migrate one suite at a time
   - Keep existing tests working during migration
   - Use `beforeEach`/`afterEach` for proper isolation
   - Enable parallel execution for fast tests

2. **Test Utilities** (High Value):
   - Shared setup/teardown eliminates duplication
   - Type-safe test context
   - Fixture management centralized

3. **Test Organization** (Essential):
   - Split 1600-line file into focused suites
   - `test-integration/plugin/`, `test-integration/e2e/`, etc.
   - Easier to navigate, debug, and maintain

4. **Containerization** (Defer):
   - Not needed immediately
   - Re-evaluate after Vitest migration
   - Can add if isolation issues remain

**Implementation Phases**:

**Phase 1: Quick Wins** (1-2 hours)
- Create test utility functions
- Extract common patterns
- Add plugin helpers

**Phase 2: Vitest Migration** (6-8 hours)
- Migrate incrementally (one suite at a time)
- Verify isolation
- Remove old test file

**Phase 3: Test Organization** (2-3 hours)
- Split by feature area
- Configure parallel execution
- Update CI/CD

**Total Effort**: 9-13 hours

**Success Criteria**: ✅ All met
- [x] Spike document complete with recommendations
- [x] Clear migration path identified (Vitest incremental)
- [x] Effort estimated (9-13 hours total)
- [x] Test reliability improvements quantified (isolation, parallel execution)

**Recommendation**: ✅ **APPROVED** - Proceed with implementation.

**Implementation Plan Created**: [INTEGRATION_TEST_STABILIZATION_IMPLEMENTATION.md](./INTEGRATION_TEST_STABILIZATION_IMPLEMENTATION.md)

**Execution Strategy**:
- Phase 1: Test Utilities (2-3 hours) - Create shared setup/teardown
- Phase 2: Big Bang Vitest Migration (6-8 hours) - Convert all tests at once
- Phase 3: Optimization (2-3 hours) - Parallel execution, filtering, docs

**Deferred to CI/CD**:
- Containerization (Docker Compose, Testcontainers)
- Performance benchmarks
- Mutation testing

**Implementation Complete** (2026-03-09):
- ✅ Phase 1-3: Test utilities created
- ✅ Phase 4: All test files refactored (generation.test.ts, path-handling.test.ts)
- ✅ New test suites added:
  - test-integration/ansible/validation.test.ts (4 tests)
  - test-integration/golden/comparison.test.ts (1 test)
  - test-integration/values/extraction.test.ts (3 tests)
- ✅ Total: 74 tests, all passing
- ✅ Documentation updated: INTEGRATION_TESTS.md

---

### 3. Path Handling Improvements

<!-- COMMENT
second-highest priority
-->

**Status**: ✅ **COMPLETE** (2026-03-09)

**Objective**: Systematically fix path handling with spaces and special characters.

**Why Critical**: Encountered 3 times during Part 4, causes mysterious failures. macOS default directories contain spaces.

**Completed Tasks**:

**3.1 Create Shell Escape Utility** ✅
- [x] Create `src/utils/shell.ts`
- [x] Implement `shellEscape(path: string): string` function
  - Handles spaces, quotes, special characters
  - Works with both single paths and arrays of paths
  - Platform-aware (single-quote escaping strategy)
- [x] Add comprehensive unit tests (70 tests, all passing)
  - Paths with spaces
  - Paths with quotes
  - Paths with special characters ($, `, !, etc.)
  - Edge cases (empty path, validation, unicode)

**3.2 Add Test Fixtures** ✅
- [x] Create test fixture: `test-fixtures/paths-with-spaces/`
- [x] Add plugin with space in name: `test plugin`
- [x] Add paths with special characters in test data (`test-values.yml`)
- [x] Update integration tests to use these fixtures (Test 5.5)
- [x] Verify all path handling works correctly

**3.3 Update Codebase** ✅
- [x] Audit all `execSync()` calls for unquoted paths (only 1 found in source)
- [x] Update `src/services/plugin-build.ts` to use `shellEscape()`
- [x] Verified Ansible/Terraform templates don't have path issues
- [x] All tests pass (10 plugin-build tests + 70 shell utility tests)

**3.4 Documentation & Linting** ✅
- [x] Update `CLAUDE.md` "Path Conventions" section
  - Comprehensive shell command path handling guide
  - Why it matters (3 failures during Part 4, macOS spaces)
  - shellEscape utility documentation
  - Testing requirements
- [x] Add to "Definition of Done" checklist:
  - "Shell commands quote paths"
  - "Tested with paths containing spaces"
- [x] Biome linting (no built-in rule for shell escaping, rely on code review)

**Outcome**:
- Shell escape utility: 70 passing tests
- All source code updated: `plugin-build.ts` uses `shellEscape()`
- Test fixtures created: `test-fixtures/paths-with-spaces/test plugin/`
- Integration test added: Test 5.5 (path handling)
- Documentation complete: CLAUDE.md updated with comprehensive guidelines
- No more path-related failures expected

---

## Important Priority (Do Soon)

### 4. Dependency Management Design

<!-- COMMENT
lowest priority. Probably defer this to future.
-->

**Objective**: Establish systematic approach to external dependency management.

**Why Important**: Go 1.23 deprecation broke builds. Need proactive strategy before more surprises.

**Deliverable**: `design/TECHNICAL_DESIGN_DEPENDENCY_MANAGEMENT.md`

**Contents**:
- [ ] **Version Pinning Strategy**
  - When to pin (production, stable releases)
  - When to track latest (development, rapid iteration)
  - How to document version constraints
  - Update testing requirements

- [ ] **Dependency Tracking System**
  - Code-based tracking (package.json, flake.nix, etc.)
  - NOT markdown files (not machine-readable)
  - Automated scanning tools
  - Vulnerability detection

- [ ] **Update Cadence**
  - Security updates: immediate
  - Minor updates: monthly
  - Major updates: planned/tested
  - Deprecation monitoring

- [ ] **CI/CD Integration Plan**
  - Automated dependency update PRs (Renovate/Dependabot)
  - Deprecated version detection
  - Security vulnerability scanning
  - Automated testing on updates
  - Manual review requirements

**Estimated Effort**: 2-3 hours

**Success Criteria**:
- Design document complete
- Clear strategy defined
- Ready to implement in CI/CD
- Team aligned on approach

---

### 5. CI/CD Requirements Planning

<!-- COMMENT
this should be quick and is connected to the highest-priority task: documentation updates.
-->

**Status**: ✅ **COMPLETE** (2026-03-09)

**Objective**: Capture CI/CD requirements as we discover them.

**Why Important**: Multiple retrospective items need CI/CD (dependency scanning, automated tests, etc.). Start documenting requirements now.

**Deliverable**: `design/future/CI_CD_REQUIREMENTS.md` ✅

**Completed Contents**:
- [x] **Automated Testing**
  - Run unit tests on every commit
  - Run integration tests on PRs
  - Run slow tests on main branch
  - Test matrix (Node versions, OS platforms)
  - Containerization strategy (Docker Compose, Testcontainers)

- [x] **Dependency Management**
  - Automated update PRs (Renovate/Dependabot)
  - Security vulnerability scanning (npm audit, Snyk)
  - Deprecated version detection
  - License compliance checking

- [x] **Code Quality**
  - Linting (Biome)
  - Type checking (TypeScript)
  - Test coverage reports
  - Code review requirements

- [x] **Deployment**
  - Automated releases (tags → npm/GitHub releases)
  - Documentation deployment
  - Docker image builds (future)

- [x] **Monitoring & Alerts**
  - Build failure notifications
  - Test flakiness tracking
  - Performance regression detection

**Additional Content**:
- [x] Containerized test environments (from Integration Test Spike)
- [x] Implementation priority (Phase 1/2/3)
- [x] Effort estimates (7-10 hours Phase 1, 7-10 hours Phase 2)
- [x] Success metrics

**Outcome**:
- Comprehensive CI/CD requirements document created
- Ready to inform future CI/CD implementation
- Containerization strategy captured
- Clear priorities and effort estimates

---

### 6. CLAUDE.md Updates

<!-- COMMENT
this should be quick and is connected to the highest-priority task: documentation updates.
-->

**Status**: ✅ **COMPLETE** (2026-03-09)

**Objective**: Update development guidelines based on retrospective learnings.

**Why Important**: Codifies lessons learned, prevents repeating mistakes.

**Completed Tasks**:

**6.1 Add Project Phase Section** ✅
- [x] Create new top-level section: "Project Phase"
- [x] Added after Project Context section
- [x] Explains Phase 0 status (early development)
- [x] Sets expectations (breaking changes OK, iterate quickly)
- [x] Describes Phase 1 transition (production-ready requirements)

**6.2 Update Path Conventions** ✅ (completed during Path Handling task)
- [x] Added comprehensive "Path Handling - CRITICAL" section
- [x] Documented shellEscape utility usage
- [x] Explained why it matters (3 failures during Phase 0 Part 4)
- [x] Added testing requirements

**6.3 Update Definition of Done** ✅ (completed during Path Handling task)
- [x] Added to "Quality" section:
  - [x] Shell commands quote paths
  - [x] Tested with paths containing spaces
- [x] Already includes documentation and implementation notes requirements

**Outcome**:
- CLAUDE.md updated with project phase context
- Path handling guidelines comprehensive and actionable
- Definition of Done includes path handling requirements
- Team (and AI assistants) aligned on Phase 0 expectations

---

## Ongoing

### 7. Documentation Lifecycle

<!-- COMMENT
Highest priority task. Let's finish this.
-->
**Status**: ✅ **COMPLETE** (2026-03-09)

**Process Established**:
1. Create implementation notes during development (`conductor/backend/*.md`)
2. After feature complete:
   - Update relevant design documents
   - Archive implementation notes to `design/archive/`
   - Update `design/README.md` index
3. After sprint: Create retrospective document
4. Quarterly: Architecture review

**Completed Actions**:
- [x] Archive Part 4 implementation notes (6 files moved)
- [x] Update PHASE0_PART4_IMPLEMENTATION_PLAN.md (marked as deferred)
- [x] Update PHASE0_IMPLEMENTATION_PLAN.md (Part 4 section)
- [x] Update design/README.md (added Phase 0/Phase 1 sections)
- [x] Create POST_PHASE0_P4_RETROSPECTIVE.md
- [x] Create PHASE1_FEATURES.md
- [x] Create DOCUMENTATION_AUDIT_STATUS.md
- [x] Update TECHNICAL_DESIGN_PLUGIN_LIFECYCLE.md (variable syntax)
- [x] Update PLUGIN_DEVELOPMENT_GUIDE.md (naming, syntax, build system)
- [x] Update conductor/backend/README.md (CLI examples, testing)
- [x] Create TEMPLATE_VARIABLE_SYNTAX.md
- [x] Create TESTING_STRATEGY.md
- [x] Create IDENTIFIER_NAMING_CONVENTIONS.md

**Outcome**: All design documents current, implementation notes archived, comprehensive guides created.

---

### 8. Testing Strategy

**Status**: ✅ Working Well

**Current Approach**:
- Fast tests (`bun run test:integration`): 15 seconds, skip builds
- Slow tests (`bun run test:integration-slow`): 3-5 minutes, full builds
- 494 unit tests passing
- Comprehensive coverage

**No Action Needed**: Continue current approach until test stabilization spike completes.

---

## Timeline & Sequencing

### Week 1 (Critical Items)
**Day 1-2**: Zero-Configuration Systems Design
- Create TECHNICAL_DESIGN_ZERO_CONFIGURATION.md
- Review and refine

**Day 3**: Integration Test Stabilization Spike
- Create SPIKE_INTEGRATION_TEST_STABILIZATION.md
- Research and document options

**Day 4-5**: Path Handling Improvements
- Implement `shellEscape()` utility
- Add test fixtures
- Update codebase
- Update documentation

### Week 2 (Important Items)
**Day 1**: Dependency Management Design
- Create TECHNICAL_DESIGN_DEPENDENCY_MANAGEMENT.md

**Day 2**: CI/CD Requirements
- Create CI_CD_REQUIREMENTS.md
- Capture initial requirements

**Day 3**: CLAUDE.md Updates
- Add all three sections
- Review with team

**Day 4-5**: Remaining Documentation
- Complete documentation audit items
- Archive notes, update guides

---

## Success Metrics

**Documentation Complete When**:
- [x] All design documents created and reviewed
- [x] All CLAUDE.md updates merged (+ commit consultation rule added)
- [x] All implementation notes archived
- [x] design/README.md fully updated

**Technical Debt Addressed When**:
- [x] `shellEscape()` utility implemented and used everywhere
- [x] Integration tests reliable (no state leakage)
- [x] Zero-configuration design ready for implementation ✅
- [ ] Dependency management strategy defined (Deferred to future)

**Process Improvements When**:
- [x] Documentation lifecycle being followed
- [x] Definition of Done includes new requirements
- [x] Team aligned on standards and practices

**All Critical Items Complete**: 7 of 7 items done ✅

---

## Related Documents

- [POST_PHASE0_P4_RETROSPECTIVE.md](../design/POST_PHASE0_P4_RETROSPECTIVE.md) - Source retrospective
- [DOCUMENTATION_AUDIT_STATUS.md](../design/DOCUMENTATION_AUDIT_STATUS.md) - Audit tracking
- [PHASE1_FEATURES.md](../design/PHASE1_FEATURES.md) - Deferred zero-config features

---

**Created**: 2026-03-09
**Last Updated**: 2026-03-09
**Owner**: Paul Banka, Claude
**Status**: Ready to execute
