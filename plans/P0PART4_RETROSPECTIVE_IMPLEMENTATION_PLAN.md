# Phase 0 Part 4: Retrospective Implementation Plan

**Created**: 2026-03-09
**Status**: 📋 Planning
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

**Objective**: Create comprehensive design for automatic plugin configuration.

**Why Critical**: These are the core features originally planned for Part 4 that would significantly improve user experience. Currently requires 15 manual commands per plugin.

**Deliverable**: `design/TECHNICAL_DESIGN_ZERO_CONFIGURATION.md`

**Contents**:
- [ ] **IPAM System** (IP Address Management)
  - Database schema (`ip_allocations`, `ip_reservations` tables)
  - Allocation algorithm (next available VMID, next available IP from zone subnet)
  - CLI commands (`conductor ipam reserve/unreserve/list-reservations`)
  - Integration with plugin lifecycle (when to allocate/deallocate)
  - Conflict resolution and error handling

- [ ] **Zone-Based Networking**
  - System config schema (`network.dmz.vlan`, `network.dmz.gateway`, `network.dmz.subnet`)
  - Variable resolution integration (how plugins get zone config)
  - Zone assignment rules (well-known capabilities → zone)
  - Support for multiple zones (dmz, app, secure)

- [ ] **Well-Known Capabilities Registry**
  - Registry data structure (capability name → hostname, zone, schema)
  - Initial capabilities (`public_web`, `dns_external`, etc.)
  - Validation and enforcement (zone requirements, hostname conflicts)
  - Extensibility (how to add new well-known capabilities)

- [ ] **Migration Path**
  - How to migrate existing manual configs to zero-config
  - Backward compatibility (manual config still works)
  - Testing strategy for zero-config features

**Estimated Effort**: 4-6 hours (design document)

**Success Criteria**:
- Design document reviewed and approved
- Database schema defined
- CLI commands specified
- Variable resolution integration clear
- Ready for implementation

---

### 2. Integration Test Stabilization

<!-- COMMENT
third-highest priority.
-->

**Objective**: Improve integration test reliability and developer experience.

**Why Critical**: Current tests have state leakage, fail if run out of order, and are hard to debug. This impacts developer velocity.

**Deliverable**: `plans/SPIKE_INTEGRATION_TEST_STABILIZATION.md`

**Spike Tasks**:
- [ ] **Investigate Vitest Migration**
  - Evaluate Vitest vs current approach
  - Test isolation capabilities (`beforeEach`/`afterEach` hooks)
  - Parallel test execution
  - Better error messages and debugging
  - Migration effort estimate

- [ ] **Design Test Utility Functions**
  - Common setup/teardown patterns
  - Database reset utilities
  - Plugin import/cleanup utilities
  - Fixture management
  - Shared test data factories

- [ ] **Evaluate Containerized Test Environments**
  - Docker/Podman for test isolation
  - Database per test container
  - Cleanup guarantees
  - Performance implications
  - CI/CD integration

- [ ] **Plan Integration Test Split Strategy**
  - Split by feature (plugin, system, packaging, etc.)
  - Split by speed (fast/medium/slow)
  - Shared fixtures vs per-suite fixtures
  - Dependency management between suites

**Estimated Effort**: 2-3 hours (spike document), 8-12 hours (implementation)

**Success Criteria**:
- Spike document complete with recommendations
- Clear migration path identified
- Effort estimated for implementation
- Test reliability improvements quantified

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

**Objective**: Capture CI/CD requirements as we discover them.

**Why Important**: Multiple retrospective items need CI/CD (dependency scanning, automated tests, etc.). Start documenting requirements now.

**Deliverable**: `design/future/CI_CD_REQUIREMENTS.md`

**Initial Contents**:
- [ ] **Automated Testing**
  - Run unit tests on every commit
  - Run integration tests on PRs
  - Run slow tests on main branch
  - Test matrix (Node versions, OS platforms)

- [ ] **Dependency Management**
  - Automated update PRs (Renovate/Dependabot)
  - Security vulnerability scanning (npm audit, Snyk)
  - Deprecated version detection
  - License compliance checking

- [ ] **Code Quality**
  - Linting (Biome)
  - Type checking (TypeScript)
  - Test coverage reports
  - Code review requirements

- [ ] **Deployment**
  - Automated releases (tags → npm/GitHub releases)
  - Documentation deployment
  - Docker image builds (future)

- [ ] **Monitoring & Alerts**
  - Build failure notifications
  - Test flakiness tracking
  - Performance regression detection

**Estimated Effort**: 1-2 hours (initial document), ongoing additions

**Success Criteria**:
- Document structure established
- Initial requirements captured
- Easy to add new requirements as discovered
- Ready to inform CI/CD implementation

---

### 6. CLAUDE.md Updates

<!-- COMMENT
this should be quick and is connected to the highest-priority task: documentation updates.
-->
**Objective**: Update development guidelines based on retrospective learnings.

**Why Important**: Codifies lessons learned, prevents repeating mistakes.

**Tasks**:

**6.1 Add Project Phase Section**
- [ ] Create new top-level section: "Project Phase"
- [ ] Content:
  ```markdown
  ## Project Phase

  **Status**: Early Development (Phase 0)

  This project is in early development with:
  - ZERO customer data
  - No production deployments
  - No databases anyone cares about maintaining
  - Active architectural exploration

  **What this means**:
  - Feel free to break things and iterate quickly
  - Database migrations can be destructive
  - Schema changes don't need backward compatibility
  - Manual testing is acceptable
  - Documentation gaps are expected but should be filled

  **When we transition to Phase 1** (production-ready):
  - More careful migration strategies
  - Backward compatibility requirements
  - Formal release process
  - User communication for breaking changes
  ```

**6.2 Update Path Conventions**
- [ ] Add to "Path Conventions" section:
  ```markdown
  **Path Handling - CRITICAL**

  macOS default directories contain spaces (e.g., "Application Support").
  Always quote paths in shell commands:

  ```typescript
  // ❌ WRONG - breaks with spaces
  execSync(`cd ${pluginPath} && ...`);

  // ✅ CORRECT - quotes handle spaces
  execSync(`cd "${pluginPath}" && ...`);

  // ✅ BEST - use shellEscape utility
  import { shellEscape } from './utils/shell';
  execSync(`cd ${shellEscape(pluginPath)} && ...`);
  ```

  **Testing requirement**: All path-handling code must be tested
  with paths containing spaces and special characters.
  ```

**6.3 Update Definition of Done**
- [ ] Add to "Definition of Done" checklist:
  - [ ] All shell commands quote paths (or use `shellEscape()`)
  - [ ] Tested with paths containing spaces
  - [ ] Documentation updated if needed
  - [ ] Implementation notes integrated into design docs (or archived)

**Estimated Effort**: 1 hour

**Success Criteria**:
- CLAUDE.md updated
- Guidelines clear and actionable
- Team aligned on standards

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
- [ ] All design documents created and reviewed
- [ ] All CLAUDE.md updates merged
- [ ] All implementation notes archived
- [ ] design/README.md fully updated

**Technical Debt Addressed When**:
- [ ] `shellEscape()` utility implemented and used everywhere
- [ ] Integration tests reliable (no state leakage)
- [ ] Zero-configuration design ready for implementation
- [ ] Dependency management strategy defined

**Process Improvements When**:
- [ ] Documentation lifecycle being followed
- [ ] Definition of Done includes new requirements
- [ ] Team aligned on standards and practices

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
