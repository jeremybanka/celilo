/**
 * Topology: `direct-internet`, ON PURPOSE, and this is the suite's coverage of
 * that shape.
 *
 * It models a deployment where the Linux box IS the edge: a VPS firewall, or a
 * home connection with a bridged modem where the box does PPPoE itself. fw-main
 * holds a genuinely public address, owns the external edge, and `exposeService`
 * returns it directly with no delegation.
 *
 * Every other test that ran this topology did so by copy-paste rather than by
 * choice, and has moved to `default` — greenwave owns the WAN, fw-main is
 * downstream with only RFC1918 legs, which is the shape the fleet actually
 * runs. This one stays because something has to exercise the owns-the-edge
 * branch.
 *
 * See `packages/e2e/tests/topology-path-coverage.test.ts` for the enumerated
 * paths each topology reaches, and the gate that keeps both covered.
 */

import { afterAll, describe, expect, test } from 'bun:test';
import { assertFrontedServicePositives, network, progress } from '@celilo/e2e';
import type { NetworkHandle } from '@celilo/e2e/types';

describe('caddy with direct internet (fw-main on isp-external)', () => {
  let net: NetworkHandle;

  afterAll(async () => {
    await net?.stop();
  });

  test('deploys caddy without greenwave when fw-main has external interface', async () => {
    net = await network()
      .topology('direct-internet')
      .dmz({ caddy: '10.226.10.10' })
      .observe('publicInternet')
      .start();

    // In direct-internet topology, fw-main is on isp-external (203.0.113.100)
    // No fw-isp exists — fw-main handles external routing directly
    // Honest model: the firewall provides the dmz zone before any dmz
    // service is placed.
    progress('deploying firewall (provides dmz)', 'firewall deployed');
    await net.deployFirewall({ zones: ['dmz'] });

    progress('adding machines', 'machines added');
    await net.celilo('machine add 10.226.10.10 --ssh-user root');

    // Import modules — no greenwave needed
    progress('importing modules', 'modules imported');
    await net.celilo('module import namecheap');
    await net.celilo('module import caddy');

    // Configure — no greenwave secrets needed
    progress('configuring modules', 'modules configured');
    await net.celilo(
      `module secret set namecheap ddns_passwords '{"iamtheinternet.org":"test123"}'`,
    );
    await net.celilo('module config set caddy hostname www');
    await net.celilo(`module config set caddy hostnames '["www.iamtheinternet.org"]'`);
    await net.configureAcme();
    await net.celilo('module config set caddy acme_email admin@iamtheinternet.org');

    // Deploy namecheap (DNS registrar)
    progress('deploying namecheap', 'namecheap deployed');
    await net.celilo('module deploy namecheap');

    // Deploy caddy
    progress('deploying caddy', 'caddy deployed');
    await net.celilo('module deploy caddy', 180_000);

    // Verify: fw-main has DNAT rules on its external interface
    progress('verifying DNAT rules on fw-main', 'DNAT rules verified');
    const fwMainRules = await net.exec('fw-main', 'iptables -t nat -L PREROUTING -n');
    expect(fwMainRules.stdout).toContain('DNAT');
    expect(fwMainRules.stdout).toContain('10.226.10.10');

    // Verify: no fw-isp container exists (topology didn't create it)
    const fwIspCheck = await net.exec('fw-isp', 'echo alive');
    expect(fwIspCheck.exitCode).not.toBe(0); // Container doesn't exist

    // Verify: DNS resolves
    progress('verifying DNS resolution', 'DNS resolves');
    await net.waitFor(
      async () => {
        const ip = await net.dig('www.iamtheinternet.org');
        return ip.length > 0;
      },
      30_000,
      'DNS resolution for www.iamtheinternet.org',
    );

    // Verify: ACME certificate obtained
    progress('verifying ACME certificate', 'ACME certificate issued');
    await net.waitFor(
      async () => {
        const result = await net.exec('caddy', 'find /var/lib/caddy -name "*.crt" 2>/dev/null');
        return result.stdout.trim().length > 0;
      },
      60_000,
      'ACME certificate issuance',
    );

    // Verify: HTTPS accessible from the internet (retry — caddy may need a moment after cert issuance)
    progress('verifying HTTPS from internet', 'HTTPS serves correctly');
    await net.waitFor(
      async () => {
        const result = await net.exec(
          'fw-ext',
          'curl -sf --max-time 5 --cacert /usr/local/share/ca-certificates/pebble-acme-root.crt https://www.iamtheinternet.org 2>&1',
        );
        return result.stdout.includes('Caddy reverse proxy is running');
      },
      30_000,
      'HTTPS response from www.iamtheinternet.org',
    );

    // Positive vantage assertion (ISS-0117): from the public internet, the name resolves to
    // a public IP and serves valid HTTPS. Direct-internet has no home LAN / natIp seat.
    progress('asserting public vantage', 'public vantage asserted');
    await assertFrontedServicePositives(net, { fqdn: 'www.iamtheinternet.org' });

    progress.done('caddy serves HTTPS without ISP router (direct internet)');
  }, 300_000);
});
