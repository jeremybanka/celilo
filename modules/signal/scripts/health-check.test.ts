/**
 * Signal transport health.
 *
 * The distinction under test is the one that decides whether an operator's
 * first deploy looks broken, and whether a dead channel stays quiet:
 *
 *   never linked  a fresh install waiting on the QR scan nobody can automate.
 *                 Expected. Degraded, not unhealthy.
 *   revoked       the transport used to work and can now send nothing.
 *                 Silent from the outside — HTTP still answers perfectly.
 *   unreachable   the daemon is not there at all.
 */

import { describe, expect, test } from 'bun:test';
import type { HealthCheckOutput } from '@celilo/capabilities';
import { rpcEndpoint, runSignalHealthCheck } from './health-check';
import type { JsonRpcTransport } from './signal-rpc';

const ACCOUNT = '+15551234567';

function rpcReturning(payload: unknown): { transport: JsonRpcTransport } & Record<string, unknown> {
  return {
    endpoint: 'http://signal.test:8080/api/v1/rpc',
    account: ACCOUNT,
    transport: (async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify(payload),
    })) as JsonRpcTransport,
  };
}

const itemNamed = (output: HealthCheckOutput, name: string) =>
  output.checks.find((c) => c.name === name);

describe('signal health check', () => {
  test('a linked account is healthy', async () => {
    const output = await runSignalHealthCheck(
      // biome-ignore lint/suspicious/noExplicitAny: test double for the RPC shape
      rpcReturning({ result: [{ number: ACCOUNT }] }) as any,
    );

    expect(output.status).toBe('healthy');
    expect(itemNamed(output, 'account_linked')?.status).toBe('pass');
  });

  // Failing this would mean every operator's first signal deploy reports a
  // broken transport, which trains them to ignore the check that matters.
  test('a never-linked device is DEGRADED, not unhealthy', async () => {
    // biome-ignore lint/suspicious/noExplicitAny: test double for the RPC shape
    const output = await runSignalHealthCheck(rpcReturning({ result: [] }) as any);

    expect(output.status).toBe('degraded');
    expect(itemNamed(output, 'account_linked')?.status).toBe('warn');
    expect(itemNamed(output, 'account_linked')?.message).toContain('not linked yet');
  });

  // The case worth paging for: it answers HTTP and can send nothing.
  test('a revoked link is UNHEALTHY', async () => {
    const output = await runSignalHealthCheck(
      // biome-ignore lint/suspicious/noExplicitAny: test double for the RPC shape
      rpcReturning({ result: [{ number: '+19998887777' }] }) as any,
    );

    expect(output.status).toBe('unhealthy');
    expect(itemNamed(output, 'account_linked')?.status).toBe('fail');
    expect(itemNamed(output, 'account_linked')?.message).toContain('no longer valid');
  });
});

describe('rpcEndpoint', () => {
  const system = {
    name: 'signal',
    hostname: 'signal',
    ipv4_address: '192.168.0.60',
    zone: 'internal',
    infrastructure: { type: 'machine' as const },
  };

  test('addresses the system the module deployed onto', () => {
    // biome-ignore lint/suspicious/noExplicitAny: partial DeployedSystem is enough here
    expect(rpcEndpoint([system] as any, 8080)).toBe('http://192.168.0.60:8080/api/v1/rpc');
  });

  // Reading the address from config yielded "http://undefined:8080" and every
  // check reporting the daemon unreachable — a failure that looks like a
  // broken transport and is really a missing deployment.
  test('refuses to guess when nothing is deployed', () => {
    expect(() => rpcEndpoint([], 8080)).toThrow(/no deployed system/);
  });
});

describe('rpcEndpoint', () => {
  const deployed = [{ ipv4_address: '10.0.120.11' }] as never;

  test('derives the address from the deployed system', () => {
    expect(rpcEndpoint(deployed, 8080)).toBe('http://10.0.120.11:8080/api/v1/rpc');
  });

  // The case celilo did not provision the daemon: an operator already running
  // signal-cli points celilo at it instead of surrendering a machine.
  test('an explicit rpc_endpoint wins over the deployed system', () => {
    expect(rpcEndpoint(deployed, 8080, 'http://192.168.0.91:8080/api/v1/rpc')).toBe(
      'http://192.168.0.91:8080/api/v1/rpc',
    );
  });

  test('an explicit rpc_endpoint works with NO deployed system at all', () => {
    expect(rpcEndpoint([], 8080, 'http://192.168.0.91:8080/api/v1/rpc')).toBe(
      'http://192.168.0.91:8080/api/v1/rpc',
    );
  });

  // Blank config must not be mistaken for an override and silently produce ''.
  test.each(['', '   '])('a blank override (%p) falls back to the deployed system', (blank) => {
    expect(rpcEndpoint(deployed, 8080, blank)).toBe('http://10.0.120.11:8080/api/v1/rpc');
  });

  test('no system and no override names both ways out', () => {
    expect(() => rpcEndpoint([], 8080)).toThrow(/rpc_endpoint/);
  });
});

describe('what the checks claim', () => {
  const ok: JsonRpcTransport = async () => ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify({ result: [{ number: '+15551234567' }] }),
  });

  // The rename is the fix. For a week this module reported daemon_responding
  // while every receive was REFUSED — the name invited "the transport works"
  // and the check only ever proved "the socket answered".
  test('the endpoint check is named for what it proves, not for the transport', async () => {
    const out = await runSignalHealthCheck({
      endpoint: 'http://x/api/v1/rpc',
      account: '+15551234567',
      transport: ok,
    });
    const names = out.checks.map((c) => c.name);
    expect(names).toContain('rpc_endpoint_answers');
    expect(names).not.toContain('daemon_responding');
  });

  // A passing check must not let a reader infer readability.
  test('it says out loud that it does not prove replies can be read', async () => {
    const out = await runSignalHealthCheck({
      endpoint: 'http://x/api/v1/rpc',
      account: '+15551234567',
      transport: ok,
    });
    const endpoint = out.checks.find((c) => c.name === 'rpc_endpoint_answers');
    expect(endpoint?.message).toMatch(/does NOT prove replies can be read/);
  });

  // The destructive-probe trap: this hook must never call receive. A probe on
  // a 15m interval would DRAIN the queue and eat the operator's ack, and it is
  // destructive only when the transport is HEALTHY (#541).
  test('never calls receive — a probe would eat the reply it is checking for', async () => {
    const methods: string[] = [];
    const spy: JsonRpcTransport = async (_url, init) => {
      methods.push(JSON.parse(String(init.body)).method);
      return { ok: true, status: 200, text: async () => JSON.stringify({ result: [] }) };
    };
    await runSignalHealthCheck({
      endpoint: 'http://x/api/v1/rpc',
      account: '+15551234567',
      transport: spy,
    });
    expect(methods).not.toContain('receive');
  });
});
