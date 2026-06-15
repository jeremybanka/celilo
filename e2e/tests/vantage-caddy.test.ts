/**
 * Vantage framework — caddy www asserted from the right seat (ISS-0117).
 *
 * Deploys caddy behind the firewall and asserts the POSITIVE network facts each vantage
 * should see, via injected observers:
 *   - publicInternet resolves www to the public IP, and a nonexistent name NXDOMAINs.
 *   - publicInternet gets a valid HTTPS response with a real (non-self-signed) cert.
 *   - internalDevice reaches the service via the firewall natIp.
 *   - management reaches the dmz directly (its deployment path).
 *
 * The NEGATIVE isolation gate (internalDevice must NOT reach a dmz container IP) and the
 * internal-view resolution gate (www should resolve to the natIp, not the dmz IP) are left
 * as test.todo — they depend on firewall isolation (ISS-0118) and split-horizon DNS
 * (ISS-0094), and become live gates when those are taken seriously.
 */

import { afterAll, describe, expect, test } from 'bun:test';
import { classifyIp, createObserverTransport, progress, VantageProbe } from '@celilo/e2e';
import { CADDY_DEPLOYMENT } from '@celilo/e2e/fixtures';
import type { NetworkHandle } from '@celilo/e2e/types';

const FQDN = 'deathstar.iamtheinternet.org';
const ABSENT = 'nonexistent.iamtheinternet.org';
const NAT_IP = '192.168.0.253'; // firewall natIp — the internal-side DNAT ingress for fronted services
const CADDY_DMZ_IP = '10.0.10.10'; // caddy's dmz container IP

describe('vantage framework: caddy www (positive assertions)', () => {
  let net: NetworkHandle;

  afterAll(async () => {
    await net?.stop();
  });

  test('each vantage sees what it should', async () => {
    net = await CADDY_DEPLOYMENT().observe('internalDevice', 'publicInternet').start();

    progress('deploying firewall (provides dmz)', 'firewall deployed');
    await net.deployFirewall({ zones: ['dmz'], natIp: NAT_IP });

    progress('adding machines', 'machines added');
    await net.celilo('machine add 192.168.0.1 --ssh-user root --earmark greenwave');
    await net.celilo(`machine add ${CADDY_DMZ_IP} --ssh-user root`);

    progress('importing modules', 'modules imported');
    await net.celilo('module import namecheap');
    await net.celilo('module import greenwave');
    await net.celilo('module import caddy');

    progress('configuring modules', 'modules configured');
    await net.celilo(`module secret set namecheap ddns_passwords '{"iamtheinternet.org":"test123"}'`);
    await net.celilo('module config set greenwave router_ip 192.168.0.1');
    await net.celilo('module secret set greenwave router_username admin');
    await net.celilo('module secret set greenwave router_password admin');
    await net.celilo('module config set caddy hostname deathstar');
    await net.celilo(`module config set caddy hostnames '["${FQDN}"]'`);
    await net.configureAcme();
    await net.celilo('module config set caddy acme_email admin@iamtheinternet.org');

    progress('deploying namecheap', 'namecheap deployed');
    await net.celilo('module deploy namecheap');
    progress('deploying greenwave', 'greenwave deployed');
    await net.celilo('module deploy greenwave');
    progress('deploying caddy', 'caddy deployed');
    await net.celilo('module deploy caddy', 180_000);

    progress('waiting for ACME', 'caddy serving');
    await net.waitFor(
      async () => {
        const result = await net.exec('caddy', 'find /var/lib/caddy -name "*.crt" 2>/dev/null');
        return result.stdout.trim().length > 0;
      },
      90_000,
      'ACME certificate issuance',
    );

    const probe = new VantageProbe(createObserverTransport(net));

    // Diagnostic: what each vantage resolves www to.
    progress('probing vantages', 'vantages probed');
    for (const from of ['management', 'internalDevice', 'publicInternet'] as const) {
      const r = await probe.resolveFrom({ from, name: FQDN });
      const zones = r.ips.map((ip) => `${ip} [${classifyIp(ip).kind}]`).join(', ') || '(none)';
      console.log(`[vantage] ${from} resolves ${FQDN} -> ${zones}`);
    }

    // --- POSITIVE assertions (what each seat SHOULD see) ---

    // Name resolution: the internet sees www at the public IP, and a nonexistent name NXDOMAINs.
    await probe.assertResolvesInZone({ from: 'publicInternet', name: FQDN, zone: 'public' });
    await probe.assertNxdomain({ from: 'publicInternet', name: ABSENT });

    // TLS: the internet gets a valid HTTPS response with a real cert (no --insecure, not self-signed).
    const https = await probe.assertHttps({ from: 'publicInternet', url: `https://${FQDN}`, expectStatus: 200 });
    expect(https.cert.selfSigned).toBe(false);

    // TCP connectivity: an internal device reaches the service via the natIp DNAT.
    await probe.assertReachable({ from: 'internalDevice', host: NAT_IP, port: 443 });

    // Management reaches the dmz directly — its deployment path.
    await probe.assertReachable({ from: 'management', host: CADDY_DMZ_IP, port: 443 });

    progress.done('positive vantage assertions passed');
  }, 300_000);

  // Deferred negative/DNS gates — add when the underlying behavior is taken seriously:
  //   - internalDevice resolves www to the natIp, not the dmz container IP (ISS-0094, split-horizon DNS)
  //   - internalDevice cannot reach a dmz container IP directly (ISS-0118, firewall isolation)
});
