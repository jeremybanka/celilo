#!/usr/bin/env bun
/**
 * Pack the @celilo/* workspace packages that install.sh resolves through
 * the e2e npm-registry simulator.
 *
 * install.sh runs:
 *   bun add -g @celilo/cli @celilo/event-bus @celilo/e2e
 *
 * Their transitive @celilo/* dependency closure is:
 *   @celilo/cli         → @celilo/capabilities, @celilo/cli-display, @celilo/event-bus
 *   @celilo/event-bus   → (none)
 *   @celilo/e2e         → @celilo/cli-display, @celilo/event-bus
 *   @celilo/capabilities → (none)
 *   @celilo/cli-display → (none)
 *
 * So 5 workspace packages need to land in the simulator. We rely on
 * `bun pm pack` to rewrite `workspace:^` deps to concrete versions, so
 * the published tarballs resolve cleanly without real npm.
 *
 * Output directory is typically `packages/e2e/.npm-registry-cache/` —
 * staged into the npm-registry-sim Docker image at build time.
 *
 * Usage:
 *   bun run packages/e2e/scripts/pack-celilo-packages.ts [--dest=<dir>]
 */

import { execSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';

const REPO_ROOT = join(import.meta.dir, '..', '..', '..');

/**
 * Workspace packages that install.sh's transitive @celilo/* closure depends
 * on. Hardcoded by name → relative path so a typo in package.json or a future
 * rename gets caught at build time rather than at test time. If a new
 * @celilo/* workspace package becomes a runtime dep of cli/event-bus/e2e,
 * add it here.
 */
const PACKAGES_TO_PACK = [
  { name: '@celilo/cli', path: 'apps/celilo' },
  { name: '@celilo/capabilities', path: 'packages/capabilities' },
  { name: '@celilo/cli-display', path: 'packages/cli-display' },
  { name: '@celilo/e2e', path: 'packages/e2e' },
  { name: '@celilo/event-bus', path: 'packages/event-bus' },
] as const;

interface CliArgs {
  destination: string;
}

function parseArgs(): CliArgs {
  const defaultDest = join(REPO_ROOT, 'packages', 'e2e', '.npm-registry-cache');
  let destination = defaultDest;
  for (const arg of process.argv.slice(2)) {
    if (arg.startsWith('--dest=')) {
      destination = arg.slice('--dest='.length);
    } else if (arg === '-h' || arg === '--help') {
      console.log('Usage: bun run pack-celilo-packages.ts [--dest=<dir>]');
      process.exit(0);
    }
  }
  return { destination };
}

function pack(pkgPath: string, destination: string): string {
  const fullPath = join(REPO_ROOT, pkgPath);
  if (!existsSync(join(fullPath, 'package.json'))) {
    throw new Error(`No package.json in ${fullPath}`);
  }
  // Capture filenames before/after so we can identify the tarball this
  // pack call produced even when the destination already contains tarballs
  // from earlier packages in the loop.
  const before = new Set(readdirSync(destination).filter((f) => f.endsWith('.tgz')));
  execSync(`bun pm pack --destination=${destination}`, {
    cwd: fullPath,
    stdio: 'inherit',
  });
  const after = readdirSync(destination).filter((f) => f.endsWith('.tgz'));
  const produced = after.filter((f) => !before.has(f));
  if (produced.length !== 1) {
    throw new Error(
      `Expected exactly one new tarball from packing ${pkgPath}, got ${produced.length}: ${produced.join(', ')}`,
    );
  }
  return produced[0];
}

function workspaceVersion(pkgPath: string): string {
  const json = JSON.parse(readFileSync(join(REPO_ROOT, pkgPath, 'package.json'), 'utf-8')) as {
    version: string;
  };
  return json.version;
}

function main(): void {
  const { destination } = parseArgs();

  // Always start from a clean directory so stale tarballs from a prior
  // run (different versions, removed packages) can't leak into the image.
  rmSync(destination, { recursive: true, force: true });
  mkdirSync(destination, { recursive: true });

  console.log(`Packing @celilo/* packages → ${destination}`);
  console.log('');

  const results: Array<{ name: string; version: string; tarball: string }> = [];
  for (const { name, path } of PACKAGES_TO_PACK) {
    const version = workspaceVersion(path);
    console.log(`▸ ${name}@${version}  (${path})`);
    const tarball = pack(path, destination);
    results.push({ name, version, tarball });
    console.log(`  → ${tarball}`);
    console.log('');
  }

  console.log(`✓ Packed ${results.length} package(s) to ${destination}`);
}

if (import.meta.main) {
  main();
}
