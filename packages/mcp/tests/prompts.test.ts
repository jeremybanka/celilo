import { expect, test } from 'bun:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { Config } from '../src/config';
import { createServer } from '../src/server';

async function connect(config: Config): Promise<Client> {
  const { server } = createServer(config, { registry: [], state: { providers: [] } });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test', version: '0' });
  await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
  return client;
}

const CONFIG: Config = { server: 's', defaultUser: 'u', roKeyPath: '/keys/ro' };

test('the guided prompts are registered', async () => {
  const client = await connect(CONFIG);
  const { prompts } = await client.listPrompts();
  expect(prompts.map((p) => p.name).sort()).toEqual([
    'assess-fleet-health',
    'deploy-a-module',
    // Added with alerting: an agent should be able to walk an operator through
    // setup rather than improvising the CLI shape.
    'set-up-alerting',
    // The deliberate stand-in for a `module replace` command, which celilo does
    // not have: the pause → remove → install → unpause runbook has to exist as
    // instructions an agent can follow unaided (module-pause-lifecycle D8).
    'swap-a-capability-provider',
    'troubleshoot-failed-deploy',
    'upgrade-apt-packages',
    'upgrade-npm-modules',
  ]);
  await client.close();
});

test('deploy-a-module interpolates the module argument', async () => {
  const client = await connect(CONFIG);
  const res = await client.getPrompt({ name: 'deploy-a-module', arguments: { module: 'caddy' } });
  const text = (res.messages[0].content as { text: string }).text;
  expect(text).toContain('caddy');
  expect(text).toContain('celilo://docs/core-modules');
  await client.close();
});

test('assess-fleet-health needs no arguments', async () => {
  const client = await connect(CONFIG);
  const res = await client.getPrompt({ name: 'assess-fleet-health' });
  const text = (res.messages[0].content as { text: string }).text;
  expect(text).toContain('celilo://live/status');
  await client.close();
});
