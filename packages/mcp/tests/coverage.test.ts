/**
 * Tool-surface Coverage Gate (design D3, mirrors completion/coverage.test.ts).
 *
 * Asserts that EVERY runnable leaf in the (bundled) command registry maps to a
 * generated MCP tool, so the surface can't silently drift from the API. The live
 * server fetches its own registry at runtime; this gate uses the bundled snapshot
 * to prove the *generator* covers 100% of leaves.
 */

import { expect, test } from 'bun:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { COMMANDS } from '@celilo/core';
import type { Config } from '../src/config';
import { createServer } from '../src/server';
import { flattenLeaves, groupSurfaced, toolName } from '../src/tools-from-registry';

const CONFIG: Config = {
  server: 'celilo-mgr',
  defaultUser: 'peba',
  roKeyPath: '/keys/ro',
  rwKeyPath: '/keys/rw',
};

// A state where every provider-gated group is satisfied, so nothing is hidden
// and the gate sees the full surface. Keep in sync with GROUP_PRECONDITIONS.
const ALL_ON = { providers: ['proxmox'] };

async function listToolNames(): Promise<Set<string>> {
  const { server } = createServer(CONFIG, { registry: COMMANDS, state: ALL_ON });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test', version: '0' });
  await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
  const names = new Set((await client.listTools()).tools.map((t) => t.name));
  await client.close();
  return names;
}

test('every registry leaf maps to a generated tool (100% coverage)', async () => {
  const names = await listToolNames();
  const leaves = flattenLeaves(COMMANDS);

  const missing = leaves
    .filter((l) => groupSurfaced(l.path[0], ALL_ON))
    .map((l) => toolName(l.path))
    .filter((name) => !names.has(name));

  expect(
    missing,
    `Registry leaves without a generated tool: ${missing.join(', ')}`,
  ).toEqual([]);
});

test('tool names are unique (no two leaves collide)', () => {
  const names = flattenLeaves(COMMANDS).map((l) => toolName(l.path));
  const dupes = names.filter((n, i) => names.indexOf(n) !== i);
  expect(dupes, `Colliding tool names: ${[...new Set(dupes)].join(', ')}`).toEqual([]);
});

test('the celilo_run escape hatch is always present', async () => {
  const names = await listToolNames();
  expect(names.has('celilo_run')).toBe(true);
});
