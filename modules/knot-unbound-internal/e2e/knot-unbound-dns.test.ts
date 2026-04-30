/**
 * Knot + Unbound Internal DNS Test
 *
 * Deploys the knot-unbound-internal module in isolation and verifies:
 *   1. Knot authoritative DNS running on port 5353
 *   2. Unbound recursive resolver running on port 53
 *   3. nsupdate (RFC 2136) can register/delete A records via TSIG
 *   4. Internal zone resolves through Unbound after registration
 *
 * Replaces: technitium-pipeline for split-horizon DNS verification
 */

import { afterAll, describe, expect, test } from 'bun:test';
import { network, progress } from '@celilo/e2e';
import type { NetworkHandle } from '@celilo/e2e/types';

const DOMAIN = 'iamtheinternet.org';
const DNS_IP = '192.168.0.10';
const TSIG_KEY = 'Y2VsaWxvLWludGVybmFsLWRucy10ZXN0LWtleQ==';

describe('knot + unbound internal DNS', () => {
  let net: NetworkHandle;
  let stageError: string | null = null;

  function requireStage(stage: string) {
    if (stageError) {
      throw new Error(`Skipped: ${stage} stage failed — ${stageError}`);
    }
  }

  afterAll(async () => {
    await net?.stop();
  });

  test('start network and deploy knot-unbound-internal', async () => {
    try {
      net = await network()
        .internal({ 'dns-int': DNS_IP })
        .start();

      progress('adding machines', 'machines added');
      // --ssh-key-file points to the key injected into all e2e containers
      // zone auto-detected from IP, but --zone makes it explicit
      await net.celilo(
        `machine add ${DNS_IP} --ssh-user root --ssh-key-file /root/.ssh/id_ed25519`,
      );

      progress('importing modules', 'modules imported');
      await net.celilo('module import public-registry namecheap');
      await net.celilo('module import public-registry knot-unbound-internal');

      progress('configuring namecheap', 'namecheap configured');
      await net.celilo(`module config set namecheap domains '["${DOMAIN}"]'`);
      await net.celilo(
        `module secret set namecheap ddns_passwords '${JSON.stringify({ [DOMAIN]: 'test123' })}'`,
      );

      progress('deploying namecheap (registers dns_registrar capability)', 'namecheap deployed');
      await net.celilo('module deploy namecheap --no-interactive');

      progress('configuring knot-unbound-internal', 'knot configured');
      await net.celilo(`module secret set knot-unbound-internal tsig_key ${TSIG_KEY}`);
      await net.celilo('module config set knot-unbound-internal upstream_dns 100.100.0.1');
      // `domain` is required (manifest.yml: source: user, required: true)
      // since commit cea7aec renamed it from primary_zone — no more
      // auto-derivation from $capability:dns_registrar.primary_domain.
      // The user must commit a specific zone to this resolver explicitly.
      await net.celilo(`module config set knot-unbound-internal domain ${DOMAIN}`);

      // Diagnostic: show resolved config before deploy
      const configOut = await net.celilo('module show-config knot-unbound-internal', { check: false });
      console.log('[knot-unbound config pre-deploy]', configOut.stdout);

      progress('deploying knot-unbound-internal', 'knot-unbound-internal deployed');
      await net.celilo('module deploy knot-unbound-internal --no-interactive', 120_000);

      progress.done('knot-unbound-internal deployed');
    } catch (err) {
      stageError = `deploy: ${err instanceof Error ? err.message : String(err)}`;
      console.error('DEPLOY FAILED:', stageError);
      throw err;
    }
  }, 300_000);

  test('knot authoritative DNS responds on port 5353', async () => {
    requireStage('deploy');

    // kdig is available on dns-int (installed with knot-dnsutils package)
    progress('querying Knot SOA on port 5353', 'Knot responding');
    await net.waitFor(
      async () => {
        const result = await net.exec(
          'dns-int',
          `kdig @127.0.0.1 -p 5353 ${DOMAIN}. SOA +short +time=2`,
        );
        return result.exitCode === 0 && result.stdout.trim().length > 0;
      },
      30_000,
      'Knot authoritative DNS responding on port 5353',
    );

    // management has dig (from dnsutils) — use -p flag for port 5353
    progress('querying Knot from management', 'cross-container Knot query works');
    await net.waitFor(
      async () => {
        const result = await net.exec(
          'management',
          `dig @${DNS_IP} -p 5353 ${DOMAIN}. SOA +short +time=3`,
        );
        return result.exitCode === 0 && result.stdout.trim().length > 0;
      },
      30_000,
      'Management container can reach Knot on port 5353',
    );

    progress.done('Knot authoritative DNS operational');
  }, 60_000);

  test('unbound recursive resolver responds on port 53', async () => {
    requireStage('deploy');

    progress('querying Unbound on port 53', 'Unbound responding');
    await net.waitFor(
      async () => {
        const result = await net.exec(
          'dns-int',
          `dig @127.0.0.1 ${DOMAIN}. SOA +short +time=2`,
        );
        return result.exitCode === 0 && result.stdout.trim().length > 0;
      },
      30_000,
      'Unbound responding on port 53 for internal zone',
    );

    // Verify external forwarding works (recursive resolution)
    progress('verifying external DNS forwarding', 'external forwarding works');
    await net.waitFor(
      async () => {
        const result = await net.exec(
          'dns-int',
          'dig @127.0.0.1 ns1.park-your-domain.com +short +time=5',
        );
        return result.exitCode === 0 && result.stdout.includes('100.64.0.55');
      },
      30_000,
      'Unbound forwarding external queries to upstream',
    );

    progress.done('Unbound recursive resolver operational');
  }, 60_000);

  test('nsupdate registers A records via TSIG', async () => {
    requireStage('deploy');

    const testHost = `test-host.${DOMAIN}`;
    const testIp = '192.168.0.99';

    progress('registering A record via nsupdate', 'record registered');
    const updateResult = await net.exec(
      'management',
      `printf 'server ${DNS_IP} 5353\\nzone ${DOMAIN}.\\nupdate add ${testHost}. 300 A ${testIp}\\nsend\\n' | ` +
      `nsupdate -y hmac-sha256:celilo-key:${TSIG_KEY}`,
    );
    if (updateResult.exitCode !== 0) {
      throw new Error(
        `nsupdate failed (exit ${updateResult.exitCode}): ${updateResult.stderr || updateResult.stdout}`,
      );
    }

    // Verify record resolves through Unbound
    progress('verifying A record resolution through Unbound', 'record resolves');
    await net.waitFor(
      async () => {
        const result = await net.exec(
          'management',
          `dig @${DNS_IP} ${testHost}. A +short +time=3`,
        );
        return result.exitCode === 0 && result.stdout.trim() === testIp;
      },
      30_000,
      `${testHost} resolves to ${testIp} through Unbound`,
    );

    progress.done('nsupdate and split-horizon DNS resolution verified');
  }, 60_000);

  test('delete A record via nsupdate', async () => {
    requireStage('deploy');

    const testHost = `test-host.${DOMAIN}`;
    const testIp = '192.168.0.99';

    progress('deleting A record via nsupdate', 'record deleted');
    const deleteResult = await net.exec(
      'management',
      `printf 'server ${DNS_IP} 5353\\nzone ${DOMAIN}.\\nupdate delete ${testHost}. A ${testIp}\\nsend\\n' | ` +
      `nsupdate -y hmac-sha256:celilo-key:${TSIG_KEY}`,
    );
    if (deleteResult.exitCode !== 0) {
      throw new Error(
        `nsupdate delete failed (exit ${deleteResult.exitCode}): ${deleteResult.stderr || deleteResult.stdout}`,
      );
    }

    progress.done('DNS record deletion via nsupdate verified');
  }, 30_000);
});
