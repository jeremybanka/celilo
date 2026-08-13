/**
 * Verdaccio + synthetic-workspace harness for publish integration tests.
 *
 * Spins up a local verdaccio instance against a temp storage dir,
 * configures anonymous publish so the tests don't need to manage
 * npm auth, and provides helpers to:
 *
 *   - build a synthetic workspace (multi-package, with workspace:^
 *     deps) on disk
 *   - publish a single package via the real workspace.ts executor
 *     building blocks (rewriteWorkspaceDeps + bun publish +
 *     verifyPublishedDeps + restorePackageJson)
 *   - introspect the registry via `npm view`
 *
 * Each test runs against a fresh verdaccio + fresh temp workspace,
 * so tests don't poison each other. Verdaccio is spawned as a
 * subprocess and torn down in afterEach.
 *
 * `npm view` is how this harness introspects the registry, so the three
 * suites using it are gated on `skipIntegration({ tools: ['npm'] })`
 * (celilo#703). The `native` CI runner carries mise + build-essential and
 * nothing else; skipping by NAMED tool keeps these on the every-PR gate
 * wherever npm exists, and makes the skip say which tool was missing rather
 * than excluding the directory by path and never noticing again.
 */

import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export interface PublishHarness {
  registryUrl: string;
  workspaceRoot: string;
  /** Resolve a package directory inside the workspace. */
  pkgPath(pkg: string): string;
  /** Read a package.json from the workspace. */
  readPkg(pkg: string): { name?: string; version?: string; dependencies?: Record<string, string> };
  /**
   * Publish a single workspace package to verdaccio. Performs the
   * full rewrite → bun publish → verify → restore sequence the real
   * executor runs (minus the check-publishable side-channel + the
   * interactive y/n prompt).
   */
  publishPackage(
    pkg: string,
    versions: Map<string, string>,
    opts: {
      targetVersion?: string;
      exactPins?: boolean;
      gitHead?: string;
      tag?: string;
    },
  ): Promise<{ rewrites: Array<{ depName: string; bucket: string; newSpec: string }> }>;
  /** Query verdaccio for a published version (returns null when missing). */
  viewVersion(name: string, version: string): string | null;
  /** Query verdaccio for any field via `npm view`. */
  viewField(spec: string, field: string): string;
  /** Tear down: kill verdaccio, remove temp dirs. */
  dispose(): Promise<void>;
}

async function pickFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, () => {
      const addr = server.address();
      if (addr && typeof addr === 'object') {
        const port = addr.port;
        server.close(() => resolve(port));
      } else {
        reject(new Error('Could not allocate port'));
      }
    });
  });
}

async function waitForUrl(url: string, timeoutMs = 10000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastErr: Error | undefined;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(url);
      // verdaccio replies 200 to / once it's ready.
      if (r.ok || r.status === 404) return;
    } catch (err) {
      lastErr = err as Error;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`waitForUrl(${url}) timed out: ${lastErr?.message ?? 'no response'}`);
}

/**
 * Build a verdaccio config that:
 * - stores tarballs in `<dir>/storage/`
 * - allows anonymous publish for all packages (tests don't auth)
 * - doesn't proxy to real npmjs (offline, fast, deterministic)
 */
function buildVerdaccioConfig(storageDir: string, port: number): string {
  return `storage: ${storageDir}
listen: 127.0.0.1:${port}
auth:
  htpasswd:
    file: ${storageDir}/htpasswd
    max_users: 1
packages:
  '@*/*':
    access: $all
    publish: $anonymous
    unpublish: $anonymous
  '**':
    access: $all
    publish: $anonymous
    unpublish: $anonymous
log: { type: stdout, format: pretty, level: error }
max_body_size: 50mb
`;
}

export async function setupHarness(): Promise<PublishHarness> {
  // Verdaccio temp dir (config + storage)
  const verdaccioDir = mkdtempSync(join(tmpdir(), 'celilo-publish-test-verdaccio-'));
  const storageDir = join(verdaccioDir, 'storage');
  mkdirSync(storageDir, { recursive: true });
  const configPath = join(verdaccioDir, 'config.yaml');
  const port = await pickFreePort();
  writeFileSync(configPath, buildVerdaccioConfig(storageDir, port));

  // Spawn verdaccio in a detached-ish subprocess.
  const verdaccioProcess: ChildProcess = spawn('bunx', ['verdaccio', '--config', configPath], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  // Workspace temp dir (where tests build synthetic packages)
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'celilo-publish-test-ws-'));

  const registryUrl = `http://127.0.0.1:${port}/`;

  /**
   * The `.npmrc` every publish needs, written into the publishing package's own
   * directory.
   *
   * `bun publish` refuses with "missing authentication (run `bunx npm login`)"
   * BEFORE it contacts the registry, so verdaccio's `publish: $anonymous` does
   * not help — bun wants to find a credential first. On a developer box it
   * finds the real npmjs token in `~/.npmrc` and these tests pass by accident;
   * CI has no `~/.npmrc`, so all nine failed the moment this suite started
   * gating PRs (celilo#703).
   *
   * Two properties of bun 1.3.3 this had to be measured against, because both
   * are easy to get wrong and fail identically:
   *   - the token is only honoured when the registry is declared IN the
   *     `.npmrc`; a `--registry` flag on the command line does not bind it;
   *   - only the invocation directory is consulted — a `.npmrc` in a parent
   *     directory is ignored, so this cannot live at the workspace root.
   *
   * The token value is meaningless; verdaccio accepts anonymous publishes and
   * never checks it. The point is that the harness now supplies its own
   * credential instead of borrowing the developer's.
   */
  function writeRegistryNpmrc(dir: string): void {
    writeFileSync(
      join(dir, '.npmrc'),
      `registry=${registryUrl}\n//127.0.0.1:${port}/:_authToken=celilo-integration-test-token\n`,
    );
  }
  try {
    await waitForUrl(registryUrl, 15000);
  } catch (err) {
    // Capture the spawn stderr so the test can diagnose why verdaccio
    // never came up (port conflict, config error, missing binary).
    verdaccioProcess.kill('SIGTERM');
    rmSync(verdaccioDir, { recursive: true, force: true });
    rmSync(workspaceRoot, { recursive: true, force: true });
    throw err;
  }

  function pkgPath(pkg: string): string {
    return join(workspaceRoot, pkg);
  }

  function readPkg(pkg: string): ReturnType<PublishHarness['readPkg']> {
    return JSON.parse(readFileSync(join(workspaceRoot, pkg, 'package.json'), 'utf-8'));
  }

  async function publishPackage(
    pkg: string,
    versions: Map<string, string>,
    opts: { targetVersion?: string; exactPins?: boolean; gitHead?: string; tag?: string },
  ): Promise<{ rewrites: Array<{ depName: string; bucket: string; newSpec: string }> }> {
    const { rewriteWorkspaceDeps, restorePackageJson, verifyPublishedDeps } = await import(
      '../../src/cli/commands/publish/workspace'
    );
    const { original, rewrites } = rewriteWorkspaceDeps(
      pkg,
      versions,
      {
        targetVersion: opts.targetVersion,
        exactPins: opts.exactPins,
        gitHead: opts.gitHead,
      },
      workspaceRoot,
    );

    const publishArgs = ['publish', '--access', 'public', '--registry', registryUrl];
    if (opts.tag) publishArgs.push('--tag', opts.tag);
    let publishStatus: number | null = null;
    let publishError: unknown = null;
    try {
      writeRegistryNpmrc(join(workspaceRoot, pkg));
      const r = spawnSync('bun', publishArgs, {
        cwd: join(workspaceRoot, pkg),
        stdio: ['ignore', 'pipe', 'pipe'],
        encoding: 'utf-8',
      });
      publishStatus = r.status;
      if (r.status !== 0) {
        publishError = new Error(
          `bun publish failed (exit ${r.status}): ${r.stderr ?? ''}\nstdout: ${r.stdout ?? ''}`,
        );
      }
    } finally {
      restorePackageJson(pkg, original, workspaceRoot);
    }
    if (publishError) throw publishError;
    if (publishStatus !== 0) throw new Error(`bun publish failed (exit ${publishStatus})`);

    const parsed = JSON.parse(original) as { name?: string };
    const pubName = parsed.name ?? '';
    const pubVersion = opts.targetVersion ?? '';
    if (rewrites.length > 0) {
      await verifyPublishedDeps(pubName, pubVersion, rewrites, registryUrl);
    }
    return {
      rewrites: rewrites.map((r) => ({
        depName: r.depName,
        bucket: r.bucket,
        newSpec: r.newSpec,
      })),
    };
  }

  function viewField(spec: string, field: string): string {
    const r = spawnSync('npm', ['view', spec, field, '--registry', registryUrl], {
      stdio: ['ignore', 'pipe', 'pipe'],
      encoding: 'utf-8',
    });
    return (r.stdout ?? '').trim();
  }

  function viewVersion(name: string, version: string): string | null {
    const r = spawnSync(
      'npm',
      ['view', `${name}@${version}`, 'version', '--registry', registryUrl],
      { stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf-8' },
    );
    if (r.status !== 0) return null;
    return (r.stdout ?? '').trim() || null;
  }

  async function dispose(): Promise<void> {
    if (verdaccioProcess && !verdaccioProcess.killed) {
      verdaccioProcess.kill('SIGTERM');
      // Give verdaccio a moment to flush its log files cleanly.
      await new Promise((r) => setTimeout(r, 200));
      if (!verdaccioProcess.killed) verdaccioProcess.kill('SIGKILL');
    }
    if (existsSync(verdaccioDir)) rmSync(verdaccioDir, { recursive: true, force: true });
    if (existsSync(workspaceRoot)) rmSync(workspaceRoot, { recursive: true, force: true });
  }

  return {
    registryUrl,
    workspaceRoot,
    pkgPath,
    readPkg,
    publishPackage,
    viewVersion,
    viewField,
    dispose,
  };
}

/**
 * Helper: write a minimal package.json to the workspace. Returns the
 * absolute path so callers can chain more setup (e.g. README, src
 * files) if they need.
 */
export function writeFixturePackage(
  workspaceRoot: string,
  pkg: string,
  spec: {
    name: string;
    version: string;
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  },
): string {
  const dir = join(workspaceRoot, pkg);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'package.json'), `${JSON.stringify(spec, null, 2)}\n`);
  // Touch a README so bun publish has something to ship — bun publish
  // refuses an entirely-empty tarball.
  writeFileSync(join(dir, 'README.md'), `# ${spec.name}\n\nFixture package.\n`);
  return dir;
}
