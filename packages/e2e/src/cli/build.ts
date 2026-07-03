/**
 * cele2e build — build Docker images and package .netapp modules.
 *
 * Steps:
 *   1. Stage simulator inputs (website-sim static dist; npm-registry-sim
 *      @celilo/* tarballs). These COPY into the simulator images at
 *      docker build time, so they must be on disk first.
 *   2. Package each specified module directory as a .netapp file
 *   3. Build all Docker images from the @celilo/e2e docker/ directory
 *   4. Tag celilo-e2e/management as :vanilla — preserves the unbaked
 *      starting point for the install-sh regression test.
 *   5. Bake celilo into celilo-e2e/management:latest by running install.sh
 *      against the simulated celilo.computer / npm registry, then
 *      `docker commit`. The default management image every test uses is
 *      thus the actual install.sh outcome — drift in install.sh, the
 *      website static dist, or any @celilo/* workspace package fails
 *      build-infra loudly with the script's own output.
 *   6. Optionally save images to tarball (--save)
 */

import { execSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { ensureRegistryServerBundle } from '../registry-bundle';
import { stageAptRepo } from '../../scripts/stage-apt-repo';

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
const yellow = '\x1b[33m';
const reset = '\x1b[0m';

interface BuildOptions {
  pkgDir: string;
  moduleDirs: string[];
  save: boolean;
  skipModules: boolean;
}

/**
 * Stage two build-time inputs that the celilo-website-sim and
 * npm-registry-sim images COPY at docker-build time:
 *
 *   .celilo-website-cache/   ← modules/celilo-website/site/dist/
 *   .npm-registry-cache/     ← bun pm pack of each @celilo/* workspace pkg
 *
 * Both are .gitignored — they're build outputs, not source. Without
 * this step, Dockerfile.celilo-website-sim and Dockerfile.npm-registry-sim
 * fail at COPY (or worse, ship stale tarballs that don't match the
 * current workspace versions, which is what the version-mismatch
 * regression on 2026-05-06 caught).
 *
 * Pure no-op when the workspace doesn't have either cache target —
 * keeps build-infra working in npm-installed @celilo/e2e, where these
 * staging dirs aren't relevant.
 */
function stageSimulatorInputs(pkgDir: string): void {
  // Try CWD first — when cele2e is installed globally, `pkgDir` is
  // somewhere like `~/.bun/install/global/node_modules/@celilo/e2e`,
  // which doesn't have a `modules/` sibling. Walking up from CWD
  // finds the user's actual monorepo. Falls back to `pkgDir` for the
  // in-monorepo dev case (cele2e symlinked or run via `bun run`).
  // Mirrors the same CWD-then-pkgDir pattern used for module
  // discovery further down.
  const repoRoot = findMonorepoRoot(process.cwd()) ?? findMonorepoRoot(pkgDir);
  if (!repoRoot) return;

  const websiteSrc = join(repoRoot, 'modules', 'celilo-website', 'site');
  const websiteCache = join(pkgDir, '.celilo-website-cache');
  const npmCache = join(pkgDir, '.npm-registry-cache');
  const packScript = join(pkgDir, 'scripts', 'pack-celilo-packages.ts');

  // Skip silently if neither dir exists — we're in an npm-installed
  // @celilo/e2e (no `modules/` source) or in a partial checkout.
  if (!existsSync(websiteSrc) && !existsSync(packScript)) return;

  console.log(`${bold}Staging simulator inputs...${reset}\n`);

  // (a) Build the celilo-website static site and stage its dist/.
  if (existsSync(websiteSrc)) {
    process.stdout.write(`  ${'celilo-website (build)'.padEnd(28)} `);
    const t0 = Date.now();
    let result = spawnSync('bun', ['install'], { cwd: websiteSrc, stdio: 'pipe' });
    if (result.status !== 0) {
      console.log(`${red}✗${reset}`);
      console.error(result.stderr?.toString());
      process.exit(1);
    }
    result = spawnSync('bun', ['run', 'build'], { cwd: websiteSrc, stdio: 'pipe' });
    if (result.status !== 0) {
      console.log(`${red}✗${reset}`);
      console.error(result.stderr?.toString());
      process.exit(1);
    }
    console.log(`${green}✔${reset}  ${dim}${Math.round((Date.now() - t0) / 1000)}s${reset}`);

    process.stdout.write(`  ${'celilo-website (stage)'.padEnd(28)} `);
    rmSync(websiteCache, { recursive: true, force: true });
    mkdirSync(websiteCache, { recursive: true });
    cpSync(join(websiteSrc, 'dist'), websiteCache, { recursive: true });
    console.log(`${green}✔${reset}`);
  }

  // (b) Pack the @celilo/* workspace packages so they ship in
  // npm-registry-sim. Tarball versions match current workspace
  // package.json — re-runs every build-infra to stay fresh.
  if (existsSync(packScript)) {
    process.stdout.write(`  ${'npm-registry (pack)'.padEnd(28)} `);
    const t0 = Date.now();
    const result = spawnSync('bun', ['run', packScript], {
      cwd: repoRoot,
      stdio: 'pipe',
    });
    if (result.status !== 0) {
      console.log(`${red}✗${reset}`);
      console.error(result.stderr?.toString());
      process.exit(1);
    }
    const tarballCount = existsSync(npmCache)
      ? readdirSync(npmCache).filter((f) => f.endsWith('.tgz')).length
      : 0;
    console.log(
      `${green}✔${reset}  ${dim}${Math.round((Date.now() - t0) / 1000)}s, ${tarballCount} tarball(s)${reset}`,
    );
  }

  // (c) Build + stage the celilo/celilo-bootstrap .debs for apt-repo-sim.
  // Graceful no-op when packaging/ or nfpm is absent (npm-installed e2e).
  // Dockerfile.apt-repo-sim COPYs the staged .apt-repo-cache/pool at build
  // time, so this must run before buildDockerImages().
  stageAptRepo(repoRoot, pkgDir);

  console.log('');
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

/**
 * Consumer (npm-installed) staging: fetch standard-module .netapps from the
 * public celilo registry into `netappsDir`. In the monorepo we package these
 * from source (packageNetapp); an npm consumer has no `modules/` source, so
 * getRegistryVolumes() binds `./netapps` into the sim registry and we fill it
 * here at build-infra time (which has network — the test RUN stays hermetic
 * against the local sim). No version-pinning: the capability system governs
 * compatibility at import time (validateCapabilityAccess), surfacing a
 * mismatch as an actionable import error rather than a brittle lockfile.
 */
export async function stageNetappsFromRegistry(netappsDir: string): Promise<void> {
  const base = (process.env.CELILO_REGISTRY_URL ?? 'https://celilo.computer/registry').replace(
    /\/+$/,
    '',
  );
  console.log(`${bold}Fetching standard-module netapps from registry...${reset}`);
  console.log(`  ${dim}${base}${reset}\n`);

  // ponytail: single page (per_page=100). Paginate if >100 modules ever ship.
  const listUrl = `${base}/api/v1/modules?per_page=100`;
  const listResp = await fetch(listUrl, { signal: AbortSignal.timeout(30_000) });
  if (!listResp.ok) {
    console.error(`${red}Registry list failed: HTTP ${listResp.status} ${listUrl}${reset}`);
    process.exit(1);
  }
  const { modules } = (await listResp.json()) as {
    modules: Array<{ name: string; max_version: string }>;
  };
  if (!modules || modules.length === 0) {
    console.error(`${red}Registry returned no modules — nothing to stage${reset}`);
    process.exit(1);
  }

  for (const { name, max_version } of modules) {
    process.stdout.write(`  ${name.padEnd(20)} `);
    const t0 = Date.now();
    const dlUrl = `${base}/api/v1/modules/${encodeURIComponent(name)}/${encodeURIComponent(max_version)}/download`;
    const resp = await fetch(dlUrl, { signal: AbortSignal.timeout(60_000) });
    if (!resp.ok) {
      console.log(`${red}✗${reset}`);
      console.error(`${red}  download failed: HTTP ${resp.status} ${dlUrl}${reset}`);
      process.exit(1);
    }
    const bytes = new Uint8Array(await resp.arrayBuffer());
    writeFileSync(join(netappsDir, `${name}.netapp`), bytes);
    console.log(
      `${green}✔${reset}  ${dim}${max_version}  ${Math.round((Date.now() - t0) / 1000)}s  ${(bytes.length / 1024).toFixed(0)}KB${reset}`,
    );
  }
  console.log('');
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
    const result = spawnSync('docker', ['build', '-t', tag, '-f', join(dockerDir, file), context], {
      cwd: pkgDir,
      stdio: 'pipe',
    });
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

/**
 * Tag the just-built management image as `:vanilla` before the bake step
 * rewrites `:latest`. The `:vanilla` tag stays addressable so the
 * install-sh regression test (e2e/tests/install-sh.test.ts) can still
 * exercise an unbaked starting point.
 */
function tagVanillaManagement(): void {
  process.stdout.write(`  ${'management:vanilla (tag)'.padEnd(28)} `);
  const result = spawnSync(
    'docker',
    ['tag', 'celilo-e2e/management', 'celilo-e2e/management:vanilla'],
    { stdio: 'pipe' },
  );
  if (result.status !== 0) {
    console.log(`${red}✗${reset}`);
    console.error(result.stderr?.toString());
    process.exit(1);
  }
  console.log(`${green}✔${reset}`);
}

/**
 * Run the install.sh-via-vanilla-management bake step, producing the
 * post-install-sh `celilo-e2e/management:latest` image. Delegates to the
 * `bin/e2e-bake-management` orchestrator (which uses the @celilo/e2e
 * `network()` builder to spin up shared infra + minimal per-test stack,
 * runs install.sh inside vanilla management, verifies celilo --version,
 * installs the source-mount shim, and `docker commit`s).
 *
 * Failure here means install.sh is broken — by design, this fails
 * build-infra so the operator can't accidentally proceed with a
 * non-functional default management image.
 */
function bakeManagement(pkgDir: string): void {
  const bakeScript = join(pkgDir, 'bin', 'e2e-bake-management');
  if (!existsSync(bakeScript)) {
    console.error(
      `${red}Bake script missing: ${bakeScript}${reset}\n` +
        `${dim}This is required to produce celilo-e2e/management:latest.${reset}`,
    );
    process.exit(1);
  }

  console.log(`${bold}Baking celilo into management:latest via install.sh...${reset}\n`);
  const start = Date.now();
  const result = spawnSync('bun', ['run', bakeScript], { stdio: 'inherit' });
  const elapsed = Math.round((Date.now() - start) / 1000);

  if (result.status !== 0) {
    console.error(`\n${red}Bake step failed after ${elapsed}s${reset}`);
    console.error(
      `${dim}Likely causes: install.sh regressed, npm-registry-sim doesn't have the expected @celilo/* tarballs, or celilo-website-sim isn't serving install.sh. Run \`cele2e run install-sh\` for a focused reproducer with cleaner output.${reset}`,
    );
    process.exit(1);
  }

  console.log(`\n${green}Baked in ${elapsed}s${reset}\n`);
}

/**
 * Pre-seed heavy application images (authentik server, postgres, redis) into
 * the app-zone preload cache. Without this the `docker-image-cache` is empty on
 * a fresh checkout / the builder, so every app-module deploy pulls GB through
 * the simulated internet — slow enough to time the authentik deploy out
 * (exit 124) and take down forgejo-deploy + full-stack-pipeline (ISS-0154).
 * Best-effort: `e2e-cache-images` is per-image resilient and the preload
 * service skips a missing tarball, so a transient registry hiccup degrades to a
 * slow pull rather than failing build-infra.
 */
function cacheAppImages(pkgDir: string): void {
  const cacheScript = join(pkgDir, 'bin', 'e2e-cache-images');
  if (!existsSync(cacheScript)) return;

  console.log(`${bold}Pre-seeding app-zone image cache...${reset}\n`);
  const result = spawnSync('bash', [cacheScript], { stdio: 'inherit' });
  if (result.status !== 0) {
    console.error(
      `${yellow}⚠ image cache step failed — app-zone deploys may pull over the sim${reset}`,
    );
  }
  console.log('');
}

function saveImages(pkgDir: string): void {
  const cacheDir = join(pkgDir, '.docker-cache');
  mkdirSync(cacheDir, { recursive: true });
  const tarball = join(cacheDir, 'celilo-e2e-images.tar');

  console.log(`\n${bold}Saving images to tarball...${reset}`);

  const images = execSync(
    'docker images --filter "reference=celilo-e2e/*" --format "{{.Repository}}:{{.Tag}}"',
  )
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
  console.log('\nTo restore after colima restart:\n  cele2e load');
}

export async function runBuild(options: BuildOptions): Promise<void> {
  const { pkgDir, moduleDirs, save, skipModules } = options;
  const netappsDir = join(pkgDir, 'netapps');
  mkdirSync(netappsDir, { recursive: true });

  // Stage simulator inputs first — Dockerfiles for celilo-website-sim
  // and npm-registry-sim COPY from the staged dirs at docker-build time,
  // so they have to exist (and reflect current workspace state) before
  // buildDockerImages() runs.
  stageSimulatorInputs(pkgDir);

  if (!skipModules) {
    // Explicit dirs take precedence; fall back to auto-discovering all
    // modules. Try CWD first so a globally-installed cele2e finds the
    // user's monorepo (the package's own dir is in
    // ~/.bun/install/global/... and won't have a `modules/` sibling).
    // Fall back to the package dir for the in-monorepo dev case.
    const dirs =
      moduleDirs.length > 0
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
    } else {
      // npm consumer: no `modules/` source to package from — fetch the
      // standard-module netapps from the registry so the sim registry
      // (which binds ./netapps) has something to serve. Consumers need
      // zero vendored module binaries.
      await stageNetappsFromRegistry(netappsDir);
    }
  }

  console.log(`${bold}Building E2E Docker images...${reset}\n`);
  buildDockerImages(pkgDir);

  // After docker build, the management image at celilo-e2e/management
  // is vanilla (bun + unzip + bunfig, no celilo). Tag it as :vanilla
  // before bake rewrites :latest, so the install-sh regression test
  // still has an unbaked starting point.
  tagVanillaManagement();
  console.log('');

  // Bake celilo into :latest by running install.sh through the
  // simulated celilo.computer / npm registry. This is what makes the
  // default management image every test uses an actual product of
  // install.sh, rather than a parallel `bun add -g` pinning.
  bakeManagement(pkgDir);

  // Pre-seed heavy app images so app-zone deploys load them from the cache
  // instead of pulling GB through the sim (ISS-0154).
  cacheAppImages(pkgDir);

  if (save) {
    saveImages(pkgDir);
  }
}
