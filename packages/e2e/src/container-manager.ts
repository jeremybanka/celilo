import { type ExecSyncOptions, execSync, spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { startBrowser } from './browser';
import { MIN_CLI_VERSION, checkCliVersion } from './cli-version-contract';
import {
  SHARED_PROJECT_NAME,
  firewallZoneLegs,
  generateTestComposeYaml,
  getAllMachines,
} from './docker-compose-generator';
import { explainBuildFailure } from './doctor';
import { type ModuleHost, parseModuleHost } from './module-host';
import { ensureSharedInfra } from './shared-infra';
import { SIMULATOR_IPS } from './simulator-ips';
import { startSocksProxy } from './socks-proxy';
import type {
  BrowserHandle,
  BrowserOptions,
  ExecResult,
  NetworkConfig,
  NetworkHandle,
  ProxyOptions,
  SocksProxyHandle,
  TopologyPreset,
} from './types';
import {
  CeliloCommandError,
  ZONE_GATEWAYS,
  ZONE_SUBNETS,
  greenwaveRouterIp,
  internalNatIp,
} from './types';

/** Package root — where docker/, config/, simulators/ live */
const PACKAGE_ROOT = join(__dirname, '..');

/**
 * Find the Celilo project root by walking up from the package directory.
 * Looks for apps/celilo/ as the marker.
 */
/**
 * Try to find the Celilo project root.
 *
 * Resolution order:
 * 1. CELILO_E2E_INFRA_ROOT env var — explicit path (dev) or empty string
 *    (force published mode). Empty string means "do not mount source".
 * 2. Walk up from the package directory looking for apps/celilo/. Works
 *    automatically when @celilo/e2e is used directly inside the infra repo.
 * 3. undefined — falls back to the baked-in npm package inside Docker.
 */
function findCeliloRoot(): string | undefined {
  const envRoot = process.env.CELILO_E2E_INFRA_ROOT;
  if (envRoot !== undefined) {
    return envRoot === '' ? undefined : envRoot;
  }

  let dir = PACKAGE_ROOT;
  for (let i = 0; i < 10; i++) {
    if (existsSync(join(dir, 'apps', 'celilo'))) {
      return dir;
    }
    const parent = resolve(dir, '..');
    if (parent === dir) break;
    dir = parent;
  }
  return undefined;
}

const COMPOSE_TIMEOUT = 120_000;

// Track active project names so process-level cleanup can tear them down.
const activeProjects: Set<string> = new Set();

/**
 * Process-level cleanup: tear down any active e2e resources when the
 * process exits — whether from a clean exit, SIGTERM, SIGINT, or an
 * unhandled error. This catches the case where a test times out and
 * afterAll doesn't run.
 *
 * NOTE: only tears down per-test projects. Shared infra is managed
 * separately (by the test runner or explicit stopSharedInfra call).
 *
 * MUST stay fully synchronous: it runs from an `exit` handler, where the
 * event loop is already closed and any async work is silently dropped.
 */
/**
 * The commands that remove a per-test project WITHOUT needing its compose file.
 * Pure (Rule 10.1) so the no-compose-dependency property is testable.
 *
 * `docker compose -p <project> down` — what this used to run — resolves the
 * project from a compose file in the CURRENT DIRECTORY. An exit handler has no
 * reliable cwd, so compose exited "no configuration file provided", the error
 * was swallowed by the surrounding catch, and nothing was removed. The handler
 * fired correctly and tore down nothing.
 *
 * Removing by name needs only the project name, which we already have.
 * Per-test projects are `celilo-e2e-<timestamp>`; the shared project is
 * `celilo-e2e-shared`, which contains no timestamp and so is never matched —
 * shared infra stays up, as it must.
 */
export function projectTeardownCommands(project: string): {
  listContainers: string;
  listNetworks: string;
  listVolumes: string;
} {
  return {
    listContainers: `docker ps -aq --filter name=${project}`,
    listNetworks: `docker network ls --format {{.Name}} --filter name=${project}`,
    // Volumes were missing here, and the compose path that would have removed
    // them (`down --volumes`) is the same best-effort call that silently does
    // nothing without a resolvable compose file. So every run leaked its
    // volumes: 58 `celilo-e2e-<ts>_ssh-keys` volumes were found on the builder,
    // the oldest months old. Nothing breaks from a leaked volume the way a
    // leaked network breaks routing — it just accumulates unbounded, and the
    // pile is the evidence that teardown has not been running.
    listVolumes: `docker volume ls -q --filter name=${project}`,
  };
}

/** Force-remove a project's containers, networks and volumes by name. Never throws. */
function forceRemoveProject(project: string): void {
  const cmds = projectTeardownCommands(project);
  try {
    const ids = execSync(cmds.listContainers, { timeout: 15_000, stdio: 'pipe' })
      .toString()
      .split('\n')
      .filter(Boolean);
    if (ids.length > 0) {
      execSync(`docker rm -f ${ids.join(' ')}`, { timeout: 30_000, stdio: 'pipe' });
    }
  } catch {}
  try {
    const nets = execSync(cmds.listNetworks, { timeout: 15_000, stdio: 'pipe' })
      .toString()
      .split('\n')
      .filter(Boolean);
    for (const net of nets) {
      try {
        execSync(`docker network rm ${net}`, { timeout: 10_000, stdio: 'pipe' });
      } catch {}
    }
  } catch {}
  // Volumes last: a volume still attached to a container cannot be removed, so
  // this must follow the container sweep above.
  try {
    const vols = execSync(cmds.listVolumes, { timeout: 15_000, stdio: 'pipe' })
      .toString()
      .split('\n')
      .filter(Boolean);
    for (const vol of vols) {
      try {
        execSync(`docker volume rm ${vol}`, { timeout: 10_000, stdio: 'pipe' });
      } catch {}
    }
  } catch {}
}

function cleanupOnExit() {
  // `--keep` / `--reuse` mean the operator wants the stack to survive for
  // debugging — and they want it MOST after a failure, which is exactly the
  // path this handler covers. Tearing down here would delete the evidence.
  if (process.env.CELILO_E2E_KEEP === '1' || process.env.CELILO_E2E_REUSE === '1') return;

  for (const project of activeProjects) {
    // Compose first when it can work — it also drops volumes and orphans — but
    // it is best-effort, so never rely on it having done anything.
    try {
      execSync(`docker compose -f ${COMPOSE_FILE} -p ${project} down --volumes --remove-orphans`, {
        cwd: PACKAGE_ROOT,
        timeout: 30_000,
        stdio: 'pipe',
      });
    } catch {}
    // Authoritative: needs no compose file, no cwd, no working directory state.
    forceRemoveProject(project);
  }
  activeProjects.clear();
  try {
    execSync('docker network prune -f', { timeout: 10_000, stdio: 'pipe' });
  } catch {}
}

process.on('SIGTERM', () => {
  cleanupOnExit();
  process.exit(1);
});
process.on('SIGINT', () => {
  cleanupOnExit();
  process.exit(1);
});
// `exit`, NOT `beforeExit`: the runner always terminates via `process.exit()`
// (runner.ts ends with `process.exit(failed > 0 ? 1 : 0)`), and `beforeExit`
// does not fire for an explicit exit — nor after an uncaught throw. So on the
// FAILURE path, where the test never reaches `handle.stop()`, teardown was
// never running and the per-test networks leaked.
//
// That leak used not to be confined to the run that caused it. The sim's
// networks were numbered exactly like a real celilo fleet's zones, so on a host
// that lives in those subnets — celilo's own forgejo-builder does — a leaked
// bridge left a DUPLICATE route for a production prefix, and
// traffic from any later container to the real host at that address was routed
// into the dead simulated network and blackholed. That took out three
// consecutive release runs, each dying in `git fetch` after a ~132s connect
// timeout, long after the e2e run that stranded the network had ended.
//
// The sim now lives in SIM_PRIVATE_SUPERNET (#539), so a leak can no longer
// collide with a fleet address — but a leak is still a leak. The start-of-run
// prefix sweep stays as the crash-recovery backstop (it is the only thing that
// can clean up after SIGKILL); this makes the common case clean up after itself
// instead of leaving containers and volumes behind. See #508.
process.on('exit', () => {
  cleanupOnExit();
});

function run(cmd: string, opts?: ExecSyncOptions): string {
  // Encoding is pinned last so TS narrows the return to `string` even if
  // a caller passes an opts object that could in principle override it.
  return execSync(cmd, {
    timeout: COMPOSE_TIMEOUT,
    stdio: ['pipe', 'pipe', 'pipe'],
    ...opts,
    encoding: 'utf-8',
  }).trim();
}

const COMPOSE_FILE = 'docker-compose.test.yml';
const SHARED_COMPOSE_FILE = 'docker-compose.shared.yml';

/**
 * Containers that live in the shared infra project, not the per-test project.
 *
 * CAVEAT: these names are matched globally — a per-test target-machine with
 * any name in this set will be silently routed to the shared-infra container
 * instead of its own. If you're adding a new e2e test machine, pick a name
 * NOT in this set (e.g., use 'celilo-registry' for an LXC hosting the
 * registry module rather than 'registry', which matches the shared stand-in).
 */
const SHARED_CONTAINERS = new Set([
  'root-dns',
  'tld-dns',
  'namecheap-dns',
  'letsencrypt',
  'registry',
  'isitup',
]);

/**
 * Reset the SHARED authoritative DNS (namecheap-dns) to its pristine seed
 * before a test starts, so a prior test's DDNS writes don't bleed forward.
 *
 * namecheap-dns is SHARED across the whole suite. Knot serves the WRITABLE
 * `/config/<zone>.zone` copies, which the DDNS simulator mutates at runtime;
 * `/seed/<zone>.zone` is the read-only pristine mount, copied to `/config` once
 * by namecheap-startup.sh at container start. So the only correct reset is to
 * re-copy `/seed -> /config` inside the container and reload Knot.
 *
 * History: the previous implementation rewrote the HOST-side zone file (which
 * is bind-mounted to `/seed`, not `/config`) and reloaded — Knot never re-read
 * it, so the scrub was a silent no-op. iamtheinternet.org survived only because
 * every test re-registers its own hosts; celilo.computer's apex is never
 * re-registered, so once a celilo.computer-managed test clobbered it (apex ->
 * the fw-ext source IP instead of the 100.64.0.58 website-sim) it stayed broken
 * for the rest of the run — silently failing install-sh. (ISS: cele2e DNS bleed.)
 *
 * Called automatically by startNetwork unless config.skipDnsScrub is set
 * (useful for --keep debugging).
 *
 * Exported for the effect-proving integration test (e2e-confidence #256).
 */
export async function scrubDnsZones(): Promise<void> {
  const exec = (cmd: string): string =>
    run(
      `docker compose -f ${SHARED_COMPOSE_FILE} -p ${SHARED_PROJECT_NAME} exec -T namecheap-dns sh -c ${JSON.stringify(
        cmd,
      )}`,
      { cwd: PACKAGE_ROOT },
    );

  try {
    exec('cp -f /seed/*.zone /config/ && knotc zone-reload');
  } catch (err) {
    // Non-fatal hygiene measure: log and continue. A failed reset just means a
    // test may see stale DNS — better than aborting the run.
    console.warn(`[dns-scrub] Failed to reset zones to seed: ${err}`);
    return;
  }

  // Verify the reset ACTUALLY took effect by querying the RUNNING authoritative
  // server (not a file): the old scrub silently wrote /seed while Knot served
  // /config, so a file check would have looked fine while the server served
  // stale records. Assert celilo.computer's apex now resolves to the website-sim
  // and throw loudly on a confirmed mismatch, so a broken reset can never again
  // silently bleed DNS state across tests. (e2e-confidence #253.)
  const expected = SIMULATOR_IPS.WEBSITE;
  let served: string | null = null;
  try {
    served = exec('kdig @127.0.0.1 celilo.computer A +short').trim();
  } catch (err) {
    // Couldn't run the verification query (e.g. the query tool is unavailable).
    // Warn rather than abort the suite over a missing diagnostic — we only fail
    // on a CONFIRMED wrong answer below.
    console.warn(`[dns-scrub] could not verify reset (DNS query failed): ${err}`);
  }
  if (served !== null && !served.split(/\s+/).includes(expected)) {
    throw new Error(
      `[dns-scrub] post-reset verification FAILED: celilo.computer apex should serve ${expected} (website-sim) after scrub, but namecheap-dns returns "${served || '(empty)'}". The DNS reset did not take effect — shared DNS would bleed across tests.`,
    );
  }
}

function dockerExec(
  projectName: string,
  composeDir: string,
  container: string,
  cmd: string,
  timeoutMs = 60_000,
): ExecResult {
  // Use the shared infra project for shared containers
  const isShared = SHARED_CONTAINERS.has(container);
  const project = isShared ? SHARED_PROJECT_NAME : projectName;
  const composeFile = isShared ? SHARED_COMPOSE_FILE : COMPOSE_FILE;

  try {
    const stdout = run(
      `docker compose -f ${composeFile} -p ${project} exec -T ${container} bash -c ${JSON.stringify(cmd)}`,
      { cwd: composeDir, timeout: timeoutMs },
    );
    return { stdout, stderr: '', exitCode: 0 };
  } catch (err: unknown) {
    const e = err as {
      stdout?: string;
      stderr?: string;
      status?: number;
      code?: string;
      signal?: string;
      killed?: boolean;
    };
    // execSync's timeout surfaces as an opaque error (ETIMEDOUT / SIGTERM /
    // Bun's "canceled") with empty stderr — the classic e2e time-sink where a
    // hung command reads as a mystery. Replace it with what actually happened.
    const timedOut = e.code === 'ETIMEDOUT' || e.signal === 'SIGTERM' || e.killed === true;
    const stderr = timedOut
      ? `timed out after ${Math.round(timeoutMs / 1000)}s running: ${cmd}`
      : (e.stderr?.toString() ?? '');
    return {
      stdout: e.stdout?.toString() ?? '',
      stderr,
      exitCode: e.status ?? (timedOut ? 124 : 1),
    };
  }
}

/**
 * Fail fast if the management image's baked celilo CLI is older than the
 * harness needs (ce-5qp). Runs before `system init` so a version mismatch
 * surfaces in <10s with an actionable message instead of a 90s hang ending
 * in "canceled".
 */
function assertCliVersion(projectName: string, composeDir: string): void {
  const result = dockerExec(projectName, composeDir, 'management', 'celilo --version', 8_000);
  if (result.exitCode !== 0) {
    throw new Error(
      `Could not read celilo version from the management image (harness requires >=${MIN_CLI_VERSION}). \`celilo --version\` exited ${result.exitCode}: ${result.stderr || result.stdout || '(no output)'}`,
    );
  }
  const problem = checkCliVersion(result.stdout);
  if (problem) throw new Error(problem);
}

/**
 * Exec into a container that is NOT part of the compose project.
 *
 * A guest the Proxmox simulator provisioned is a real container, but compose
 * knows nothing about it, so `docker compose exec` cannot see it. Same wrapping
 * as `dockerExec` so both behave identically from a test's point of view.
 */
function plainDockerExec(container: string, cmd: string, timeoutMs = 60_000): ExecResult {
  try {
    const stdout = run(`docker exec ${container} bash -c ${JSON.stringify(cmd)}`, {
      timeout: timeoutMs,
    });
    return { stdout, stderr: '', exitCode: 0 };
  } catch (err: unknown) {
    const e = err as { stdout?: string; stderr?: string; status?: number };
    return {
      stdout: e.stdout ?? '',
      stderr: e.stderr ?? String(err),
      exitCode: e.status ?? 1,
    };
  }
}

function dockerExecAsync(
  projectName: string,
  composeDir: string,
  container: string,
  cmd: string,
  timeoutMs = 60_000,
): Promise<ExecResult> {
  return new Promise((resolve) => {
    // stdbuf -oL -eL forces line-buffered stdout and stderr so Ansible play/task
    // markers stream in real time rather than arriving in one burst at the end.
    const args = [
      'compose',
      '-f',
      COMPOSE_FILE,
      '-p',
      projectName,
      'exec',
      '-T',
      container,
      'stdbuf',
      '-oL',
      '-eL',
      'bash',
      '-c',
      cmd,
    ];
    const child = spawn('docker', args, { cwd: composeDir });

    let stdout = '';
    let stderr = '';

    child.stdout.on('data', (data: Buffer) => {
      const text = data.toString();
      stdout += text;
      process.stdout.write(text);
    });

    child.stderr.on('data', (data: Buffer) => {
      const text = data.toString();
      stderr += text;
      process.stderr.write(text);
    });

    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      resolve({ stdout, stderr: `${stderr}\ntimeout after ${timeoutMs}ms`, exitCode: 124 });
    }, timeoutMs);

    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ stdout, stderr, exitCode: code ?? 1 });
    });
  });
}

async function waitFor(
  check: () => Promise<boolean>,
  timeoutMs: number,
  label: string,
  onTimeout?: () => string | Promise<string>,
): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      if (await check()) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
  // Self-diagnosing timeout (e2e-confidence #255): a readiness wait must attach
  // EVIDENCE, never speculate ("X likely stalled or Y is down"). When the caller
  // supplies an onTimeout collector, capture the live state and append it so the
  // failure pinpoints the layer on first occurrence — no hand-instrumentation
  // after the fact.
  let diagnostics = '';
  if (onTimeout) {
    try {
      diagnostics = `\n${await onTimeout()}`;
    } catch (err) {
      diagnostics = `\n(onTimeout diagnostics failed: ${err instanceof Error ? err.message : String(err)})`;
    }
  }
  throw new Error(`Timeout waiting for ${label} after ${timeoutMs}ms${diagnostics}`);
}

/**
 * Run `docker compose build` with per-service progress signals.
 * Uses --progress=plain so output is parseable on non-TTY.
 * Emits one [progress:start] per service being built so the runner
 * shows "building <service>" as each image is compiled.
 */
async function streamingBuild(
  projectName: string,
  composeDir: string,
  composeFile: string,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const proc = spawn(
      'docker',
      ['compose', '-f', composeFile, '-p', projectName, 'build', '--progress=plain'],
      { cwd: composeDir },
    );

    const seenServices = new Set<string>();
    let stderr = '';

    function handleLine(line: string) {
      // --progress=plain lines look like: #5 [management 2/4] RUN apt-get ...
      const svcMatch = line.match(/\[([a-z][a-z0-9-]*)\s+\d+\/\d+\]/);
      if (svcMatch) {
        const svc = svcMatch[1];
        if (!seenServices.has(svc)) {
          seenServices.add(svc);
          // Each new service auto-finalizes the previous [progress:start] in the runner.
          console.log(`[progress:start] building image: ${svc} | ${svc} image ready`);
        }
      }
    }

    let buf = '';
    function onData(chunk: Buffer) {
      buf += chunk.toString();
      const lines = buf.split('\n');
      buf = lines.pop() ?? '';
      for (const line of lines) handleLine(line.trim());
    }

    proc.stdout.on('data', onData);
    proc.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
      onData(chunk);
    });

    proc.on('close', (code) => {
      if (buf.trim()) handleLine(buf.trim());
      if (code === 0) {
        console.log('[progress:done] images built');
        resolve();
      } else {
        reject(
          new Error(
            `docker compose build failed (exit ${code}):\n${stderr.slice(-500)}${explainBuildFailure(stderr)}`,
          ),
        );
      }
    });
  });
}

/**
 * Build the NetworkHandle shared by startNetwork (fresh network) and
 * reconnectNetwork (--keep reuse). Both expose the identical method set;
 * only the setup that precedes handle creation differs, so the handle
 * methods live here once instead of being duplicated in both functions.
 */
function buildNetworkHandle(
  projectName: string,
  composeDir: string,
  celiloRoot: string | undefined,
  topology: TopologyPreset,
): NetworkHandle {
  // Track host-side resources spawned via the handle (SOCKS proxies,
  // Playwright browsers). stop() tears these down before the docker
  // network itself.
  const activeProxies: SocksProxyHandle[] = [];
  /** Services plugged into the undeclared segment, and the subnet it uses. */
  const attachedToAlienSegment = new Set<string>();
  let alienSegmentSubnet = '';
  const activeBrowsers: BrowserHandle[] = [];

  const handle: NetworkHandle = {
    projectName,

    async celilo(
      cmd: string,
      optsOrTimeout?: number | { check?: boolean; timeoutMs?: number },
    ): Promise<ExecResult> {
      const check = typeof optsOrTimeout === 'object' ? (optsOrTimeout.check ?? true) : true;
      const timeoutMs =
        typeof optsOrTimeout === 'number' ? optsOrTimeout : (optsOrTimeout?.timeoutMs ?? 120_000);

      const result = await dockerExecAsync(
        projectName,
        composeDir,
        'management',
        `celilo ${cmd}`,
        timeoutMs,
      );

      if (check && result.exitCode !== 0) {
        throw new CeliloCommandError(cmd, result);
      }
      return result;
    },

    exec(container: string, cmd: string, timeoutMs = 60_000): Promise<ExecResult> {
      return Promise.resolve(dockerExec(projectName, composeDir, container, cmd, timeoutMs));
    },

    async registerControlPlane(options = {}): Promise<void> {
      const moduleDir =
        options.moduleDir ?? join(celiloRoot ?? PACKAGE_ROOT, 'modules', 'celilo-mgmt');

      await handle.publishModule(moduleDir);
      // Tolerant: this box may already be in the pool depending on how the
      // network came up, and "already there" satisfies the point of the step.
      await handle.celilo('machine add 127.0.0.1 --zone secure-mgmt --earmark celilo-mgmt', {
        check: false,
      });
      await handle.celilo('module import celilo-mgmt');
      // Docker and terraform are already in the management image; installing
      // them again costs minutes and proves nothing here.
      await handle.celilo('module config set celilo-mgmt install_docker false');
      await handle.celilo('module config set celilo-mgmt install_terraform false');
      await handle.celilo(
        'module config set celilo-mgmt db_path /root/.local/share/celilo/celilo.db',
      );
      // Give the box its fleet key BEFORE deploying, using the harness keypair.
      //
      // `ensureFleetKey` (modules/celilo-mgmt/scripts/discovery.ts) mints a new
      // `celilo-fleet` key under the state dir when none exists, and the deploy
      // then sets `ssh.public_key` to it. In a real fleet that is right. In the
      // rig it is not survivable: every target container trusts the HARNESS key,
      // baked into authorized_keys at boot, and a freshly minted key is trusted
      // by nothing. celilo would hold a key no machine accepts, and the next
      // `machine add` fails with "no matching private key was found in ~/.ssh/"
      // — which reads as a missing fixture and is actually a rotated key.
      //
      // `ensureFleetKey` is idempotent and REUSES an existing key, so seeding it
      // with the harness pair means the deploy runs its real code path and
      // arrives at the key the fleet already trusts. This models an operator
      // whose management box already has its fleet key, which is the ordinary
      // case after the first deploy.
      const stateSshDir = '/root/.local/share/celilo/.ssh';
      dockerExec(
        projectName,
        composeDir,
        'management',
        `mkdir -p ${stateSshDir} && chmod 700 ${stateSshDir} && ` +
          `cp /ssh-keys/id_ed25519 ${stateSshDir}/id_ed25519 && ` +
          `cp /ssh-keys/id_ed25519.pub ${stateSshDir}/id_ed25519.pub && ` +
          `chmod 600 ${stateSshDir}/id_ed25519`,
      );

      await handle.celilo('module deploy celilo-mgmt', 300_000);

      // Deploying celilo-mgmt onto the management box REWRITES that box's own
      // ~/.ssh. A `machine add` landing in that window fails with "Cannot find
      // SSH private key", which reads as a missing fixture rather than as a
      // race against the deploy that just ran. Wait for the key to be back and
      // readable before handing control to the caller, so no suite has to know
      // this happens.
      await waitFor(
        async () => {
          const probe = dockerExec(
            projectName,
            composeDir,
            'management',
            'test -r /root/.ssh/id_ed25519 && echo ok',
          );
          return probe.stdout.trim() === 'ok';
        },
        60_000,
        "the management box's SSH private key to be readable after celilo-mgmt deploy",
      );
    },

    async moduleHost(moduleId: string): Promise<ModuleHost> {
      const status = dockerExec(
        projectName,
        composeDir,
        'management',
        `celilo module status ${moduleId}`,
      );
      const host = parseModuleHost(status.stdout);
      if (!host) {
        throw new Error(
          `Could not find where '${moduleId}' is deployed. Is it deployed yet? \`module status\` reported no placement:\n${status.stdout.slice(0, 400)}`,
        );
      }
      return host;
    },

    async execOnModuleHost(moduleId, cmd, timeoutMs = 60_000): Promise<ExecResult> {
      const host = await this.moduleHost(moduleId);
      return host.reach === 'plain'
        ? plainDockerExec(host.container, cmd, timeoutMs)
        : dockerExec(projectName, composeDir, host.container, cmd, timeoutMs);
    },

    async respondWith(values): Promise<void> {
      // Write the values JSON inside the management container at a
      // stable path, then start a detached `celilo events respond
      // --values <path>` process. The responder polls the in-container
      // bus and answers config/secret/ensure events as the deploy
      // emits them. The responder dies with the container at network
      // teardown, so no explicit cleanup hook is needed.
      //
      // Long timeouts: the responder's --idle-timeout has to outlast
      // any quiet stretch between deploys (a long `module deploy`
      // might not emit interview events for several minutes if it's
      // building images). 1h idle / 2h max-duration covers any single
      // test comfortably without leaking. The container goes away at
      // network stop regardless.
      const valuesJson = JSON.stringify(values).replace(/'/g, "'\\''");
      const valuesPath = '/tmp/cele2e-responder-values.json';
      const writeCmd = `printf '%s' '${valuesJson}' > ${valuesPath}`;
      const writeResult = dockerExec(projectName, composeDir, 'management', writeCmd, 10_000);
      if (writeResult.exitCode !== 0) {
        throw new Error(
          `respondWith: failed to write values file inside management container: ${writeResult.stderr}`,
        );
      }
      // Kill any prior responder (idempotent: replaces prior values map).
      //
      // Matched on "events respond", NOT "celilo events respond": inside the
      // e2e management image `celilo` is a dev-mode shim that execs `bun run
      // .../index.ts events respond ...`, so the literal word "celilo" never
      // appears contiguous with "events respond" in the resulting process's
      // argv — the old pattern silently matched nothing, so a second
      // `respondWith()` call left the FIRST responder (and its stale values
      // map) running alongside the new one instead of replacing it.
      dockerExec(
        projectName,
        composeDir,
        'management',
        'pkill -f "events respond" 2>/dev/null || true',
        5_000,
      );
      // Spawn detached. nohup + & + disown cleanly survives the
      // dockerExec session ending.
      const spawnCmd = `nohup celilo events respond --values ${valuesPath} --idle-timeout 1h --max-duration 2h --emittedBy cele2e-responder > /tmp/cele2e-responder.log 2>&1 < /dev/null & disown`;
      const spawnResult = dockerExec(projectName, composeDir, 'management', spawnCmd, 5_000);
      if (spawnResult.exitCode !== 0) {
        throw new Error(
          `respondWith: failed to spawn responder inside management container: ${spawnResult.stderr}`,
        );
      }
      // Brief settle so the responder has registered its watches
      // before any deploy fires events. Without this, a fast deploy
      // could emit before the responder polls.
      await new Promise((r) => setTimeout(r, 500));
    },

    async deployFirewall(opts = {}): Promise<ExecResult> {
      // Everything the firewall declares is derived from the topology it is
      // wired for. `opts.zones` used to select which zones got
      // `provided_networks`, and that cannot survive interface classification:
      // `provided_networks` IS what writes `network.<zone>.subnet`, so a leg
      // left out of it has no declared subnet, classifies `alien`, and the
      // converge refuses on a firewall celilo has never understood.
      //
      // That is the real rule, not a harness quirk. A firewall holding an
      // address on a segment celilo has no subnet for is one celilo cannot
      // describe. So the wired legs and the declared zones are ONE list (D8),
      // and a test wanting fewer legs changes the topology.
      //
      // The old `opts.zones` never said which NICs the box has — the compose
      // topology decides that, and it wires fw-main to every segmented zone
      // regardless of what a test passed. Roughly twenty call sites passed
      // `['dmz']` against a four-leg firewall, so every one of them
      // under-declared the hardware. Deriving from the topology makes that
      // structurally impossible rather than something each test author has to
      // remember, and removes a hand-maintained copy of a list the compose
      // generator already owns.
      //
      // `external` is excluded: it is the residual, has no subnet, and is not a
      // zone modules are placed in.
      const declaredZones = firewallZoneLegs(topology);
      const providedZones = declaredZones.filter((zone) => zone !== 'external');
      const firewallIp = ZONE_GATEWAYS.internal; // fw-main on internal
      const natIp = opts.natIp ?? internalNatIp();

      // fw-main is a firewall container, not a target machine, so the
      // network readiness wait (target-setup) does NOT cover its sshd. Poll
      // until the firewall accepts SSH before `machine add` — otherwise a
      // transient first-connect times out (spawnSync ETIMEDOUT) and aborts the
      // whole deploy, cascading into unrelated "module not found" failures
      // (#222). This is a readiness wait on the real prerequisite, not a sleep.
      await waitFor(
        async () => {
          const probe = dockerExec(
            projectName,
            composeDir,
            'management',
            `ssh -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR -o ConnectTimeout=5 -i /root/.ssh/id_ed25519 root@${firewallIp} hostname`,
            15_000,
          );
          return probe.exitCode === 0;
        },
        60_000,
        `firewall ${firewallIp} sshd`,
      );

      // The addressing of each segmented zone, supplied the way an operator
      // supplies it — `system config set`, celilo's own surface.
      //
      // This used to ride in on `module config set iptables provided_networks`,
      // and the module wrote it to system config from its install hook. Modules
      // no longer define networks
      // (openspec/changes/networks-are-declared-not-written/specs/network-declaration/spec.md);
      // the manifest REQUIRES them, and celilo asks whoever is attached for any
      // it does not already hold. The harness answers in advance rather than
      // through the interview, because these values are the simulator's own
      // address plan (ZONE_SUBNETS) — it is not a stand-in for an operator's
      // judgement, it is the topology this rig physically wired.
      for (const zone of providedZones) {
        await handle.celilo(`system config set network.${zone}.subnet ${ZONE_SUBNETS[zone]}`);
        await handle.celilo(`system config set network.${zone}.gateway ${ZONE_GATEWAYS[zone]}`);
      }

      // fw-main is registered as an internal-zone machine; iptables deploys to it.
      await handle.celilo(
        `machine add ${firewallIp} --ssh-user root --ssh-key-file /root/.ssh/id_ed25519 --zone internal`,
      );
      await handle.celilo('module import iptables');
      await handle.celilo(`module config set iptables firewall_ip ${firewallIp}`);
      await handle.celilo(`module config set iptables nat_ip ${natIp}`);
      await handle.celilo(`module config set iptables zones '${JSON.stringify(declaredZones)}'`);
      // `check: false` returns the failed deploy instead of throwing, so a test
      // can assert on WHAT the refusal said. Interface classification refuses
      // by design (D12 onboarding), and a refusal is only useful if it names
      // the interface — which is an assertion about output, not about an
      // exception having been raised.
      return opts.check === false
        ? await handle.celilo('module deploy iptables', { check: false, timeoutMs: 180_000 })
        : await handle.celilo('module deploy iptables', 180_000);
    },

    async attachAlienSegment(opts: {
      subnet: string;
      containers: string[];
    }): Promise<Record<string, string>> {
      // A REAL cable into a REAL port. Interface classification is about what
      // celilo finds on the box, so a test that fakes the finding — a dummy
      // link, a stubbed interface table — is testing its own fixture. This
      // creates an actual docker network celilo has no subnet for and plugs
      // real containers into it, which is what an operator hanging an
      // unmanaged switch off a spare port produces: a new interface, a global
      // address, and something live on the other side to prove reachability
      // with.
      //
      // The subnet is the caller's, and it must not be one of ZONE_SUBNETS —
      // the whole point is that celilo cannot attribute it.
      const netName = `${projectName}_alien-seg`;
      alienSegmentSubnet = opts.subnet;
      run(`docker network create --driver bridge --subnet ${opts.subnet} ${netName}`, {
        timeout: 20_000,
      });

      const assigned: Record<string, string> = {};
      opts.containers.forEach((service, index) => {
        // .2 upward: .1 is the bridge itself.
        const ip = opts.subnet.replace(/\.0\/\d+$/, `.${index + 2}`);
        const id = run(`docker compose -p ${projectName} -f ${COMPOSE_FILE} ps -q ${service}`, {
          cwd: composeDir,
          timeout: 20_000,
        });
        if (!id) throw new Error(`attachAlienSegment: no container for service '${service}'`);

        // `docker network connect` EXITS NONZERO on a container that already has
        // a default route — "failed to set gateway while updating gateway: file
        // exists" — while attaching the interface perfectly well: the address
        // lands, the veth is up, and traffic flows both ways. Every container in
        // this topology routes through the firewall, so every attach hits it.
        // `docker network inspect` is no help either; it lists no containers for
        // this network whether the attach worked or not.
        //
        // So neither the exit code nor docker's own view can be believed, and
        // the address on the box is the only trustworthy signal. Verified below
        // rather than assumed — a half-completed attach really does leave an
        // address behind with no working wire, which is precisely the state that
        // would make a classification test pass for the wrong reason.
        try {
          run(`docker network connect --ip ${ip} ${netName} ${id}`, { timeout: 20_000 });
        } catch {}

        const check = dockerExec(projectName, composeDir, service, 'ip -o addr show scope global');
        if (!check.stdout.includes(ip)) {
          throw new Error(
            `attachAlienSegment: '${service}' has no ${ip} after connecting to ${netName}:\n${check.stdout}`,
          );
        }
        assigned[service] = ip;
        attachedToAlienSegment.add(service);
      });
      return assigned;
    },

    async detachAlienSegment(): Promise<void> {
      const netName = `${projectName}_alien-seg`;
      for (const service of attachedToAlienSegment) {
        const id = run(`docker compose -p ${projectName} -f ${COMPOSE_FILE} ps -q ${service}`, {
          cwd: composeDir,
          timeout: 20_000,
        });
        if (id) {
          try {
            run(`docker network disconnect -f ${netName} ${id}`, { timeout: 20_000 });
          } catch {}
        }
      }
      try {
        run(`docker network rm ${netName}`, { timeout: 20_000 });
      } catch {}

      // VERIFY, for the same reason attach does. A lingering address on a dead
      // wire is still an interface celilo cannot attribute, so a test that goes
      // on to expect a clean converge would fail somewhere far from the cause.
      for (const service of attachedToAlienSegment) {
        const check = dockerExec(projectName, composeDir, service, 'ip -o addr show scope global');
        const prefix = alienSegmentSubnet.replace(/\.\d+\/\d+$/, '').replace(/\./g, '\\.');
        const orphan = new RegExp(`(\\S+)\\s+inet\\s+${prefix}\\.\\d+`).exec(check.stdout);
        if (orphan) {
          dockerExec(projectName, composeDir, service, `ip link del ${orphan[1]}`);
        }
      }
      attachedToAlienSegment.clear();
    },

    async deployGreenwave(): Promise<void> {
      const routerIp = greenwaveRouterIp();
      await handle.celilo(`machine add ${routerIp} --ssh-user root --earmark greenwave`);
      await handle.celilo('module import greenwave');
      await handle.celilo(`module config set greenwave router_ip ${routerIp}`);
      await handle.celilo('module secret set greenwave router_username admin');
      await handle.celilo('module secret set greenwave router_password admin');
      await handle.celilo('module deploy greenwave', 180_000);
    },

    async socksProxy(options: ProxyOptions = {}): Promise<SocksProxyHandle> {
      const proxy = await startSocksProxy(projectName, options);
      activeProxies.push(proxy);
      return proxy;
    },

    async browser(options: BrowserOptions): Promise<BrowserHandle> {
      const browserHandle = await startBrowser(projectName, options);
      activeBrowsers.push(browserHandle);
      // browser owns its proxy lifecycle; track it here too so stop()
      // doesn't try to stop it twice (idempotent stop() handles this)
      activeProxies.push(browserHandle.proxy);
      return browserHandle;
    },

    async dig(name: string): Promise<string> {
      const result = dockerExec(projectName, composeDir, 'management', `dig +short ${name}`);
      return result.stdout
        .split('\n')
        .filter((l) => !l.startsWith(';;'))
        .join('\n')
        .trim();
    },

    async debug(container = 'management'): Promise<void> {
      // Signal the runner to hand us the terminal
      console.log(`[debug:pause] ${projectName} ${container}`);

      // The runner intercepts [debug:pause] and spawns the interactive
      // shell itself (since it owns the terminal). It writes a signal
      // file when the user exits the shell.
      const signalFile = join(composeDir, `.debug-resume-${process.pid}`);

      // Wait for the runner to create the signal file
      const start = Date.now();
      const timeout = 86_400_000; // 24 hour max debug session
      while (!existsSync(signalFile) && Date.now() - start < timeout) {
        await new Promise((r) => setTimeout(r, 500));
      }

      // Clean up
      try {
        require('node:fs').unlinkSync(signalFile);
      } catch {}

      console.log('[debug:resumed]');
    },

    waitFor,

    async publishModule(localPath: string): Promise<void> {
      const absPath = resolve(localPath);
      const isNetapp = absPath.endsWith('.netapp');
      const moduleId = isNetapp ? basename(absPath).slice(0, -7) : basename(absPath);

      let netappPath: string;
      let cleanup = false;

      if (isNetapp) {
        netappPath = absPath;
      } else {
        // Package the module source directory using the celilo CLI
        netappPath = join(tmpdir(), `${moduleId}-${Date.now()}.netapp`);
        cleanup = true;
        const celiloCliPath = join(celiloRoot ?? PACKAGE_ROOT, 'apps/celilo/src/cli/index.ts');
        try {
          run(
            `bun run ${JSON.stringify(celiloCliPath)} package ${JSON.stringify(absPath)} --output ${JSON.stringify(netappPath)}`,
            { timeout: 60_000 },
          );
        } catch (err) {
          throw new Error(`Failed to package module at ${absPath}: ${String(err)}`);
        }
      }

      try {
        // Copy directly into the registry container's /uploads dir.
        // The registry rebuilds its index on every request, so no HTTP handshake needed.
        run(
          `docker compose -f ${SHARED_COMPOSE_FILE} -p ${SHARED_PROJECT_NAME} cp ${JSON.stringify(netappPath)} registry:/uploads/${moduleId}.netapp`,
          { cwd: composeDir, timeout: 120_000 },
        );
      } finally {
        if (cleanup)
          try {
            execSync(`rm -f ${JSON.stringify(netappPath)}`, { stdio: 'pipe' });
          } catch {}
      }
    },

    async configureAcme(): Promise<void> {
      await handle.celilo(
        'module config set caddy acme_ca https://acme-v02.api.letsencrypt.org/dir',
      );
    },

    async stop(): Promise<void> {
      // Tear down browsers/proxies first — they're host-side resources.
      // Each handle's stop() respects CELILO_E2E_KEEP/REUSE itself, so
      // we don't gate this branch on those env vars.
      for (const browser of activeBrowsers) {
        try {
          await browser.close();
        } catch {}
      }
      for (const proxy of activeProxies) {
        try {
          await proxy.stop();
        } catch {}
      }

      // Respect --keep / --reuse: don't tear down the network
      if (process.env.CELILO_E2E_KEEP === '1' || process.env.CELILO_E2E_REUSE === '1') {
        console.log(`[progress:done] network kept alive (project: ${projectName})`);
        activeProjects.delete(projectName); // don't re-teardown on exit
        return;
      }
      console.log('[progress:start] stopping network | network stopped');
      try {
        run(`docker compose -f ${COMPOSE_FILE} -p ${projectName} down --volumes --remove-orphans`, {
          cwd: composeDir,
          timeout: 60_000,
        });
      } catch {
        // Best effort cleanup
      }
      activeProjects.delete(projectName);
    },
  };

  return handle;
}

export async function startNetwork(config: NetworkConfig): Promise<NetworkHandle> {
  // Pre-flight: fail if live containers are running that will compete for resources.
  try {
    const running = run('docker ps --format "{{.Names}}" 2>/dev/null').split('\n').filter(Boolean);
    const heavyPatterns = ['authentik-', 'caddy-', 'build-your-own-internet-'];
    const heavy = running.filter((name) => heavyPatterns.some((p) => name.startsWith(p)));
    if (heavy.length > 0) {
      const names = heavy.map((c) => `   - ${c}`).join('\n');
      throw new Error(
        `\nCannot start e2e tests: ${heavy.length} live container(s) are running:\n${names}\n\nLive and e2e environments are mutually exclusive.\nStop live containers first: cele2e down --all\n`,
      );
    }
  } catch (e) {
    if (e instanceof Error && e.message.includes('Cannot start e2e tests')) throw e;
  }

  // Ensure shared infrastructure (DNS, Pebble, registry, etc.) is running.
  // This is idempotent — if already up, it just verifies health.
  await ensureSharedInfra();

  // Scrub DNS zone files to baseline before each test (H5 in E2E_TEST_UPDATES.md).
  // Prevents DDNS-written records from one test leaking into the next.
  // Tests can opt out with config.skipDnsScrub (e.g., for --reuse debugging).
  if (!config.skipDnsScrub) {
    await scrubDnsZones();
  }

  // Clean up stale per-test containers (self-healing from prior crashes)
  console.log('[progress:start] cleaning up stale test resources | cleanup complete');
  try {
    // Force-kill per-test containers (not shared infra)
    try {
      const containers = run('docker ps -aq --filter "name=celilo-e2e-1" 2>/dev/null');
      if (containers.trim()) {
        run(`docker rm -f ${containers.replace(/\n/g, ' ')}`, { timeout: 30_000 });
      }
    } catch {}

    // Remove stale per-test networks AND their volumes, via the same
    // by-name teardown the exit handler uses. This used to lean on
    // `docker compose -p <project> down --volumes` for the volume half, which
    // has no `-f` and no reliable cwd here either — compose exits "no
    // configuration file provided" and the catch swallows it, so volumes were
    // never removed on this path either. Reusing forceRemoveProject keeps the
    // crash-recovery sweep and the exit handler from drifting apart.
    try {
      const networks = run('docker network ls --format "{{.Name}}" 2>/dev/null')
        .split('\n')
        .filter((n) => n.startsWith('celilo-e2e-1')); // per-test projects start with timestamp
      const projects = [...new Set(networks.map((n) => n.replace(/_[^_]+$/, '')))];
      for (const project of projects) {
        forceRemoveProject(project);
      }
    } catch {}
    // Volumes can outlive every container and network of their project — that
    // is exactly the 58-volume pile — so sweep by prefix too, not only for
    // projects that still have a network to be discovered by.
    try {
      const vols = run('docker volume ls -q --filter name=celilo-e2e-1 2>/dev/null')
        .split('\n')
        .filter(Boolean);
      for (const vol of vols) {
        try {
          run(`docker volume rm ${vol}`, { timeout: 5_000 });
        } catch {}
      }
    } catch {}
  } catch {}

  const projectName = `celilo-e2e-${Date.now()}`;
  activeProjects.add(projectName);

  const composeDir = PACKAGE_ROOT;
  const celiloRoot = config.celiloRoot ?? findCeliloRoot();

  // Generate per-test compose (references shared infra networks as external)
  const yaml = generateTestComposeYaml(config, celiloRoot);
  writeFileSync(join(composeDir, COMPOSE_FILE), yaml);

  // Build and start per-test containers only — stream output so the runner
  // can show which service is currently being built (can take minutes on cold cache).
  await streamingBuild(projectName, composeDir, COMPOSE_FILE);

  console.log('[progress:start] starting containers | containers running');
  run(`docker compose -f ${COMPOSE_FILE} -p ${projectName} up -d`, {
    cwd: composeDir,
    timeout: 120_000,
  });

  // Wait for DNS convergence (comcast-resolver is per-test, needs to reach shared DNS)
  console.log('[progress:start] waiting for DNS convergence | DNS converged');
  await waitFor(
    async () => {
      const result = dockerExec(
        projectName,
        composeDir,
        'comcast-resolver',
        'dig @127.0.0.1 iamtheinternet.org NS +short +timeout=2',
      );
      return result.exitCode === 0 && result.stdout.trim().length > 0;
    },
    60_000,
    'DNS convergence',
  );

  // Wait for internal resolver (split-horizon DNS for management container).
  // Skipped when the test specifies its own machine named `dns-int` — that
  // means the test is replacing the infra resolver with a module under test
  // (e.g., knot-unbound-internal). The bare target machine has no DNS server
  // until its module deploys, so this wait would always time out. Management
  // can still resolve names via the fallback `nameserver 203.0.113.1` in
  // its resolv.conf during deploy.
  //
  // The resolver-under-test may sit in ANY zone, not just `internal`: ISS-0156
  // places the dns_internal provider in a PROTECTED zone (dmz) so it can see
  // protected-zone query sources for split-horizon views. So check every zone's
  // machines for a `dns-int`, not only internalMachines.
  const dnsIntReplaced = [
    ...config.internalMachines,
    ...config.dmzMachines,
    ...config.appMachines,
    ...config.secureMachines,
  ].some((m) => m.name === 'dns-int');
  if (!dnsIntReplaced) {
    console.log('[progress:start] waiting for internal resolver | internal resolver ready');
    await waitFor(
      async () => {
        const result = dockerExec(
          projectName,
          composeDir,
          'dns-int',
          'dig @127.0.0.1 iamtheinternet.org A +short +timeout=2',
        );
        return result.exitCode === 0 && result.stdout.trim().length > 0;
      },
      30_000,
      'internal DNS resolver',
    );
  }

  // Optional routing verification
  if (config.verifyRouting) {
    console.log('[progress:start] verifying routing | routing verified');
    await waitFor(
      async () => {
        const result = dockerExec(
          projectName,
          composeDir,
          'management',
          `ping -c1 -W2 ${SIMULATOR_IPS.ROOT_DNS}`,
        );
        return result.exitCode === 0;
      },
      30_000,
      'routing verification',
    );
  }

  // Wait for all target machines to complete setup (systemd boot + routing).
  // Via getAllMachines so a newly-supported zone cannot be silently skipped —
  // this list was hand-maintained and omitted `secure-mgmt`, so the first
  // machine placed there raced `machine add` and failed on SSH intermittently.
  const allMachines = getAllMachines(config);
  if (allMachines.length > 0) {
    console.log('[progress:start] waiting for target machines | target machines ready');
  }
  for (const machine of allMachines) {
    await waitFor(
      async () => {
        const result = dockerExec(
          projectName,
          composeDir,
          machine.name,
          'systemctl is-active target-setup 2>/dev/null',
        );
        return result.stdout.trim() === 'active';
      },
      // App-zone machines use Dockerfile.target-machine-docker which bakes in
      // dockerd; systemd boot + dockerd init takes ~25-35s, leaving a tight
      // margin against a 30s timeout. 60s covers the observed worst case
      // without slowing down dmz/internal-only tests (which still hit this
      // in ~2-5s).
      60_000,
      `${machine.name} target-setup`,
      // Self-diagnosing via waitFor's onTimeout (e2e-confidence #255). This
      // timeout has twice been read as a simulator or deployment bug when the
      // real cause was inside the unit — target-setup fetching from a slow
      // third party (#560). The unit's own journal says which line it is on.
      () => {
        const dump = (label: string, cmd: string): string => {
          const r = dockerExec(projectName, composeDir, machine.name, cmd);
          return `--- ${label} ---\n${(r.stdout || r.stderr || '(no output)').trim()}`;
        };
        return [
          `=== target-setup diagnostics (${machine.name}) ===`,
          dump('systemctl status', 'systemctl status target-setup --no-pager 2>&1 | head -20'),
          dump('journal', 'journalctl -u target-setup --no-pager 2>&1 | tail -30'),
        ].join('\n');
      },
    );
  }

  // Wait for DHCP client lease
  if (config.dhcpClient) {
    console.log('[progress:start] waiting for DHCP client lease | DHCP lease acquired');
    // Self-diagnosing via waitFor's onTimeout (e2e-confidence #255): a DHCP-lease
    // timeout is an intermittent in-suite flake (passes solo). On timeout, dump
    // the dhcp-client's interface + dhclient transcript so the failure shows
    // whether DISCOVER/OFFER/REQUEST/ACK completed (server silent) vs. a lease
    // that landed but wasn't recorded.
    await waitFor(
      async () => {
        const result = dockerExec(
          projectName,
          composeDir,
          'dhcp-client',
          'test -f /var/lib/dhcp/dhclient.leases && grep -c lease /var/lib/dhcp/dhclient.leases',
        );
        return result.exitCode === 0 && Number.parseInt(result.stdout.trim()) > 0;
      },
      60_000,
      'DHCP client lease',
      () => {
        const dump = (label: string, cmd: string): string => {
          const r = dockerExec(projectName, composeDir, 'dhcp-client', cmd);
          return `--- ${label} ---\n${(r.stdout || r.stderr || '(no output)').trim()}`;
        };
        return [
          '=== DHCP diagnostics (dhcp-client) ===',
          dump('ip addr', 'ip -o addr show 2>&1'),
          dump('dhclient.leases', 'cat /var/lib/dhcp/dhclient.leases 2>&1 | tail -25'),
          dump(
            'dhclient transcript',
            "journalctl -u dhclient --no-pager 2>/dev/null | tail -25 || cat /var/log/dhclient.log 2>/dev/null | tail -25 || echo '(no dhclient log)'",
          ),
        ].join('\n');
      },
    );
  }

  // Wait for routing to Pebble (through shared infra networks)
  if (allMachines.length > 0) {
    await waitFor(
      async () => {
        const result = dockerExec(
          projectName,
          composeDir,
          'management',
          `ping -c1 -W2 ${SIMULATOR_IPS.PEBBLE}`,
        );
        return result.exitCode === 0;
      },
      30_000,
      'routing to Pebble',
    );
  }

  // Initialize celilo. Skipped for the vanilla management variant —
  // there's no celilo binary baked into that image; the caller is
  // responsible for installing it (typically by running install.sh)
  // and then calling `celilo system init` themselves.
  if (config.managementVariant !== 'vanilla') {
    assertCliVersion(projectName, composeDir);
    console.log('[progress:start] initializing celilo | celilo initialized');
    // Honest harness (openspec/specs/progressive-zone-disclosure/spec.md): seed ONLY the
    // `internal` zone — the network the management box is genuinely on —
    // plus DNS. dmz/app/secure are NOT pre-seeded; they come into being
    // when a test deploys the firewall (net.deployFirewall()), exactly as
    // in production. A test that places services in those zones must call
    // deployFirewall first; internal-only tests need nothing more.
    const initResult = dockerExec(
      projectName,
      composeDir,
      'management',
      `celilo system init --accept-defaults \
        network.internal.subnet=${ZONE_SUBNETS.internal} \
        network.internal.gateway=${ZONE_GATEWAYS.internal} \
        ${
          // The control plane needs its subnet declared if celilo-mgr lives
          // there OR if a machine does — infrastructure selection for a module
          // declaring `zone: secure-mgmt` reads it either way (#436).
          config.managementZone === 'secure-mgmt' || (config.secureMgmtMachines ?? []).length > 0
            ? `network.secure-mgmt.subnet=${ZONE_SUBNETS['secure-mgmt']} network.secure-mgmt.gateway=${ZONE_GATEWAYS['secure-mgmt']} `
            : ''
        }dns.primary=203.0.113.1 \
        dns.fallback=1.0.0.1,8.8.8.8`,
    );
    if (initResult.exitCode !== 0) {
      throw new Error(`Celilo init failed: ${initResult.stderr}`);
    }

    // Start the event-bus dispatcher (ISS-0035 / ISS-0042), now that `system
    // init` has created the bus DB. Deploys emit bus events —
    // public_web.routes_changed (caddy route reconcile), system.created (DNS
    // providers) — that only take effect when a dispatcher delivers them.
    // Production runs this as a systemd unit; the e2e mgmt box has no systemd,
    // so run it detached (nohup + disown, like the cele2e responder). One
    // dispatcher per management container serves every deploy in the test, so
    // individual tests don't need to start their own (delivery claims are
    // atomic, so a test that still does won't double-deliver).
    console.log('[progress:start] starting event dispatcher | dispatcher running');
    const dispatcherResult = dockerExec(
      projectName,
      composeDir,
      'management',
      'nohup celilo events run --poll-ms 500 --concurrency 4 > /tmp/cele2e-dispatcher.log 2>&1 < /dev/null & disown',
    );
    if (dispatcherResult.exitCode !== 0) {
      throw new Error(`Failed to start event dispatcher: ${dispatcherResult.stderr}`);
    }
  }

  console.log('[progress:done] network ready');
  // Emit project name so the runner can persist it if --keep is set
  console.log(`[e2e:project] ${projectName}`);

  return buildNetworkHandle(projectName, composeDir, celiloRoot, config.topology);
}

/**
 * Reconnect to an existing test network (previously kept alive with --keep).
 * Returns a NetworkHandle pointing to the existing Docker project. Skips
 * all the setup (image build, container start, celilo init) — assumes the
 * network is already running and healthy.
 *
 * If the project doesn't exist, throws with an actionable error.
 */
/**
 * Which topology a already-running stack was built with, read back from its
 * generated compose file. `direct-internet` is the one where fw-main holds a leg
 * on `isp-external`; everything else is `default`.
 */
function topologyFromComposeFile(composePath: string): TopologyPreset {
  try {
    const compose = parseYaml(readFileSync(composePath, 'utf-8')) as {
      services?: Record<string, { networks?: Record<string, unknown> }>;
    };
    return compose.services?.['fw-main']?.networks?.['isp-external']
      ? 'direct-internet'
      : 'default';
  } catch {
    // An unreadable compose file means the stack was not built by this
    // generator; `default` is the topology the fleet runs and the safer guess.
    return 'default';
  }
}

export function reconnectNetwork(projectName: string): NetworkHandle {
  const composeDir = PACKAGE_ROOT;

  // Verify the project actually exists
  try {
    const result = run(`docker compose -f ${COMPOSE_FILE} -p ${projectName} ps -q`, {
      cwd: composeDir,
      timeout: 10_000,
    });
    if (!result.trim()) {
      throw new Error(`No containers found for project ${projectName}`);
    }
  } catch (err) {
    throw new Error(
      `Cannot reconnect to network '${projectName}': ${err instanceof Error ? err.message : String(err)}\nFix: Run without --reuse to create a fresh network, or check if containers were torn down.`,
    );
  }

  activeProjects.add(projectName);
  console.log(`[progress:done] reconnected to existing network (${projectName})`);
  console.log(`[e2e:project] ${projectName}`);

  // `--reuse` has no NetworkConfig to read, so the topology is recovered from the
  // compose file that built the running stack — the same artifact the generator
  // wrote. Guessing a default here would silently mis-declare the firewall's legs
  // on exactly the runs used for debugging.
  return buildNetworkHandle(
    projectName,
    composeDir,
    findCeliloRoot(),
    topologyFromComposeFile(join(composeDir, COMPOSE_FILE)),
  );
}
