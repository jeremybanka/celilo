import { describe, expect, test } from 'bun:test';
import { createSilentLogger } from '@celilo/capabilities';
import type { DnsInternalCapability } from '@celilo/capabilities';
import type { KnotUnboundInternalConfig } from '../celilo/types';
import { knotOnSystemEvent } from './on-system-event';

/**
 * Provider parity with technitium: the knot per-system bridge must also write
 * system identity under the `infra` namespace so it never collides with
 * public_web service hostnames (apps/celilo/designs/SYSTEM_DNS_INFRA_NAMESPACE.md,
 * ISS-0101).
 */
function recordingDns() {
  const registered: Array<{ host: string; value: string }> = [];
  const deleted: Array<{ host: string; value: string }> = [];
  const cap = {
    async registerRecord({ host, value }: { host: string; value: string }) {
      registered.push({ host, value });
    },
    async deleteRecord({ host, value }: { host: string; value: string }) {
      deleted.push({ host, value });
    },
  } as unknown as DnsInternalCapability;
  return { cap, registered, deleted };
}

const config = {
  domain: 'iamtheinternet.org',
  managed_domains: ['celilo.computer'],
} as unknown as KnotUnboundInternalConfig;

describe('knotOnSystemEvent — infra namespace (ISS-0101)', () => {
  test('register writes <hostname>.infra.<domain> for every authoritative zone', async () => {
    const { cap, registered } = recordingDns();
    await knotOnSystemEvent({
      config,
      inputs: { hostname: 'www', target_ip: '10.0.10.10', op: 'register' },
      capabilities: { dns_internal: cap },
      logger: createSilentLogger(),
    });
    expect(registered.map((r) => r.host).sort()).toEqual([
      'www.infra.celilo.computer',
      'www.infra.iamtheinternet.org',
    ]);
    for (const r of registered) {
      expect(r.value).toBe('10.0.10.10');
      expect(r.host).toContain('.infra.');
    }
  });

  test('a caddy host named "www" never writes the public www.<domain> record', async () => {
    const { cap, registered } = recordingDns();
    await knotOnSystemEvent({
      config,
      inputs: { hostname: 'www', target_ip: '10.0.10.10', op: 'register' },
      capabilities: { dns_internal: cap },
      logger: createSilentLogger(),
    });
    expect(registered.some((r) => r.host === 'www.iamtheinternet.org')).toBe(false);
    expect(registered.some((r) => r.host === 'www.celilo.computer')).toBe(false);
  });

  test('deregister deletes the same infra-namespaced FQDNs', async () => {
    const { cap, deleted } = recordingDns();
    await knotOnSystemEvent({
      config,
      inputs: { hostname: 'www', target_ip: '10.0.10.10', op: 'deregister' },
      capabilities: { dns_internal: cap },
      logger: createSilentLogger(),
    });
    expect(deleted.map((r) => r.host).sort()).toEqual([
      'www.infra.celilo.computer',
      'www.infra.iamtheinternet.org',
    ]);
  });
});
