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
import { join } from 'node:path';
import { createObserverTransport, network, progress, publicResolverIp, VantageProbe } from '@celilo/e2e';
import type { NetworkHandle } from '@celilo/e2e/types';

const KNOT_MODULE_DIR = join(import.meta.dir, '..');
// iptables too: deployFirewall does `module import iptables`, and the ISS-0156
// egress-NAT change needs local source — publish it so the import picks up local
// source, not the registry copy.
const IPTABLES_MODULE_DIR = join(import.meta.dir, '..', '..', 'iptables');

const DOMAIN = 'iamtheinternet.org';
// Second registrar-managed domain. knot imports the dns_registrar computed
// `domain_list` (= keys of ddns_passwords) and must create an authoritative
// zone for this too — the multi-domain split-horizon path
// (openspec/specs/internal-dns-split-horizon/spec.md step 3). Not knot's configured
// `domain`; no other assertion resolves a name under it, so making knot
// authoritative for it can't collide with the upstream-forwarding checks
// (which use ns1.park-your-domain.com, deliberately left un-managed).
// example.net, NOT celilo.computer: celilo.computer is reserved for the
// website-sim, and DDNS-managing it here clobbers its apex (e2e-confidence #257).
// Mirrors website-deploy-cross-domain's choice.
const SECOND_DOMAIN = 'example.net';
// ISS-0156: the resolver lives in the dmz now. DNS_IP is its dmz IP, reachable
// directly from `management` (all-VLAN routes) and localhost on dns-int. An
// `internal`-zone client can't route into the 10-net, so it must reach the
// resolver via the firewall's DNS-ingress DNAT (dns_ingress_ip), discovered
// after deploy below.
const DNS_IP = '10.0.10.53';
const TSIG_KEY = 'Y2VsaWxvLWludGVybmFsLWRucy10ZXN0LWtleQ==';

describe('knot + unbound internal DNS', () => {
  let net: NetworkHandle;
  let stageError: string | null = null;
  let dnsIngressIp = ''; // IPAM-allocated; discovered after the resolver deploys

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
        .dmz({ 'dns-int': DNS_IP })
        .observe('internalDevice')
        .start();

      // Publish the LOCAL knot + iptables modules so the test picks up current
      // source (manifest changes, base-module-aspect tree, the iptables
      // egress-NAT change). Without this, `module import` pulls the stale
      // baked-into-the-registry version.
      progress('publishing local modules', 'modules published');
      await net.publishModule(KNOT_MODULE_DIR);
      await net.publishModule(IPTABLES_MODULE_DIR);

      // The firewall provides the dmz zone (writes network.dmz.subnet + nat_ip)
      // and installs the DNS-ingress DNAT the resolver's on_install relies on.
      // REQUIRED before placing the resolver in the dmz.
      progress('deploying firewall (provides dmz + natIp)', 'firewall deployed');
      await net.deployFirewall({ zones: ['dmz'] });

      progress('adding machines', 'machines added');
      // --ssh-key-file points to the key injected into all e2e containers.
      await net.celilo(
        `machine add ${DNS_IP} --ssh-user root --ssh-key-file /root/.ssh/id_ed25519 --zone dmz`,
      );

      progress('importing modules', 'modules imported');
      await net.celilo('module import namecheap');
      await net.celilo('module import knot-unbound-internal --accept-aspects');

      progress('configuring namecheap', 'namecheap configured');
      await net.celilo(
        // example.net's password must match the simulator's DDNS_PASSWORDS env
        // (test789); test123 is the fallback for unlisted domains.
        `module secret set namecheap ddns_passwords '${JSON.stringify({ [DOMAIN]: 'test123', [SECOND_DOMAIN]: 'test789' })}'`,
      );

      progress('deploying namecheap (registers dns_registrar capability)', 'namecheap deployed');
      await net.celilo('module deploy namecheap');

      progress('configuring knot-unbound-internal', 'knot configured');
      await net.celilo(`module secret set knot-unbound-internal tsig_key ${TSIG_KEY}`);
      await net.celilo(`module config set knot-unbound-internal upstream_dns ${publicResolverIp()}`);
      // `domain` is required (manifest.yml: source: user, required: true)
      // since commit cea7aec renamed it from primary_zone — no more
      // auto-derivation from $capability:dns_registrar.primary_domain.
      // The user must commit a specific zone to this resolver explicitly.
      await net.celilo(`module config set knot-unbound-internal domain ${DOMAIN}`);

      // Diagnostic: show resolved config before deploy
      const configOut = await net.celilo('module show-config knot-unbound-internal', { check: false });
      console.log('[knot-unbound config pre-deploy]', configOut.stdout);

      progress('deploying knot-unbound-internal', 'knot-unbound-internal deployed');
      await net.celilo('module deploy knot-unbound-internal', 120_000);

      // Discover the IPAM-allocated DNS-ingress IP — the firewall natIp by which
      // an `internal`-zone client (internalDevice) reaches the dmz resolver
      // through the DNS-ingress DNAT (it can't route into the 10-net directly).
      const cfg = await net.celilo('module show-config knot-unbound-internal', { check: false });
      dnsIngressIp = (
        cfg.stdout.match(/dns_ingress_ip[^\n]*?(\d+\.\d+\.\d+\.\d+)/)?.[1] ?? ''
      ).trim();
      console.log(`[dns_ingress_ip] ${dnsIngressIp || '(not found)'}`);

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

    // Vantage assertion (ISS-0117): a real internal LAN device — not just `management`,
    // which has all-VLAN routes — resolves the freshly-registered record through the
    // internal resolver. Proves the resolution works from the seat a real client occupies.
    // ISS-0156: the resolver lives in the dmz; internalDevice can't route into the
    // 10-net, so it must query via the firewall's DNS-ingress DNAT (dns_ingress_ip),
    // the real production path — never the resolver's dmz IP directly.
    expect(dnsIngressIp).toMatch(/^\d+\.\d+\.\d+\.\d+$/);
    progress('asserting resolution from an internal device', 'internal device resolves');
    const probe = new VantageProbe(createObserverTransport(net));
    await probe.assertResolvesTo({
      from: 'internalDevice',
      name: testHost,
      method: 'dns',
      server: dnsIngressIp,
      expected: testIp,
    });

    progress.done('nsupdate and split-horizon DNS resolution verified');
  }, 60_000);

  test('second registrar domain is an authoritative zone (multi-domain split-horizon)', async () => {
    requireStage('deploy');

    // knot must be authoritative for the SECOND registrar-managed domain,
    // created from the dns_registrar computed `domain_list` via the
    // variables.imports → multi-zone Ansible loop (step 3).
    progress('querying second-zone SOA on Knot', 'second zone authoritative');
    await net.waitFor(
      async () => {
        const result = await net.exec(
          'dns-int',
          `kdig @127.0.0.1 -p 5353 ${SECOND_DOMAIN}. SOA +short +time=2`,
        );
        return result.exitCode === 0 && result.stdout.trim().length > 0;
      },
      30_000,
      `Knot authoritative for ${SECOND_DOMAIN}`,
    );

    // And an nsupdate into that zone succeeds + resolves — proves the zone is
    // writable (correct ACL/zonefile), not just declared.
    const secondHost = `app.${SECOND_DOMAIN}`;
    const secondIp = '192.168.0.77';
    progress('registering A record in second zone', 'second-zone record registered');
    const upd = await net.exec(
      'management',
      `printf 'server ${DNS_IP} 5353\\nzone ${SECOND_DOMAIN}.\\nupdate add ${secondHost}. 300 A ${secondIp}\\nsend\\n' | ` +
        `nsupdate -y hmac-sha256:celilo-key:${TSIG_KEY}`,
    );
    if (upd.exitCode !== 0) {
      throw new Error(
        `nsupdate to second zone failed (exit ${upd.exitCode}): ${upd.stderr || upd.stdout}`,
      );
    }

    progress('verifying second-zone record resolves', 'second-zone record resolves');
    await net.waitFor(
      async () => {
        const result = await net.exec('management', `dig @${DNS_IP} ${secondHost}. A +short +time=3`);
        return result.exitCode === 0 && result.stdout.trim() === secondIp;
      },
      30_000,
      `${secondHost} resolves to ${secondIp} through the second zone`,
    );

    progress.done('multi-domain split-horizon verified');
  }, 90_000);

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
