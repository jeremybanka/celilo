/**
 * ce-77i.8 — @celilo/mcp v1 RUNTIME / e2e validation gate.
 *
 * The other suites exercise the tool/resource/prompt layer with a *fake*
 * transport. This one closes the epic's runtime acceptance: it drives
 * @celilo/mcp's OWN code (registry fetch → tool generation → auto-detect,
 * RO/RW routing) against a REAL `celilo api-serve` backend over an isolated DB,
 * using the same local-api-serve transport the CLI's own round-trip test uses
 * (apps/celilo/test-integration/api/remote-client.test.ts).
 *
 * What this proves that CI-green unit tests do not:
 *  - the live-fetched command registry parses and generates a grouped tool
 *    surface (D3, "100% of the API, always current");
 *  - auto-detect hides a provider group whose service isn't configured (D3);
 *  - the RO principal reads but is denied a write (authz 126), and the RW
 *    principal is NOT denied the same write — the D2 RO/RW gate, end to end;
 *  - the shipped grounding docs resolve on disk and the D5 prompts register.
 *
 * The only production hop NOT exercised here is sshd's key→principal mapping
 * (thin forced-command config, not celilo code) — that's covered by
 * apps/celilo/test-integration/api/api-access.test.ts and the optional cele2e
 * e2e named in CELILO_MCP_SERVICE.md's Testing Strategy.
 */

import { afterAll, beforeAll, expect, test } from 'bun:test';
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RemoteTransport } from '@celilo/core';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { Config } from '../src/config';
import { docResources, readDoc } from '../src/docs';
import { registerPrompts } from '../src/prompts';
import { fetchFleetState, fetchRegistry } from '../src/registry-fetch';
import { flattenLeaves, groupSurfaced, isReadOnlyPath, toolName } from '../src/tools-from-registry';
import { childProcessTransport, runRemoteCapture } from '../src/transport';

const CLI = join(import.meta.dir, '../../../apps/celilo/src/cli/index.ts');
const PUBKEY = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAI tester@host';

// roKeyPath/rwKeyPath are only used as the ssh identity file, which the injected
// transport bypasses — the principal is chosen by which `localApiServe` we pass.
const config: Config = {
  server: 'localhost',
  defaultUser: 'celilo-api',
  roKeyPath: 'unused-ro',
  rwKeyPath: 'unused-rw',
};

let tmp: string;
let childEnv: Record<string, string | undefined>;

/** A transport that runs `api-serve` locally as the given principal — same
 * NDJSON protocol as the real ssh hop, minus the key→principal mapping. Uses the
 * production `childProcessTransport` adapter, so this also covers the Node
 * child_process → web-stream path @celilo/mcp uses at runtime. */
function localApiServe(principal: string): (dest: string) => RemoteTransport {
  return () =>
    childProcessTransport(
      spawn(process.execPath, [CLI, 'api-serve', `--principal=${principal}`], {
        env: childEnv,
        stdio: ['pipe', 'pipe', 'ignore'],
      }),
    );
}

function runCli(argv: string[]): void {
  const r = spawnSync(process.execPath, [CLI, ...argv], { env: childEnv, encoding: 'utf8' });
  if (r.status !== 0) {
    throw new Error(`celilo ${argv.join(' ')} failed (${r.status}): ${r.stderr}`);
  }
}

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'mcp-gate-'));
  mkdirSync(join(tmp, 'data'), { recursive: true });
  childEnv = {
    ...process.env,
    CELILO_DB_PATH: join(tmp, 'celilo.db'),
    CELILO_DATA_DIR: join(tmp, 'data'),
  };
  runCli(['system', 'init', '--accept-defaults']);

  const pub = join(tmp, 'principal.pub');
  writeFileSync(pub, `${PUBKEY}\n`);
  // RO gets the reads the MCP needs (registry fetch + gather), NOT module:remove.
  runCli([
    'api',
    'grant',
    'celilo-mcp-ro',
    '--key',
    pub,
    '--can',
    'commands,status,module:list,service:list',
  ]);
  runCli(['api', 'grant', 'celilo-mcp-rw', '--key', pub, '--can', '*']);
});

afterAll(() => {
  if (tmp) rmSync(tmp, { recursive: true, force: true });
});

test('live registry fetch generates a grouped tool surface (RO principal, D3)', async () => {
  const registry = await fetchRegistry(config, { openTransport: localApiServe('celilo-mcp-ro') });
  expect(registry.length).toBeGreaterThan(5);

  const leaves = flattenLeaves(registry);
  const names = leaves.map((l) => toolName(l.path));
  // The whole CLI surface, mirrored — not a hand-picked subset.
  expect(leaves.length).toBeGreaterThan(50);
  expect(names).toContain('celilo_module_list');
  expect(names.some((n) => n.startsWith('celilo_service_'))).toBe(true);

  // Read/write tagging (drives RO/RW routing) is a pure function of the path.
  expect(isReadOnlyPath(['module', 'list'])).toBe(true);
  expect(isReadOnlyPath(['module', 'deploy'])).toBe(false);
}, 30_000);

test('auto-detect hides the proxmox group when no proxmox service is configured (D3)', async () => {
  const state = await fetchFleetState(config, { openTransport: localApiServe('celilo-mcp-ro') });
  expect(state.providers).not.toContain('proxmox');
  expect(groupSurfaced('proxmox', state)).toBe(false);
  // An ungated group always surfaces.
  expect(groupSurfaced('module', state)).toBe(true);
}, 30_000);

test('RO principal reads, but a write is denied with authz 126 (D2)', async () => {
  const read = await runRemoteCapture('ignored', ['module', 'list'], 'unused-ro', {
    openTransport: localApiServe('celilo-mcp-ro'),
  });
  expect(read.exitCode).toBe(0);

  const write = await runRemoteCapture('ignored', ['module', 'remove', 'anything'], 'unused-ro', {
    openTransport: localApiServe('celilo-mcp-ro'),
  });
  expect(write.exitCode).toBe(126);
  expect(write.success).toBe(false);
}, 30_000);

test('RW principal is NOT denied the same write (D2)', async () => {
  const write = await runRemoteCapture('ignored', ['module', 'remove', 'anything'], 'unused-rw', {
    openTransport: localApiServe('celilo-mcp-rw'),
  });
  // authz let it through; the command itself may fail (no such module), but the
  // point is it is not the deny-by-default 126 the RO principal hit.
  expect(write.exitCode).not.toBe(126);
}, 30_000);

// The set grows as docs are added. What must stay true is that EVERY declared
// doc resolves on disk — a resource that 404s is worse than one that is absent,
// because an agent grounds itself on the assumption it read something.
test('grounding resources: every shipped doc resolves on disk and reads', () => {
  const docs = docResources();
  expect(docs.map((d) => d.name).sort()).toEqual([
    'celilo-alerting',
    'celilo-core-modules',
    'celilo-glossary',
    'celilo-subsystems',
  ]);
  for (const d of docs) expect(readDoc(d).length).toBeGreaterThan(100);
});

test('guided prompts: the workflows register', () => {
  const registered: string[] = [];
  const fake = { registerPrompt: (name: string) => registered.push(name) } as unknown as McpServer;
  registerPrompts(fake);
  expect(registered).toContain('deploy-a-module');
  expect(registered).toContain('troubleshoot-failed-deploy');
  expect(registered).toContain('set-up-alerting');
  // Exact names are asserted in prompts.test.ts; this guards the count so a
  // silently-dropped registration is caught.
  expect(registered.length).toBeGreaterThanOrEqual(6);
});
