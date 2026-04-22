import { afterAll, describe, expect, test } from 'bun:test';
import { network, progress } from '@celilo/e2e';
import type { NetworkHandle } from '@celilo/e2e/types';

describe('caddy with direct internet (fw-main on isp-external)', () => {
  let net: NetworkHandle;

  afterAll(async () => {
    await net?.stop();
  });

  test('deploys caddy without greenwave when fw-main has external interface', async () => {
    net = await network()
      .topology('direct-internet')
      .dmz({ caddy: '10.0.10.10' })
      .start();

    // In direct-internet topology, fw-main is on isp-external (100.100.0.100)
    // No fw-isp exists — fw-main handles external routing directly
    progress('adding machines', 'machines added');
    await net.celilo('machine add 192.168.0.254 --ssh-user root --earmark iptables');
    await net.celilo('machine add 10.0.10.10 --ssh-user root');

    // Import modules — no greenwave needed
    progress('importing modules', 'modules imported');
    await net.celilo('module import public-registry namecheap');
    await net.celilo('module import public-registry iptables');
    await net.celilo('module import public-registry caddy');

    // Configure — no greenwave secrets needed
    progress('configuring modules', 'modules configured');
    await net.celilo('module secret set namecheap ddns_password test123');
    await net.celilo('module config set namecheap primary_domain iamtheinternet.org');
    await net.celilo('module config set iptables nat_ip 192.168.0.253');
    await net.celilo('module config set caddy hostname www');
    await net.celilo('module config set caddy primary_domain iamtheinternet.org');
    await net.celilo('module config set caddy acme_ca https://acme-v02.api.letsencrypt.org/dir');
    await net.celilo('module config set caddy acme_email admin@iamtheinternet.org');

    // Deploy namecheap (DNS registrar)
    progress('deploying namecheap', 'namecheap deployed');
    await net.celilo('module deploy namecheap --no-interactive');

    // Deploy iptables — should detect external interface and NOT require upstream
    progress('deploying iptables', 'iptables deployed');
    await net.celilo('module deploy iptables');

    // Deploy caddy
    progress('deploying caddy', 'caddy deployed');
    await net.celilo('module deploy caddy --no-interactive', 180_000);

    // Verify: fw-main has DNAT rules on its external interface
    progress('verifying DNAT rules on fw-main', 'DNAT rules verified');
    const fwMainRules = await net.exec('fw-main', 'iptables -t nat -L PREROUTING -n');
    expect(fwMainRules.stdout).toContain('DNAT');
    expect(fwMainRules.stdout).toContain('10.0.10.10');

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
        const result = await net.exec('caddy',
          'find /var/lib/caddy -name "*.crt" 2>/dev/null');
        return result.stdout.trim().length > 0;
      },
      60_000,
      'ACME certificate issuance',
    );

    // Verify: HTTPS accessible from the internet (retry — caddy may need a moment after cert issuance)
    progress('verifying HTTPS from internet', 'HTTPS serves correctly');
    await net.waitFor(
      async () => {
        const result = await net.exec('fw-ext',
          'curl -sf --max-time 5 --cacert /usr/local/share/ca-certificates/pebble-acme-root.crt https://www.iamtheinternet.org 2>&1');
        return result.stdout.includes('Caddy reverse proxy is running');
      },
      30_000,
      'HTTPS response from www.iamtheinternet.org',
    );

    progress.done('caddy serves HTTPS without ISP router (direct internet)');
  }, 300_000);
});
