# CI/CD Requirements

**Created**: 2026-03-09
**Status**: 📋 Requirements Gathering
**Priority**: Future (Post-Phase 0)

---

## Overview

This document captures CI/CD requirements as they are discovered during development. Requirements will be organized and prioritized when we implement CI/CD infrastructure.

**Not Ready for Implementation**: These are requirements only. Design and implementation will come later.

---

## Automated Testing

### Test Execution Strategy

**Every Commit** (Pull Request):
- ✅ Unit tests (`bun test`)
- ✅ Fast integration tests (`bun run test:integration`)
- ✅ Linting (`bun run lint`)
- ✅ Type checking (`tsc --noEmit`)
- ⏱️ Target: < 2 minutes total

**Main Branch Only**:
- ✅ Slow integration tests (`bun run test:integration:slow`)
- ✅ Full module builds (Caddy with Nix)
- ⏱️ Target: < 10 minutes total

**Test Matrix**:
- Node.js versions: Latest LTS, Previous LTS
- OS: Ubuntu (primary), macOS (paths with spaces validation)
- Bun versions: Latest stable

### Containerized Test Environments

**Source**: [SPIKE_INTEGRATION_TEST_STABILIZATION.md](../../plans/SPIKE_INTEGRATION_TEST_STABILIZATION.md) Section 3

**Problem**: Tests need complete isolation in CI environment.

**Solution**: Docker Compose for test isolation

**Approach A: Docker Compose per Test Suite**

```yaml
# .github/workflows/test.yml
name: Test

on: [push, pull_request]

jobs:
  test:
    runs-on: ubuntu-latest
    services:
      test-runner:
        image: oven/bun:latest
        volumes:
          - ${{ github.workspace }}:/workspace
        working_dir: /workspace/conductor/backend
        env:
          CONDUCTOR_DB_PATH: /tmp/test.db
          CONDUCTOR_DATA_DIR: /tmp/conductor
        options: --tmpfs /tmp

    steps:
      - uses: actions/checkout@v3

      - name: Install dependencies
        run: bun install

      - name: Run unit tests
        run: bun test

      - name: Run integration tests
        run: bun run test:integration
        timeout-minutes: 5

      - name: Run slow integration tests (main only)
        if: github.ref == 'refs/heads/main'
        run: bun run test:integration:slow
        timeout-minutes: 10
```

**Benefits**:
- ✅ Complete isolation (container destroyed after test)
- ✅ Consistent environment (same Bun/Node version everywhere)
- ✅ Clean state guaranteed (tmpfs for /tmp)
- ✅ No cleanup needed
- ✅ Parallel job execution possible

**Drawbacks**:
- ⚠️ Container startup overhead (~10-30 seconds)
- ⚠️ Requires Docker in CI environment

**Approach B: Testcontainers** (Future Enhancement)

```typescript
import { GenericContainer } from 'testcontainers';

describe('Integration Tests with Containers', () => {
  let container: StartedTestContainer;

  beforeAll(async () => {
    container = await new GenericContainer('oven/bun:latest')
      .withExposedPorts(5432)
      .withCopyFilesToContainer([
        { source: './src', target: '/app/src' },
        { source: './test-fixtures', target: '/app/test-fixtures' },
      ])
      .withTmpFs({ '/tmp': 'rw,noexec,nosuid,size=1g' })
      .start();
  });

  afterAll(async () => {
    await container.stop();
  });

  test('runs in isolated container', async () => {
    const { exitCode, output } = await container.exec([
      'bun',
      'test',
      'src/module/import.test.ts',
    ]);
    expect(exitCode).toBe(0);
  });
});
```

**Benefits**:
- ✅ Programmatic container management
- ✅ Works locally AND in CI (same code)
- ✅ Cleanup automatic (even on test failure)
- ✅ Easier debugging (can shell into container)

**Drawbacks**:
- ⚠️ Additional dependency (`testcontainers`)
- ⚠️ Learning curve
- ⚠️ Requires Docker daemon running

**Recommendation**: Start with Docker Compose (Approach A), evaluate Testcontainers if we need local+CI consistency.

**Estimated Effort**: 3-4 hours to implement Docker Compose approach

---

## Dependency Management

**Source**: [P0PART4_RETROSPECTIVE_IMPLEMENTATION_PLAN.md](../../plans/P0PART4_RETROSPECTIVE_IMPLEMENTATION_PLAN.md) Section 4

### Automated Dependency Updates

**Tool**: Renovate or Dependabot

**Configuration**:
```json
{
  "extends": ["config:recommended"],
  "packageRules": [
    {
      "matchUpdateTypes": ["patch", "minor"],
      "automerge": true,
      "automergeType": "pr"
    },
    {
      "matchUpdateTypes": ["major"],
      "automerge": false
    }
  ],
  "schedule": ["before 10am on monday"]
}
```

**Benefits**:
- ✅ Automated PRs for dependency updates
- ✅ Security vulnerability detection
- ✅ Reduced manual maintenance
- ✅ Test against latest versions

**Requirements**:
- Security updates: Merge within 24 hours
- Minor updates: Review weekly, merge monthly
- Major updates: Review and test before merging

### Deprecated Version Detection

**Tools**:
- `npm outdated` - Check for outdated packages
- Snyk - Security and deprecation scanning
- GitHub Security Advisories - Automated PRs for vulnerabilities

**Alert Thresholds**:
- CRITICAL: Actively exploited vulnerability
- HIGH: Published exploit exists
- MEDIUM: Deprecation warning from maintainer
- LOW: Package hasn't been updated in 2+ years

### Dependency Tracking

**Where Dependencies Are**:
```
conductor/backend/package.json      # Node.js dependencies
conductor/frontend/package.json     # Frontend dependencies
modules/*/flake.nix                 # Nix dependencies (per module)
reference_implementation/requirements.txt  # Python dependencies
```

**Automation Strategy**:
- Renovate monitors package.json files
- Nix flakes have automatic update bot (flake-update)
- Python dependencies updated manually (low priority)

---

## Code Quality

### Linting & Formatting

**Tool**: Biome (already configured)

**CI Integration**:
```yaml
- name: Lint
  run: bun run lint

- name: Format check
  run: bun run format --check
```

**Auto-fix on PR** (optional):
```yaml
- name: Auto-fix lint issues
  if: github.event_name == 'pull_request'
  run: |
    bun run lint:fix
    git config user.name "github-actions[bot]"
    git config user.email "github-actions[bot]@users.noreply.github.com"
    git add -A
    git diff --quiet && git diff --staged --quiet || git commit -m "style: auto-fix lint issues"
    git push
```

### Type Checking

**Tool**: TypeScript compiler

**CI Integration**:
```yaml
- name: Type check
  run: tsc --noEmit
```

**Fail on**:
- Type errors
- Missing type declarations
- Any casts (should be explicit `as` or type guards)

### Test Coverage

**Tool**: Vitest coverage (v8)

**Thresholds** (future):
```json
{
  "coverage": {
    "branches": 80,
    "functions": 80,
    "lines": 80,
    "statements": 80
  }
}
```

**Reports**:
- Text summary in CI output
- HTML report uploaded to artifacts
- Comment on PR with coverage delta

### Code Review Requirements

**Before Merge**:
- [ ] All tests pass
- [ ] Linting passes
- [ ] Type checking passes
- [ ] Coverage doesn't decrease (future)
- [ ] At least 1 approval (for team)

**Auto-merge Allowed**:
- Dependency updates (patch/minor only)
- Documentation updates
- Test-only changes

---

## Deployment

### Automated Releases

**Tool**: Semantic Release or Release Please

**Triggers**:
- Manual: Tag push or GitHub Release creation
- Automated: Main branch commits (future)

**Release Process**:
1. Run all tests (including slow)
2. Build artifacts (binaries, Docker images)
3. Generate changelog from commits
4. Create GitHub Release
5. Publish to npm (if library)
6. Deploy to production (future)

**Version Bump Strategy**:
- `feat:` → Minor version
- `fix:` → Patch version
- `!` or `BREAKING CHANGE:` → Major version

### Docker Image Builds

**Future**: Publish Docker images for easy deployment

```dockerfile
# Dockerfile
FROM oven/bun:latest

WORKDIR /app
COPY conductor/backend /app
RUN bun install --production

EXPOSE 3000
CMD ["bun", "run", "src/cli/index.ts"]
```

**Registry**: GitHub Container Registry or Docker Hub

**Tags**:
- `latest` - Latest stable release
- `v1.2.3` - Specific version
- `main` - Latest main branch (unstable)

### Documentation Deployment

**Tool**: GitHub Pages or Vercel

**Build**:
- Generate docs from markdown (e.g., with MkDocs)
- Deploy on every main branch push
- Preview deployments for PRs

---

## Monitoring & Alerts

### Build Failure Notifications

**Channels**:
- GitHub notifications (default)
- Slack/Discord webhook (future)
- Email for critical failures

**Alert Levels**:
- CRITICAL: Main branch build fails
- HIGH: PR build fails multiple times
- MEDIUM: Flaky test detected
- LOW: Slow test exceeds timeout

### Test Flakiness Tracking

**Tool**: Custom script or Buildkite Test Analytics

**Track**:
- Tests that fail intermittently
- Tests that timeout
- Tests that pass on retry

**Action**:
- Open issue for tests with > 5% flake rate
- Quarantine extremely flaky tests
- Fix or remove chronic flaky tests

### Performance Regression Detection

**Future**: Track test execution time

**Metrics**:
- Unit test suite duration
- Integration test suite duration
- Slow test suite duration
- Individual test duration (outliers)

**Alerts**:
- Test suite takes > 2x historical average
- Individual test takes > 10x historical average

---

## Implementation Priority

### Phase 1: Essential (Implement First)
1. ✅ GitHub Actions workflow for tests
2. ✅ Docker Compose test isolation
3. ✅ Automated dependency updates (Renovate)
4. ✅ Security vulnerability scanning

### Phase 2: Important (Implement Soon)
5. ⏸️ Test coverage tracking
6. ⏸️ Automated releases
7. ⏸️ Documentation deployment

### Phase 3: Nice to Have (Future)
8. ⏸️ Performance regression tracking
9. ⏸️ Mutation testing
10. ⏸️ Docker image builds

---

## Estimated Effort

**Phase 1 (Essential)**:
- GitHub Actions setup: 2-3 hours
- Docker Compose integration: 3-4 hours
- Renovate configuration: 1-2 hours
- Security scanning: 1 hour

**Total Phase 1**: 7-10 hours

**Phase 2 (Important)**:
- Coverage tracking: 2-3 hours
- Automated releases: 3-4 hours
- Documentation deployment: 2-3 hours

**Total Phase 2**: 7-10 hours

**Phase 3 (Nice to Have)**: TBD

---

## Success Metrics

**Reliability**:
- [ ] Tests run automatically on every commit
- [ ] Main branch is always green
- [ ] Security vulnerabilities detected within 24 hours

**Velocity**:
- [ ] PR feedback in < 5 minutes (fast tests)
- [ ] Full test suite in < 10 minutes
- [ ] Dependency updates merged weekly

**Quality**:
- [ ] No manually merged PRs without tests passing
- [ ] Coverage doesn't decrease over time
- [ ] Flaky tests identified and fixed

---

## Related Documents

- [SPIKE_INTEGRATION_TEST_STABILIZATION.md](../../plans/SPIKE_INTEGRATION_TEST_STABILIZATION.md) - Test isolation strategy
- [TESTING_STRATEGY.md](../TESTING_STRATEGY.md) - Overall testing approach
- [P0PART4_RETROSPECTIVE_IMPLEMENTATION_PLAN.md](../../plans/P0PART4_RETROSPECTIVE_IMPLEMENTATION_PLAN.md) - Retrospective findings

---

**Created**: 2026-03-09
**Status**: Requirements gathering (not ready for implementation)
**Next Review**: After Phase 0 complete, before Phase 1 production deployment
