/**
 * cele2e build — build Docker images and package .netapp modules.
 *
 * Steps:
 *   1. Package each specified module directory as a .netapp file
 *   2. Build all Docker images from the @celilo/e2e docker/ directory
 *   3. Optionally save images to tarball (--save)
 */

import { execSync, spawnSync } from 'node:child_process';
import { existsSync, readdirSync, mkdirSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { ensureRegistryServerBundle } from '../registry-bundle';

/** Walk up from pkgDir to find the monorepo root (contains a `modules/` dir). */
function findMonorepoRoot(pkgDir: string): string | null {
  let dir = pkgDir;
  for (let i = 0; i < 10; i++) {
    if (existsSync(join(dir, 'modules'))) return dir;
    const parent = resolve(dir, '..');
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

/** Return paths to all modules that have a manifest.yml. */
function discoverModuleDirs(repoRoot: string): string[] {
  const modulesDir = join(repoRoot, 'modules');
  return readdirSync(modulesDir)
    .map((name) => join(modulesDir, name))
    .filter((dir) => existsSync(join(dir, 'manifest.yml')));
}

const bold = '\x1b[1m';
const dim = '\x1b[2m';
const green = '\x1b[32m';
const red = '\x1b[31m';
const reset = '\x1b[0m';

interface BuildOptions {
  pkgDir: string;
  moduleDirs: string[];
  save: boolean;
  skipModules: boolean;
}

function packageNetapp(moduleDir: string, netappsDir: string): void {
  const absDir = resolve(moduleDir);
  if (!existsSync(absDir)) {
    console.error(`  ${red}skip${reset}  ${moduleDir}  ${dim}(not found)${reset}`);
    return;
  }

  const name = basename(absDir);
  const out = join(netappsDir, `${name}.netapp`);

  process.stdout.write(`  ${String(name).padEnd(20)} `);
  const start = Date.now();

  // Find celilo CLI by locating the monorepo root from the module's directory.
  const repoRoot = findMonorepoRoot(absDir);
  const celiloWrapper = repoRoot ? join(repoRoot, 'celilo') : null;
  const celiloTs = repoRoot ? join(repoRoot, 'apps/celilo/src/cli/index.ts') : null;

  let result: ReturnType<typeof spawnSync>;
  if (celiloWrapper && existsSync(celiloWrapper)) {
    result = spawnSync(celiloWrapper, ['package', absDir, '--output', out], { stdio: 'pipe' });
  } else if (celiloTs && existsSync(celiloTs)) {
    result = spawnSync('bun', ['run', celiloTs, 'package', absDir, '--output', out], {
      stdio: 'pipe',
    });
  } else {
    console.error(`  ${red}skip${reset}  ${name}  ${dim}(celilo CLI not found)${reset}`);
    return;
  }

  const elapsed = Math.round((Date.now() - start) / 1000);
  if (result.status !== 0) {
    console.log(`${red}✗${reset}  ${dim}${result.stderr?.toString().trim()}${reset}`);
    return;
  }

  const size = (() => {
    try {
      return execSync(`du -h "${out}"`).toString().split('\t')[0];
    } catch {
      return '?';
    }
  })();

  console.log(`${green}✔${reset}  ${dim}${elapsed}s  ${size}${reset}`);
}

function buildDockerImages(pkgDir: string): void {
  // Refresh the bundled registry-server source before docker build —
  // Dockerfile.registry copies from <pkgDir>/registry-server, which is
  // .gitignored and recreated from the canonical source each build.
  ensureRegistryServerBundle(pkgDir);

  const dockerDir = join(pkgDir, 'docker');
  if (!existsSync(dockerDir)) {
    console.error(`${red}Docker directory not found: ${dockerDir}${reset}`);
    process.exit(1);
  }

  const dockerfiles = readdirSync(dockerDir)
    .filter((f) => f.startsWith('Dockerfile.'))
    .sort();

  if (dockerfiles.length === 0) {
    console.log(`${dim}No Dockerfiles found in ${dockerDir}${reset}`);
    return;
  }

  const total = dockerfiles.length;
  const buildStart = Date.now();

  // Per-Dockerfile build-context overrides. Default context is the e2e
  // package root. Dockerfile.registry uses the same default — the
  // registry-server source is bundled inside the package (see
  // ensureRegistryServerBundle above) so Dockerfile.registry's
  // `COPY registry-server/...` resolves to <pkgDir>/registry-server/
  // both in the monorepo (regenerated from sibling) and when
  // npm-installed (shipped in tarball via the package's `files:` list).
  const contextOverrides: Record<string, string> = {};

  for (let i = 0; i < total; i++) {
    const file = dockerfiles[i];
    const name = file.replace('Dockerfile.', '');
    const tag = `celilo-e2e/${name}`;
    const context = contextOverrides[file] ?? '.';

    process.stdout.write(`  [${i + 1}/${total}] ${String(name).padEnd(25)} `);

    const start = Date.now();
    const result = spawnSync(
      'docker',
      ['build', '-t', tag, '-f', join(dockerDir, file), context],
      { cwd: pkgDir, stdio: 'pipe' },
    );
    const elapsed = Math.round((Date.now() - start) / 1000);

    if (result.status !== 0) {
      console.log(`${red}✗${reset}  ${dim}${elapsed}s${reset}`);
      console.error(result.stderr?.toString());
      process.exit(1);
    }

    console.log(`${green}✔${reset}  ${dim}${elapsed}s${reset}`);
  }

  const totalElapsed = Math.round((Date.now() - buildStart) / 1000);
  console.log(`\n${green}All ${total} images built in ${totalElapsed}s${reset}`);
}

function saveImages(pkgDir: string): void {
  const cacheDir = join(pkgDir, '.docker-cache');
  mkdirSync(cacheDir, { recursive: true });
  const tarball = join(cacheDir, 'celilo-e2e-images.tar');

  console.log(`\n${bold}Saving images to tarball...${reset}`);

  const images = execSync('docker images --filter "reference=celilo-e2e/*" --format "{{.Repository}}:{{.Tag}}"')
    .toString()
    .trim()
    .split('\n')
    .filter(Boolean)
    .sort();

  if (images.length === 0) {
    console.error(`${red}No celilo-e2e/* images found to save${reset}`);
    return;
  }

  const result = spawnSync('docker', ['save', ...images, '-o', tarball], { stdio: 'inherit' });
  if (result.status !== 0) process.exit(1);

  const size = (() => {
    try {
      return execSync(`du -h "${tarball}"`).toString().split('\t')[0];
    } catch {
      return '?';
    }
  })();

  console.log(`${green}Saved to ${tarball} (${size})${reset}`);
  console.log(`\nTo restore after colima restart:\n  cele2e load`);
}

export function runBuild(options: BuildOptions): void {
  const { pkgDir, moduleDirs, save, skipModules } = options;
  const netappsDir = join(pkgDir, 'netapps');
  mkdirSync(netappsDir, { recursive: true });

  if (!skipModules) {
    // Explicit dirs take precedence; fall back to auto-discovering all
    // modules. Try CWD first so a globally-installed cele2e finds the
    // user's monorepo (the package's own dir is in
    // ~/.bun/install/global/... and won't have a `modules/` sibling).
    // Fall back to the package dir for the in-monorepo dev case.
    const dirs = moduleDirs.length > 0
      ? moduleDirs
      : (() => {
          const root = findMonorepoRoot(process.cwd()) ?? findMonorepoRoot(pkgDir);
          return root ? discoverModuleDirs(root) : [];
        })();

    if (dirs.length > 0) {
      console.log(`${bold}Packaging modules...${reset}\n`);
      for (const dir of dirs) {
        packageNetapp(dir, netappsDir);
      }
      console.log('');
    }
  }

  console.log(`${bold}Building E2E Docker images...${reset}\n`);
  buildDockerImages(pkgDir);

  if (save) {
    saveImages(pkgDir);
  }
}
