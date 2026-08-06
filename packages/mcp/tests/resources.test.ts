import { expect, test } from 'bun:test';
import type { RemoteTransport } from '@celilo/core';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { Config } from '../src/config';
import { createServer } from '../src/server';

/** Same fake ssh transport as server.test.ts: plays a ready→log→result script. */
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

async function connect(
  config: Config,
  openTransport?: (dest: string) => RemoteTransport,
): Promise<Client> {
  // Resources/prompts don't depend on the registry, so an empty one is fine.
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

const CONFIG: Config = {
  server: 'celilo-mgr',
  defaultUser: 'peba',
  roKeyPath: '/keys/ro',
  rwKeyPath: '/keys/rw',
};

test('shipped docs + live resources are listed', async () => {
  const client = await connect(CONFIG);
  const { resources } = await client.listResources();
  const uris = resources.map((r) => r.uri);
  expect(uris).toContain('celilo://docs/subsystems');
  expect(uris).toContain('celilo://docs/core-modules');
  expect(uris).toContain('celilo://docs/glossary');
  expect(uris).toContain('celilo://live/modules');
  expect(uris).toContain('celilo://live/capabilities');
  expect(uris).toContain('celilo://live/status');
  expect(uris).toContain('celilo://live/events');
  await client.close();
});

test('a shipped doc resource reads the real markdown', async () => {
  const client = await connect(CONFIG);
  const res = await client.readResource({ uri: 'celilo://docs/glossary' });
  const text = (res.contents[0] as { text: string }).text;
  expect(text).toContain('Glossary');
  expect(res.contents[0].mimeType).toBe('text/markdown');
  await client.close();
});

test('a live resource does the RO round trip', async () => {
  const sink: { commandArgv?: string[] } = {};
  const client = await connect(CONFIG, () =>
    fakeTransport(
      [
        { type: 'ready', protocolVersion: 1 },
        { type: 'log', message: 'caddy: deployed' },
        { type: 'result', success: true, exitCode: 0 },
      ],
      sink,
    ),
  );
  const res = await client.readResource({ uri: 'celilo://live/modules' });
  expect(sink.commandArgv).toEqual(['module', 'list']);
  const text = (res.contents[0] as { text: string }).text;
  expect(text).toContain('caddy: deployed');
  await client.close();
});

test('a live resource explains when no RO key is configured', async () => {
  const client = await connect({ server: 's', defaultUser: 'u' });
  const res = await client.readResource({ uri: 'celilo://live/status' });
  const text = (res.contents[0] as { text: string }).text;
  expect(text).toContain('auth setup');
  await client.close();
});
