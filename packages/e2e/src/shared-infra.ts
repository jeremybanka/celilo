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

  // Clean up any stale shared infra resources
  console.log('[progress:start] cleaning up stale shared infrastructure | shared infra cleanup complete');
  try {
    run(`docker compose -f ${SHARED_COMPOSE_FILE} -p ${SHARED_PROJECT_NAME} down --volumes --remove-orphans`,
      { cwd: e2eDir, timeout: 30_000 });
  } catch {}

  // Also clean up any per-test projects that reference our networks
  try {
    const networks = run('docker network ls --format "{{.Name}}"')
      .split('\n')
      .filter(n => n.startsWith('celilo-e2e-') && !n.startsWith(`${SHARED_PROJECT_NAME}_`));
    if (networks.length > 0) {
      const projects = [...new Set(networks.map(n => n.replace(/_[^_]+$/, '')))];
      for (const project of projects) {
        try { run(`docker compose -p ${project} down --volumes --remove-orphans`, { timeout: 30_000 }); } catch {}
      }
    }
  } catch {}

  try { run('docker network prune -f', { timeout: 10_000 }); } catch {}
  try { run('docker volume prune -f', { timeout: 10_000 }); } catch {}

  // Force-remove any leftover networks by name
  try {
    const staleNets = run('docker network ls --format "{{.Name}}"')
      .split('\n')
      .filter(n => n.startsWith('celilo-e2e'));
    for (const net of staleNets) {
      try { run(`docker network rm ${net}`, { timeout: 5_000 }); } catch {}
    }
  } catch {}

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

  // Wait for DNS convergence
  console.log('[progress:start] waiting for DNS convergence | DNS converged');
  const start = Date.now();
  const timeout = 60_000;
  while (Date.now() - start < timeout) {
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
    await new Promise(r => setTimeout(r, 2000));
  }
  throw new Error('Timeout waiting for shared infrastructure DNS convergence');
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
