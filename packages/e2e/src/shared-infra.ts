/**
 * Shared Infrastructure Manager
 *
 * Starts the shared infrastructure (DNS hierarchy, Pebble ACME,
 * registry, fw-ext) once per test suite run. Per-test containers
 * connect to the shared networks via Docker's external network
 * references.
 *
 * The shared infra project name is deterministic (celilo-e2e-shared) so
 * it can be referenced by per-test compose files and cleaned up reliably.
 */

import { execSync } from 'node:child_process';
import { join } from 'node:path';
import { copyFileSync, existsSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { generateSharedInfraYaml, SHARED_PROJECT_NAME, SHARED_NETWORKS } from './docker-compose-generator';
import { ensureRegistryServerBundle } from './registry-bundle';

const SHARED_COMPOSE_FILE = 'docker-compose.shared.yml';
const COMPOSE_TIMEOUT = 120_000;

function run(cmd: string, opts?: { cwd?: string; timeout?: number }): string {
  return execSync(cmd, {
    timeout: opts?.timeout ?? COMPOSE_TIMEOUT,
    encoding: 'utf-8',
    stdio: ['pipe', 'pipe', 'pipe'],
    cwd: opts?.cwd,
  }).trim();
}

let sharedInfraRunning = false;

/**
 * Remove ALL celilo-e2e-* Docker resources by name prefix (#212). Used at
 * start-of-run, where the run-lock guarantees no other session's stack is live.
 * Graceful compose-down of the shared project first (clean network detach),
 * then a force sweep that catches orphans from any prior invocation regardless
 * of compose-project name or the path that created them.
 */
function nukeE2eResources(e2eDir: string): void {
  try {
    run(`docker compose -f ${SHARED_COMPOSE_FILE} -p ${SHARED_PROJECT_NAME} down --volumes --remove-orphans`,
      { cwd: e2eDir, timeout: 30_000 });
  } catch {}
  try {
    const ids = run('docker ps -aq --filter name=celilo-e2e', { timeout: 10_000 });
    if (ids.trim()) run(`docker rm -f ${ids.replace(/\n/g, ' ')}`, { timeout: 60_000 });
  } catch {}
  try {
    const nets = run('docker network ls --format "{{.Name}}"')
      .split('\n')
      .filter((n) => n.startsWith('celilo-e2e'));
    for (const net of nets) {
      try { run(`docker network rm ${net}`, { timeout: 5_000 }); } catch {}
    }
  } catch {}
  try { run('docker network prune -f', { timeout: 10_000 }); } catch {}
  try { run('docker volume prune -f', { timeout: 10_000 }); } catch {}
}

/**
 * Check if the shared infrastructure is already running and healthy.
 *
 * "Healthy" means BOTH:
 *   - At least one celilo-e2e-shared container is running (per
 *     `docker compose ps -q`).
 *   - All expected shared networks exist (a previous aggressive
 *     `docker network prune` or `docker network rm` can remove
 *     networks while leaving containers nominally "up" — those
 *     containers retain the in-kernel network state but compose
 *     can't attach NEW containers to a missing network. Confirmed
 *     bitten 2026-05-06: shared containers were all running but
 *     `celilo-e2e-shared_real-internet` had been pruned, and the
 *     per-test stack failed with "network … declared as external,
 *     but could not be found" when starting per-test services).
 *
 * Source of truth is Docker, never the module-local
 * `sharedInfraRunning` flag in isolation — each test file runs in a
 * fresh bun process so that flag is always `false` at startup. The
 * flag exists only as a within-process cache for redundant calls.
 */
export function isSharedInfraRunning(): boolean {
  try {
    const containers = run(
      `docker compose -f ${SHARED_COMPOSE_FILE} -p ${SHARED_PROJECT_NAME} ps -q`,
      { cwd: getE2eDir() },
    );
    if (containers.trim().length === 0) {
      sharedInfraRunning = false;
      return false;
    }
    const networks = run('docker network ls --format "{{.Name}}"');
    const networkLines = networks.split('\n');
    const haveAll = Object.values(SHARED_NETWORKS).every((n) => networkLines.includes(n));
    if (!haveAll) {
      sharedInfraRunning = false;
      return false;
    }
    sharedInfraRunning = true;
    return true;
  } catch {
    sharedInfraRunning = false;
    return false;
  }
}

function getE2eDir(): string {
  return join(__dirname, '..');
}

/**
 * Start the shared infrastructure. Idempotent — if already running,
 * verifies health and returns immediately.
 */
export async function ensureSharedInfra(): Promise<void> {
  if (isSharedInfraRunning()) {
    // Verify DNS is still healthy
    try {
      const result = run(
        `docker compose -f ${SHARED_COMPOSE_FILE} -p ${SHARED_PROJECT_NAME} exec -T namecheap-dns dig @127.0.0.1 iamtheinternet.org SOA +short +timeout=2`,
        { cwd: getE2eDir(), timeout: 10_000 },
      );
      if (result.trim().length > 0) {
        return; // Shared infra healthy, nothing to do
      }
    } catch {
      // DNS check failed — restart shared infra
      console.log('[progress:start] shared infra DNS check failed, restarting | shared infra restarted');
      await stopSharedInfra();
    }
  }

  const e2eDir = getE2eDir();

  // Start-of-run cleanup. We hold the run-lock here (acquired in the runner /
  // build path before any docker mutation), so NO other session's stack is
  // live — it is safe to remove EVERY celilo-e2e-* resource by name prefix.
  // This self-heals orphans left by a crashed / cross-path / cross-checkout
  // prior run (e.g. a botched-mount container that wedges the next `up`),
  // which the old compose-project-scoped `down` couldn't see (#212).
  console.log('[progress:start] cleaning up stale shared infrastructure | shared infra cleanup complete');
  nukeE2eResources(e2eDir);

  // Refresh the bundled registry-server source so Dockerfile.registry's
  // COPY resolves whether we're in the monorepo (regenerated from the
  // sibling) or installed from npm (already bundled in the tarball).
  ensureRegistryServerBundle(e2eDir);

  // Generate and write compose file
  const yaml = generateSharedInfraYaml();
  writeFileSync(join(e2eDir, SHARED_COMPOSE_FILE), yaml);

  // Seed the live DNS zone files from their templates BEFORE the compose
  // mounts them. config/dns/{iamtheinternet.org,example.net}.zone are
  // gitignored runtime state (scrubDnsZones rewrites them per-test); on a
  // fresh checkout they don't exist yet, and a Docker bind-mount of a missing
  // host path silently creates an empty DIRECTORY — so Knot serves no zone and
  // DNS convergence times out. Seeding here makes the bind-mount targets real
  // files, so shared infra bootstraps from a clean checkout (e.g. CI builder).
  for (const zone of ['iamtheinternet.org', 'example.net']) {
    const tpl = join(e2eDir, 'config', 'dns', 'templates', `${zone}.zone`);
    const live = join(e2eDir, 'config', 'dns', `${zone}.zone`);
    // Remove an empty dir left by a prior bind-mount on a missing path.
    if (existsSync(live) && statSync(live).isDirectory()) {
      rmSync(live, { recursive: true, force: true });
    }
    copyFileSync(tpl, live);
  }

  // Build and start
  console.log('[progress:start] building shared infrastructure images | shared images built');
  run(`docker compose -f ${SHARED_COMPOSE_FILE} -p ${SHARED_PROJECT_NAME} build`,
    { cwd: e2eDir, timeout: 300_000 });

  console.log('[progress:start] starting shared infrastructure | shared infra started');
  run(`docker compose -f ${SHARED_COMPOSE_FILE} -p ${SHARED_PROJECT_NAME} up -d`,
    { cwd: e2eDir, timeout: 120_000 });

  // Wait for DNS convergence — robustly. The old single 60s window with no
  // recovery was an intermittent build-infra failure on the builder (#319:
  // namecheap-dns hadn't served its zone within 60s, and the bare throw gave
  // no clue why). Now: a longer window, RESTART the DNS container if it's
  // stuck (re-triggers the zone load), and DUMP diagnostics before giving up.
  console.log('[progress:start] waiting for DNS convergence | DNS converged');
  const dnsTimeout = 180_000;
  const start = Date.now();
  let lastRestart = start;
  while (Date.now() - start < dnsTimeout) {
    try {
      const result = run(
        `docker compose -f ${SHARED_COMPOSE_FILE} -p ${SHARED_PROJECT_NAME} exec -T namecheap-dns dig @127.0.0.1 iamtheinternet.org SOA +short +timeout=2`,
        { cwd: e2eDir, timeout: 10_000 },
      );
      if (result.trim().length > 0) {
        sharedInfraRunning = true;
        console.log('[progress:done] shared infrastructure ready');
        return;
      }
    } catch {
      // retry
    }
    // Recovery: if ~45s have passed since the last (re)start without
    // converging, the DNS container likely didn't load its zone — restart
    // it to re-trigger the load instead of waiting out the whole window.
    if (Date.now() - lastRestart > 45_000) {
      console.log('[progress:sub] DNS not converged yet — restarting namecheap-dns');
      try {
        run(`docker compose -f ${SHARED_COMPOSE_FILE} -p ${SHARED_PROJECT_NAME} restart namecheap-dns`,
          { cwd: e2eDir, timeout: 30_000 });
      } catch {}
      lastRestart = Date.now();
    }
    await new Promise(r => setTimeout(r, 2000));
  }
  // Diagnostics before failing, so the log shows WHY it didn't converge.
  let psOut = '';
  try {
    psOut = run(`docker compose -f ${SHARED_COMPOSE_FILE} -p ${SHARED_PROJECT_NAME} ps`,
      { cwd: e2eDir, timeout: 10_000 });
  } catch {}
  let dnsLog = '';
  try {
    dnsLog = run(`docker compose -f ${SHARED_COMPOSE_FILE} -p ${SHARED_PROJECT_NAME} logs --tail 40 namecheap-dns`,
      { cwd: e2eDir, timeout: 10_000 });
  } catch {}
  throw new Error(
    `Timeout waiting for shared infrastructure DNS convergence (${dnsTimeout / 1000}s)\n` +
      `--- compose ps ---\n${psOut}\n--- namecheap-dns logs (tail 40) ---\n${dnsLog}`,
  );
}

/**
 * Stop the shared infrastructure. Called once at the end of the test suite.
 */
export async function stopSharedInfra(): Promise<void> {
  console.log('[progress:start] stopping shared infrastructure | shared infra stopped');
  const e2eDir = getE2eDir();
  try {
    run(`docker compose -f ${SHARED_COMPOSE_FILE} -p ${SHARED_PROJECT_NAME} down --volumes --remove-orphans`,
      { cwd: e2eDir, timeout: 60_000 });
  } catch {
    // Best effort
  }
  sharedInfraRunning = false;
}

/**
 * Execute a command in a shared infrastructure container.
 */
export function sharedExec(container: string, cmd: string, timeoutMs = 60_000): { stdout: string; exitCode: number } {
  try {
    const stdout = run(
      `docker compose -f ${SHARED_COMPOSE_FILE} -p ${SHARED_PROJECT_NAME} exec -T ${container} bash -c ${JSON.stringify(cmd)}`,
      { cwd: getE2eDir(), timeout: timeoutMs },
    );
    return { stdout, exitCode: 0 };
  } catch (err: unknown) {
    const e = err as { stdout?: string; status?: number };
    return { stdout: e.stdout?.toString() ?? '', exitCode: e.status ?? 1 };
  }
}
