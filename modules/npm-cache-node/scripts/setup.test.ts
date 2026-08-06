import { describe, expect, test } from 'bun:test';
import { createSilentLogger } from '@celilo/capabilities';
import type { DnsRegistrarCapability, RegisterHostRequest } from '@celilo/capabilities';
import { registerPublicDns } from './setup';

/**
 * The invariant here is a single negative: this module must NEVER hand
 * `dns_registrar.registerHost` an `ip`.
 *
 * Omitting it makes the registrar record the update request's SOURCE address,
 * which tracks a changing ISP assignment on its own. Passing a computed copy
 * pins the ledger row, and `refresh_registrations` then republishes that frozen
 * value on every tick — overwriting a correct record with a dead one.
 *
 * This module did pass `public_web.getServerIp()` (celilo#626). The cost of
 * that shape, measured: five public names dark including the apt repo and the
 * module registry, and a prior instance where git-ssh.git.celilo.computer
 * pointed at an address answering nothing for 33 days across ~3,100
 * "successful" republishes.
 *
 * The reason this is a unit test and not an e2e: e2e starts from an empty
 * database, so it can only ever prove the FORWARD invariant on freshly written
 * rows. The existing gate (celilo-website/e2e/website-deploy-new-hostname,
 * stages 4-5) does exactly that and passed throughout the outage. A pinned row
 * is a property of the CALL, so the call is where it has to be asserted.
 */
function captureRegistrar(): {
  dns_registrar: DnsRegistrarCapability;
  calls: RegisterHostRequest[];
} {
  const calls: RegisterHostRequest[] = [];
  const dns_registrar = {
    async registerHost(request: RegisterHostRequest) {
      calls.push(request);
      return {
        success: true as const,
        outputs: { registered_ip: '203.0.113.10' },
      };
    },
  } as unknown as DnsRegistrarCapability;
  return { dns_registrar, calls };
}

describe('npm-cache-node registerPublicDns', () => {
  test('never sends an ip — the registrar must detect the source address', async () => {
    const { dns_registrar, calls } = captureRegistrar();

    await registerPublicDns({
      logger: createSilentLogger(),
      dns_registrar,
      fqdn: 'npm.example.net',
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]?.fqdn).toBe('npm.example.net');
    // Not `toBeUndefined()` on a property that must be absent: an explicit
    // `ip: undefined` would satisfy that and still be a caller deciding to
    // supply one. The key itself must not be present.
    expect(Object.hasOwn(calls[0] ?? {}, 'ip')).toBe(false);
  });

  test('reports the address the registrar actually published', async () => {
    const { dns_registrar } = captureRegistrar();
    const lines: string[] = [];
    const logger = { ...createSilentLogger(), success: (m: string) => lines.push(m) };

    await registerPublicDns({ logger, dns_registrar, fqdn: 'npm.example.net' });

    // Under source-IP detection the registrar's response is the ONLY place the
    // published value exists — this module cannot compute it, which is the point.
    expect(lines.join('\n')).toContain('203.0.113.10');
  });

  test('propagates MissingProviderInputError so the ensure interview can run', async () => {
    const err = new Error('managed_domain missing');
    err.name = 'MissingProviderInputError';
    const dns_registrar = {
      async registerHost() {
        throw err;
      },
    } as unknown as DnsRegistrarCapability;

    expect(
      registerPublicDns({
        logger: createSilentLogger(),
        dns_registrar,
        fqdn: 'npm.example.net',
      }),
    ).rejects.toThrow('managed_domain missing');
  });
});
