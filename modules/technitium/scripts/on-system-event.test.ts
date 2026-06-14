import { describe, expect, test } from 'bun:test';
import { createSilentLogger } from '@celilo/capabilities';
import type { DnsInternalCapability } from '@celilo/capabilities';
import type { TechnitiumConfig } from '../celilo/types';
import { technitiumOnSystemEvent } from './on-system-event';

/**
 * Records every registerRecord / deleteRecord call so the test can assert the
 * exact FQDN the per-system bridge writes. The bug behind ISS-0101 was that the
 * bridge wrote `<hostname>.<domain>` — colliding with public_web's `www.<domain>`
 * — so these tests pin the `infra` namespace
 * (apps/celilo/designs/SYSTEM_DNS_INFRA_NAMESPACE.md).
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
} as unknown as TechnitiumConfig;

describe('technitiumOnSystemEvent — infra namespace (ISS-0101)', () => {
  test('register writes <hostname>.infra.<domain> for every authoritative zone', async () => {
    const { cap, registered } = recordingDns();
    await technitiumOnSystemEvent({
      config,
      inputs: { hostname: 'www', target_ip: '10.0.10.10', op: 'register' },
      capabilities: { dns_internal: cap },
      logger: createSilentLogger(),
    });
    expect(registered.map((r) => r.host).sort()).toEqual([
      'www.infra.celilo.computer',
      'www.infra.iamtheinternet.org',
    ]);
    // The container IP — NOT a public hostname — and never the bare
    // `www.<domain>` that public_web owns at natIp.
    for (const r of registered) {
      expect(r.value).toBe('10.0.10.10');
      expect(r.host).toContain('.infra.');
    }
  });

  test('a caddy host named "www" never writes the public www.<domain> record', async () => {
    const { cap, registered } = recordingDns();
    await technitiumOnSystemEvent({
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
    await technitiumOnSystemEvent({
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
