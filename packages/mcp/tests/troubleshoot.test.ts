/**
 * Slice 4 — composite troubleshooting tools.
 *
 * The correlation orchestrator (assessModule/fleetStatus) is unit-tested here
 * directly with plain objects — no MCP client, no SSH — which is the load-bearing
 * acceptance criterion. A second block drives the two tools through the real MCP
 * server over a fake transport to prove RO routing + the audit-then-roster gather.
 */

import { expect, test } from 'bun:test';
import type { RemoteTransport } from '@celilo/core';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { Config } from '../src/config';
import { createServer } from '../src/server';
import {
  type AuditReport,
  type ModuleRow,
  assessModule,
  fleetStatus,
  verdictOf,
} from '../src/troubleshoot';

const REPORT: AuditReport = {
  version: 1,
  verdict: 'BLOCKED',
  generatedAt: '2026-07-12T00:00:00Z',
  findings: [
    {
      category: 'health',
      severity: 'drift',
      code: 'unhealthy',
      message: 'caddy degraded',
      subject: 'caddy',
    },
    {
      category: 'capability_abi',
      severity: 'blocked',
      code: 'abi',
      message: 'caddy ABI',
      subject: 'caddy',
    },
    {
      category: 'module_versions',
      severity: 'todo',
      code: 'newer',
      message: 'dns behind',
      subject: 'dns-external',
    },
    {
      category: 'backups',
      severity: 'blocked',
      code: 'no-backup',
      message: 'no backup target',
      subject: 'system',
    },
  ],
};

const MODULES: ModuleRow[] = [
  { id: 'caddy', version: '1.0.0', state: 'VERIFIED', errorMessage: null },
  { id: 'dns-external', version: '0.9.0', state: 'INSTALLED' },
  { id: 'homebridge', version: '2.0.0', state: 'VERIFIED' }, // clean — no findings
];

// ---- pure correlation ----

test('verdictOf folds by severity precedence', () => {
  expect(verdictOf([])).toBe('READY');
  expect(
    verdictOf([{ category: 'x', severity: 'todo', code: 'c', message: 'm', subject: 's' }]),
  ).toBe('READY');
  expect(
    verdictOf([{ category: 'x', severity: 'drift', code: 'c', message: 'm', subject: 's' }]),
  ).toBe('DRIFT');
  expect(
    verdictOf([
      { category: 'x', severity: 'drift', code: 'c', message: 'm', subject: 's' },
      { category: 'x', severity: 'blocked', code: 'c', message: 'm', subject: 's' },
    ]),
  ).toBe('BLOCKED');
});

test('assessModule correlates a module row with only its own findings', () => {
  const a = assessModule(REPORT, MODULES, 'caddy');
  expect(a.installed).toBe(true);
  expect(a.state).toBe('VERIFIED');
  expect(a.version).toBe('1.0.0');
  expect(a.verdict).toBe('BLOCKED'); // has a blocked finding
  expect(a.findings.map((f) => f.subject)).toEqual(['caddy', 'caddy']);
});

test('assessModule reports a clean installed module as READY with no findings', () => {
  const a = assessModule(REPORT, MODULES, 'homebridge');
  expect(a.installed).toBe(true);
  expect(a.verdict).toBe('READY');
  expect(a.findings).toEqual([]);
});

test('assessModule flags an unknown module as not installed', () => {
  const a = assessModule(REPORT, MODULES, 'ghost');
  expect(a.installed).toBe(false);
  expect(a.state).toBeNull();
  expect(a.verdict).toBe('READY');
  expect(a.findings).toEqual([]);
});

test('fleetStatus rolls up every module + severity tally + non-module findings', () => {
  const f = fleetStatus(REPORT, MODULES);
  expect(f.verdict).toBe('BLOCKED');
  expect(f.modules.map((m) => m.moduleId)).toEqual(['caddy', 'dns-external', 'homebridge']);

  const caddy = f.modules.find((m) => m.moduleId === 'caddy');
  expect(caddy).toMatchObject({ verdict: 'BLOCKED', findingCount: 2 });
  const home = f.modules.find((m) => m.moduleId === 'homebridge');
  expect(home).toMatchObject({ verdict: 'READY', findingCount: 0 });

  expect(f.findingsBySeverity).toEqual({ blocked: 2, drift: 1, todo: 1 });
  // The `system`-subject backup finding isn't attributable to a module.
  expect(f.systemFindings.map((s) => s.subject)).toEqual(['system']);
});

// ---- tool adapters over a fake transport ----

const CONFIG: Config = {
  server: 'celilo-mgr',
  defaultUser: 'peba',
  roKeyPath: '/keys/ro',
  rwKeyPath: '/keys/rw',
};

/**
 * Fake ssh transport that answers each round trip by its argv: emits the matching
 * JSON as a single `log` line (which runRemoteCapture captures verbatim), so the
 * two-read gather (audit --json → module list --json) resolves without SSH.
 */
function keyedTransport(sink: { argvs: string[][] }): RemoteTransport {
  const encoder = new TextEncoder();
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const stdout = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
  });
  const payloadFor = (argv: string[]): string => {
    if (argv.join(' ') === 'audit --json') return JSON.stringify(REPORT);
    if (argv.join(' ') === 'module list --json') return JSON.stringify({ modules: MODULES });
    return '{}';
  };
  return {
    stdin: {
      write(chunk: string) {
        const msg = JSON.parse(chunk.trim());
        if (msg.type === 'command') {
          sink.argvs.push(msg.argv);
          for (const obj of [
            { type: 'ready', protocolVersion: 1 },
            { type: 'log', message: payloadFor(msg.argv) },
            { type: 'result', success: true, exitCode: 0 },
          ]) {
            controller.enqueue(encoder.encode(`${JSON.stringify(obj)}\n`));
          }
          controller.close();
        }
      },
    },
    stdout,
    kill() {},
    exited: Promise.resolve(0),
  };
}

async function connect(
  config: Config,
  openTransport?: (dest: string) => RemoteTransport,
): Promise<Client> {
  const { server } = createServer(config, {
    registry: [],
    state: { providers: [] },
    openTransport,
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test', version: '0' });
  await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
  return client;
}

function parseResult(res: unknown): unknown {
  return JSON.parse((res as { content: Array<{ text: string }> }).content[0].text);
}

test('the composite tools are registered', async () => {
  const client = await connect(CONFIG);
  const names = (await client.listTools()).tools.map((t) => t.name);
  expect(names).toContain('celilo_assess_module');
  expect(names).toContain('celilo_fleet_status');
  await client.close();
});

test('celilo_assess_module gathers audit + roster over RO and correlates', async () => {
  const sink = { argvs: [] as string[][] };
  const client = await connect(CONFIG, () => keyedTransport(sink));
  const res = await client.callTool({
    name: 'celilo_assess_module',
    arguments: { module_id: 'caddy' },
  });
  expect(sink.argvs).toEqual([
    ['audit', '--json'],
    ['module', 'list', '--json'],
  ]);
  expect(parseResult(res)).toMatchObject({
    moduleId: 'caddy',
    installed: true,
    verdict: 'BLOCKED',
  });
  await client.close();
});

test('celilo_fleet_status rolls up the whole fleet', async () => {
  const sink = { argvs: [] as string[][] };
  const client = await connect(CONFIG, () => keyedTransport(sink));
  const res = await client.callTool({ name: 'celilo_fleet_status', arguments: {} });
  expect(parseResult(res)).toMatchObject({
    verdict: 'BLOCKED',
    findingsBySeverity: { blocked: 2, drift: 1, todo: 1 },
  });
  await client.close();
});

test('the composite tools fail closed without an RO key', async () => {
  const client = await connect({ server: 's', defaultUser: 'u', rwKeyPath: '/rw' });
  const res = await client.callTool({ name: 'celilo_fleet_status', arguments: {} });
  expect(res.isError).toBe(true);
  expect((res.content as Array<{ text: string }>)[0].text).toContain('auth setup');
  await client.close();
});
