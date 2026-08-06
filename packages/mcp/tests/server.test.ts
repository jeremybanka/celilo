import { expect, test } from 'bun:test';
import type { CommandDef, RemoteTransport } from '@celilo/core';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { ToolListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js';
import type { Config } from '../src/config';
import type { FleetState } from '../src/registry-fetch';
import { createServer } from '../src/server';

/**
 * Fake ssh transport: records the command + identity sent, then plays a server
 * script (ready → log → result) so the whole MCP tool → runRemoteClient chain
 * runs without real SSH.
 */
function fakeTransport(
  script: unknown[],
  sink: { commandArgv?: string[]; identity?: string },
): RemoteTransport {
  const encoder = new TextEncoder();
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const stdout = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
  });
  return {
    stdin: {
      write(chunk: string) {
        const msg = JSON.parse(chunk.trim());
        if (msg.type === 'command') {
          sink.commandArgv = msg.argv;
          for (const obj of script) {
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

const OK_SCRIPT = [
  { type: 'ready', protocolVersion: 1 },
  { type: 'log', message: 'system: healthy' },
  { type: 'result', success: true, exitCode: 0 },
];

const REGISTRY: CommandDef[] = [
  { name: 'status', description: 'Show status' },
  {
    name: 'module',
    description: 'Manage modules',
    subcommands: [
      { name: 'list', description: 'List modules' },
      {
        name: 'deploy',
        description: 'Deploy a module',
        args: [{ name: 'module-id', description: 'Module ID' }],
      },
    ],
  },
  {
    name: 'proxmox',
    description: 'Proxmox introspection',
    subcommands: [
      {
        name: 'node',
        description: 'Nodes',
        subcommands: [{ name: 'list', description: 'List nodes' }],
      },
    ],
  },
];

const CONFIG: Config = {
  server: 'celilo-mgr',
  defaultUser: 'peba',
  roKeyPath: '/keys/ro',
  rwKeyPath: '/keys/rw',
};

async function connect(
  config: Config,
  state: FleetState,
  openTransport?: (dest: string) => RemoteTransport,
): Promise<{ client: Client; refresh: (s: FleetState) => void }> {
  const { server, refresh } = createServer(config, { registry: REGISTRY, state, openTransport });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test', version: '0' });
  await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
  return { client, refresh };
}

test('tools are generated from the registry, grouped and named', async () => {
  const { client } = await connect(CONFIG, { providers: ['proxmox'] });
  const names = (await client.listTools()).tools.map((t) => t.name);
  expect(names).toContain('celilo_status');
  expect(names).toContain('celilo_module_list');
  expect(names).toContain('celilo_module_deploy');
  expect(names).toContain('celilo_proxmox_node_list');
  expect(names).toContain('celilo_run');
  await client.close();
});

test('a read tool routes through the RO key; a write tool through the RW key', async () => {
  const sink: { commandArgv?: string[]; identity?: string } = {};
  // We can't see the identity file through the InMemory pair, but we assert the
  // argv round-trips; RO/RW selection is covered by the missing-key tests below.
  const { client } = await connect(CONFIG, { providers: [] }, () => fakeTransport(OK_SCRIPT, sink));
  const res = await client.callTool({ name: 'celilo_module_list', arguments: {} });
  expect(sink.commandArgv).toEqual(['module', 'list']);
  const payload = JSON.parse((res.content as Array<{ text: string }>)[0].text);
  expect(payload.success).toBe(true);
  expect(payload.output).toContain('system: healthy');
  await client.close();
});

test('positional args + flags reconstruct the argv', async () => {
  const sink: { commandArgv?: string[] } = {};
  const { client } = await connect(CONFIG, { providers: [] }, () => fakeTransport(OK_SCRIPT, sink));
  await client.callTool({ name: 'celilo_module_deploy', arguments: { 'module-id': 'caddy' } });
  expect(sink.commandArgv).toEqual(['module', 'deploy', 'caddy']);
  await client.close();
});

test('celilo_run runs a validated argv', async () => {
  const sink: { commandArgv?: string[] } = {};
  const { client } = await connect(CONFIG, { providers: [] }, () => fakeTransport(OK_SCRIPT, sink));
  await client.callTool({ name: 'celilo_run', arguments: { args: ['module', 'list'] } });
  expect(sink.commandArgv).toEqual(['module', 'list']);
  await client.close();
});

test('a write tool errors when no RW key is configured', async () => {
  const { client } = await connect(
    { server: 's', defaultUser: 'u', roKeyPath: '/ro' },
    { providers: [] },
  );
  const res = await client.callTool({
    name: 'celilo_module_deploy',
    arguments: { 'module-id': 'x' },
  });
  expect(res.isError).toBe(true);
  expect((res.content as Array<{ text: string }>)[0].text).toContain('auth setup');
  await client.close();
});

test('a read tool errors when no RO key is configured', async () => {
  const { client } = await connect(
    { server: 's', defaultUser: 'u', rwKeyPath: '/rw' },
    { providers: [] },
  );
  const res = await client.callTool({ name: 'celilo_status', arguments: {} });
  expect(res.isError).toBe(true);
  expect((res.content as Array<{ text: string }>)[0].text).toContain('auth setup');
  await client.close();
});

test('auto-detect hides proxmox tools until a proxmox service is configured', async () => {
  const { client, refresh } = await connect(CONFIG, { providers: [] });
  expect((await client.listTools()).tools.map((t) => t.name)).not.toContain(
    'celilo_proxmox_node_list',
  );

  // A client notified of list_changed re-lists; surface should now include proxmox.
  refresh({ providers: ['proxmox'] });
  expect((await client.listTools()).tools.map((t) => t.name)).toContain('celilo_proxmox_node_list');

  // …and hide again when the service goes away.
  refresh({ providers: [] });
  expect((await client.listTools()).tools.map((t) => t.name)).not.toContain(
    'celilo_proxmox_node_list',
  );
  await client.close();
});

test('refresh emits tools/list_changed on a surface change', async () => {
  const { client, refresh } = await connect(CONFIG, { providers: [] });
  let notified = 0;
  client.setNotificationHandler(ToolListChangedNotificationSchema, () => {
    notified += 1;
  });
  refresh({ providers: ['proxmox'] });
  // Give the in-memory transport a tick to deliver the notification.
  await new Promise((r) => setTimeout(r, 10));
  expect(notified).toBeGreaterThan(0);
  await client.close();
});

/**
 * Fake transport that asks one interview question. If the client answers, the
 * command finishes; if it says `unanswerable`, the server parks and replies
 * `blocked` — so the whole MCP tool → runRemoteClient → park chain runs.
 */
function interviewTransport(sink: {
  answer?: { value: unknown };
  unanswerable?: { id: string; reason: string };
}): RemoteTransport {
  const encoder = new TextEncoder();
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const stdout = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
  });
  const push = (obj: unknown) => controller.enqueue(encoder.encode(`${JSON.stringify(obj)}\n`));
  return {
    stdin: {
      write(chunk: string) {
        const msg = JSON.parse(chunk.trim());
        if (msg.type === 'command') {
          push({ type: 'ready', protocolVersion: 1 });
          push({
            type: 'interview',
            id: 'q1',
            scope: 'module-upgrade:iptables',
            key: 'apply_breaking',
            kind: 'confirm',
            message: 'Apply breaking update for iptables (1.0.2+9 → 2.0.0+1)?',
            defaultValue: 'false',
          });
        }
        if (msg.type === 'answer') {
          sink.answer = { value: msg.value };
          push({ type: 'result', success: true, exitCode: 0 });
          controller.close();
        }
        if (msg.type === 'unanswerable') {
          sink.unanswerable = { id: msg.id, reason: msg.reason };
          push({
            type: 'blocked',
            sessionId: 'sess-1',
            eventId: '42',
            question: 'Apply breaking update for iptables (1.0.2+9 → 2.0.0+1)?',
            key: 'module-upgrade:iptables.apply_breaking',
          });
          controller.close();
        }
      },
    },
    stdout,
    kill() {},
    exited: Promise.resolve(0),
  };
}

// FIX 2: an agent driving a rollout already knows the answer — it was tasked
// with the upgrade. `answers` is how it says so, with no human in the loop.
test('a mutating tool answers a mid-run interview from its `answers` input', async () => {
  const sink: { answer?: { value: unknown }; unanswerable?: { id: string; reason: string } } = {};
  const { client } = await connect(CONFIG, { providers: [] }, () => interviewTransport(sink));
  const res = await client.callTool({
    name: 'celilo_module_deploy',
    arguments: {
      'module-id': 'iptables',
      answers: { 'module-upgrade:iptables.apply_breaking': true },
    },
  });
  expect(sink.answer).toEqual({ value: true });
  expect(JSON.parse((res.content as Array<{ text: string }>)[0].text).success).toBe(true);
  await client.close();
});

/**
 * With no pre-staged answer the command PARKS — it does not fail, is not
 * declined, and the tool call does not hang (celilo#609). The driver is handed
 * what it needs to get the question decided by someone who can decide it.
 */
test('with no pre-staged answer the tool returns blocked — never an answer, never a decline', async () => {
  const sink: { answer?: { value: unknown }; unanswerable?: { id: string; reason: string } } = {};
  const { client } = await connect(CONFIG, { providers: [] }, () => interviewTransport(sink));
  const res = await client.callTool({
    name: 'celilo_module_deploy',
    arguments: { 'module-id': 'iptables' },
  });

  // The query was never resolved — that is what leaves it answerable.
  expect(sink.answer).toBeUndefined();
  expect(sink.unanswerable?.reason).toContain('module-upgrade:iptables.apply_breaking');

  const payload = JSON.parse((res.content as Array<{ text: string }>)[0].text);
  expect(payload.blocked).toEqual({
    sessionId: 'sess-1',
    eventId: '42',
    question: 'Apply breaking update for iptables (1.0.2+9 → 2.0.0+1)?',
    key: 'module-upgrade:iptables.apply_breaking',
  });
  // Parked is not failed: the driver must not read this as a refusal.
  expect(res.isError).toBeFalsy();
  await client.close();
});

test('celilo_session_attach and celilo_session_cancel are offered', async () => {
  const { client } = await connect(CONFIG, { providers: [] });
  const names = (await client.listTools()).tools.map((t) => t.name);
  expect(names).toContain('celilo_session_attach');
  expect(names).toContain('celilo_session_cancel');
  await client.close();
});

test('`answers` is offered on mutating tools and omitted from read-only ones', async () => {
  const { client } = await connect(CONFIG, { providers: [] });
  const tools = (await client.listTools()).tools;
  const props = (name: string) =>
    Object.keys((tools.find((t) => t.name === name)?.inputSchema.properties ?? {}) as object);
  expect(props('celilo_module_deploy')).toContain('answers');
  expect(props('celilo_run')).toContain('answers');
  expect(props('celilo_module_list')).not.toContain('answers');
  await client.close();
});
