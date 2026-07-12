import { expect, test } from 'bun:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { RemoteTransport } from '@celilo/core';
import type { Config } from '../src/config';
import { createServer } from '../src/server';

/**
 * Fake ssh transport: records the command sent, then plays a server script
 * (ready → log → result) so the whole MCP tool → runRemoteClient chain runs
 * without real SSH.
 */
function fakeTransport(script: unknown[], sink: { commandArgv?: string[] }): RemoteTransport {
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

async function connectClient(
  config: Config,
  openTransport?: (dest: string) => RemoteTransport,
): Promise<Client> {
  const server = createServer(config, openTransport ? { openTransport } : {});
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test', version: '0' });
  await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
  return client;
}

const CONFIG: Config = {
  server: 'celilo-mgr',
  defaultUser: 'peba',
  roKeyPath: '/keys/ro',
  rwKeyPath: '/keys/rw',
};

test('celilo_status is listed', async () => {
  const client = await connectClient(CONFIG);
  const { tools } = await client.listTools();
  expect(tools.map((t) => t.name)).toContain('celilo_status');
  await client.close();
});

test('celilo_status does the round trip and returns a structured result', async () => {
  const sink: { commandArgv?: string[] } = {};
  const client = await connectClient(CONFIG, () =>
    fakeTransport(
      [
        { type: 'ready', protocolVersion: 1 },
        { type: 'log', message: 'system: healthy' },
        { type: 'result', success: true, exitCode: 0 },
      ],
      sink,
    ),
  );

  const result = await client.callTool({ name: 'celilo_status', arguments: {} });

  // Read tool ran the `status` verb (routes through the RO key path).
  expect(sink.commandArgv).toEqual(['status']);

  const text = (result.content as Array<{ type: string; text: string }>)[0].text;
  const payload = JSON.parse(text);
  expect(payload.success).toBe(true);
  expect(payload.exitCode).toBe(0);
  expect(payload.output).toContain('system: healthy');
  expect(result.isError).toBeFalsy();
  await client.close();
});

test('celilo_status errors when no RO key is configured', async () => {
  const client = await connectClient({ server: 's', defaultUser: 'u' });
  const result = await client.callTool({ name: 'celilo_status', arguments: {} });
  expect(result.isError).toBe(true);
  const text = (result.content as Array<{ type: string; text: string }>)[0].text;
  expect(text).toContain('auth setup');
  await client.close();
});
