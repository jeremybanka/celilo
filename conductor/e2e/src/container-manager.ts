import { execSync, type ExecSyncOptions } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ExecResult, NetworkConfig, NetworkHandle } from './types';
import { generateComposeYaml } from './docker-compose-generator';

const COMPOSE_TIMEOUT = 120_000;

function run(cmd: string, opts?: ExecSyncOptions): string {
  return execSync(cmd, {
    timeout: COMPOSE_TIMEOUT,
    encoding: 'utf-8',
    stdio: ['pipe', 'pipe', 'pipe'],
    ...opts,
  }).trim();
}

function dockerExec(projectName: string, composeDir: string, container: string, cmd: string): ExecResult {
  try {
    const stdout = run(
      `docker compose -p ${projectName} exec -T ${container} bash -c ${JSON.stringify(cmd)}`,
      { cwd: composeDir, timeout: 60_000 },
    );
    return { stdout, stderr: '', exitCode: 0 };
  } catch (err: unknown) {
    const e = err as { stdout?: string; stderr?: string; status?: number };
    return {
      stdout: e.stdout?.toString() ?? '',
      stderr: e.stderr?.toString() ?? '',
      exitCode: e.status ?? 1,
    };
  }
}

async function waitFor(
  check: () => Promise<boolean>,
  timeoutMs: number,
  label: string,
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
  throw new Error(`Timeout waiting for ${label} after ${timeoutMs}ms`);
}

export async function startNetwork(config: NetworkConfig): Promise<NetworkHandle> {
  const projectName = `conductor-e2e-${Date.now()}`;
  const composeDir = join(tmpdir(), projectName);
  mkdirSync(composeDir, { recursive: true });

  // Copy the e2e directory structure so docker build context works
  const e2eDir = join(__dirname, '..');
  run(`cp -r ${JSON.stringify(e2eDir)}/docker ${JSON.stringify(composeDir)}/docker`);
  run(`cp -r ${JSON.stringify(e2eDir)}/config ${JSON.stringify(composeDir)}/config`);
  run(`cp -r ${JSON.stringify(e2eDir)}/simulators ${JSON.stringify(composeDir)}/simulators`);

  // Generate docker-compose.yml
  const yaml = generateComposeYaml(config);
  writeFileSync(join(composeDir, 'docker-compose.yml'), yaml);

  // Build and start
  console.log(`[e2e] Building images...`);
  run(`docker compose -p ${projectName} build`, { cwd: composeDir, timeout: 300_000 });

  console.log(`[e2e] Starting containers...`);
  run(`docker compose -p ${projectName} up -d`, { cwd: composeDir, timeout: 120_000 });

  // Wait for DNS convergence
  console.log(`[e2e] Waiting for DNS convergence...`);
  await waitFor(
    async () => {
      const result = dockerExec(projectName, composeDir, 'comcast-resolver',
        'dig @127.0.0.1 iamtheinternet.org NS +short +timeout=2');
      return result.exitCode === 0 && result.stdout.trim().length > 0;
    },
    60_000,
    'DNS convergence',
  );

  // Optional routing verification
  if (config.verifyRouting) {
    console.log(`[e2e] Verifying routing...`);
    await waitFor(
      async () => {
        const result = dockerExec(projectName, composeDir, 'management',
          'ping -c1 -W2 100.64.0.53');
        return result.exitCode === 0;
      },
      30_000,
      'routing verification',
    );
  }

  // Initialize conductor
  console.log(`[e2e] Initializing conductor...`);
  const initResult = dockerExec(projectName, composeDir, 'management',
    'cd /conductor/backend && bun run src/cli/index.ts system init --accept-defaults');
  if (initResult.exitCode !== 0) {
    throw new Error(`Conductor init failed: ${initResult.stderr}`);
  }

  console.log(`[e2e] Network ready (project: ${projectName})`);

  const handle: NetworkHandle = {
    projectName,

    conductor(cmd: string): Promise<ExecResult> {
      return Promise.resolve(
        dockerExec(projectName, composeDir, 'management',
          `cd /conductor/backend && bun run src/cli/index.ts ${cmd}`),
      );
    },

    exec(container: string, cmd: string): Promise<ExecResult> {
      return Promise.resolve(dockerExec(projectName, composeDir, container, cmd));
    },

    async dig(name: string): Promise<string> {
      const result = dockerExec(projectName, composeDir, 'management',
        `dig +short ${name}`);
      return result.stdout.trim();
    },

    waitFor,

    async stop(): Promise<void> {
      console.log(`[e2e] Stopping network (project: ${projectName})...`);
      try {
        run(`docker compose -p ${projectName} down --volumes --remove-orphans`,
          { cwd: composeDir, timeout: 60_000 });
      } catch {
        // Best effort cleanup
      }
    },
  };

  return handle;
}
