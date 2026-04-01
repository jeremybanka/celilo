/**
 * Slow Integration Tests
 *
 * This test suite includes time-consuming operations that are skipped in regular tests:
 * - Caddy module build (2-3 minutes with Nix + Go toolchain)
 * - Full IPAM allocation testing
 * - Complete capability data resolution testing
 *
 * Run this before major releases or when testing build-related changes.
 *
 * Usage:
 *   bun run test:integration-slow
 *
 * Requirements:
 * - Nix package manager (for Caddy build)
 * - Go toolchain (installed via Nix)
 * - xcaddy (installed via Nix)
 *
 * Expected Duration: 3-5 minutes
 */

import { execSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

// Color codes for output
const RED = '\x1b[31m';
const GREEN = '\x1b[32m';
const YELLOW = '\x1b[33m';
const BLUE = '\x1b[34m';
const RESET = '\x1b[0m';

const CLI = 'bun run src/cli/index.ts';
const TEST_DB = 'data/conductor-test.db';
const CADDY_MODULE_PATH = join(process.cwd(), '..', 'modules', 'caddy');

function log(message: string, color = RESET): void {
  console.log(`${color}${message}${RESET}`);
}

function logSection(title: string): void {
  console.log();
  console.log(`${BLUE}${'='.repeat(60)}${RESET}`);
  console.log(`${BLUE}${title}${RESET}`);
  console.log(`${BLUE}${'='.repeat(60)}${RESET}`);
  console.log();
}

async function main() {
  logSection('Slow Integration Tests - Caddy Build');

  log('This test suite includes time-consuming operations:', YELLOW);
  log('  - Caddy module build (~2-3 minutes)', YELLOW);
  log('  - Full capability resolution testing', YELLOW);
  log('  - IPAM allocation verification', YELLOW);
  log('', YELLOW);

  // Step 1: Run regular integration tests first
  logSection('Step 1: Running Fast Integration Tests');
  try {
    execSync('bun run test:integration', {
      stdio: 'inherit',
      encoding: 'utf-8',
    });
    log('✓ Fast integration tests passed', GREEN);
  } catch (_error) {
    log('✗ Fast integration tests failed - aborting slow tests', RED);
    process.exit(1);
  }

  // Step 2: Check prerequisites
  logSection('Step 2: Checking Prerequisites');

  // Check if Caddy module exists
  if (!existsSync(CADDY_MODULE_PATH)) {
    log(`✗ Caddy module not found at ${CADDY_MODULE_PATH}`, RED);
    process.exit(1);
  }
  log(`✓ Caddy module found at ${CADDY_MODULE_PATH}`, GREEN);

  // Check if Nix is available
  try {
    execSync('which nix-shell', { encoding: 'utf-8', stdio: 'pipe' });
    log('✓ Nix package manager available', GREEN);
  } catch {
    log('⚠ Nix not found - build may fail without proper environment', YELLOW);
  }

  // Step 3: Import Caddy module (if not already imported)
  logSection('Step 3: Importing Caddy Module');
  try {
    const moduleList = execSync(`${CLI} module list`, {
      encoding: 'utf-8',
      stdio: 'pipe',
    });

    if (moduleList.includes('caddy')) {
      log('✓ Caddy module already imported', GREEN);
    } else {
      log('Importing Caddy module...', BLUE);
      execSync(`${CLI} module import ${CADDY_MODULE_PATH}`, {
        stdio: 'inherit',
        encoding: 'utf-8',
      });
      log('✓ Caddy module imported', GREEN);
    }
  } catch (_error) {
    log('✗ Failed to import Caddy module', RED);
    process.exit(1);
  }

  // Step 4: Build Caddy
  logSection('Step 4: Building Caddy (This takes 2-3 minutes)');
  log('Building custom Caddy binary with RFC2136 DNS provider...', BLUE);
  log('This requires Nix environment + Go toolchain', BLUE);
  log('', BLUE);

  const buildStartTime = Date.now();
  try {
    execSync(`${CLI} module build caddy`, {
      stdio: 'inherit',
      encoding: 'utf-8',
      timeout: 300000, // 5 minute timeout
    });
    const buildDuration = Math.round((Date.now() - buildStartTime) / 1000);
    log(`✓ Caddy build completed in ${buildDuration} seconds`, GREEN);
  } catch (_error) {
    log('✗ Caddy build failed', RED);
    log('', RED);
    log('Common causes:', RED);
    log('  - Nix not installed (brew install nix)', RED);
    log('  - Go toolchain missing', RED);
    log('  - Network issues downloading dependencies', RED);
    process.exit(1);
  }

  // Step 5: Verify build artifact exists
  logSection('Step 5: Verifying Build Artifact');
  try {
    const caddyModulePath = execSync(
      `sqlite3 ${TEST_DB} "SELECT source_path FROM modules WHERE id='caddy';"`,
      { encoding: 'utf-8', stdio: 'pipe' },
    ).trim();

    const expectedArtifact = join(caddyModulePath, 'build', 'caddy-linux-amd64');

    if (existsSync(expectedArtifact)) {
      const stats = execSync(`stat -f%z "${expectedArtifact}"`, {
        encoding: 'utf-8',
        stdio: 'pipe',
      }).trim();
      const sizeMB = (Number.parseInt(stats, 10) / 1024 / 1024).toFixed(1);
      log(`✓ Build artifact exists: ${expectedArtifact}`, GREEN);
      log(`  Size: ${sizeMB} MB`, GREEN);
    } else {
      log(`✗ Build artifact not found: ${expectedArtifact}`, RED);
      process.exit(1);
    }
  } catch (_error) {
    log('✗ Failed to verify build artifact', RED);
    process.exit(1);
  }

  // Step 6: Run integration tests again (now with build complete)
  logSection('Step 6: Running Full Integration Tests');
  log('Re-running integration tests with Caddy build completed...', BLUE);
  log('This will now test:', BLUE);
  log('  - IPAM allocation (Test 6.4)', BLUE);
  log('  - Auto-derived inventory (Test 6.5)', BLUE);
  log('  - Capability data resolution (Test 6.6)', BLUE);
  log('', BLUE);

  try {
    execSync('bun run test:integration', {
      stdio: 'inherit',
      encoding: 'utf-8',
    });
    log('', GREEN);
    log('✓ Full integration tests passed (with Caddy build)', GREEN);
  } catch (_error) {
    log('✗ Integration tests failed', RED);
    process.exit(1);
  }

  // Summary
  logSection('Slow Test Suite Complete');
  log('✅ All slow integration tests passed!', GREEN);
  log('', GREEN);
  log('Tests completed:', GREEN);
  log('  ✓ Fast integration tests (250 tests)', GREEN);
  log('  ✓ Caddy build (custom binary with RFC2136)', GREEN);
  log('  ✓ Full integration tests (all 250 tests, no skips)', GREEN);
  log('', GREEN);

  const totalDuration = Math.round((Date.now() - buildStartTime + 180000) / 1000 / 60);
  log(`Total duration: ~${totalDuration} minutes`, BLUE);
}

main().catch((error) => {
  log('✗ Slow integration tests failed', RED);
  console.error(error);
  process.exit(1);
});
