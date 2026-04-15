import { afterAll, describe, expect, test } from 'bun:test';
import { network } from '../src/network-builder';
import type { NetworkHandle } from '../src/types';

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
    await net.celilo('machine add 192.168.0.254 --ssh-user root --earmark iptables');
    await net.celilo('machine add 10.0.10.10 --ssh-user root');

    // Import modules — no greenwave needed
    await net.celilo('module import /celilo/modules/namecheap');
    await net.celilo('module import /celilo/modules/iptables');
    await net.celilo('module import /celilo/modules/caddy');

    // Configure — no greenwave secrets needed
    await net.celilo('module secret set namecheap ddns_password test123');
    await net.celilo('module config set namecheap primary_domain iamtheinternet.org');
    await net.celilo('module config set iptables nat_ip 192.168.0.253');
    await net.celilo('module config set caddy hostname www');
    await net.celilo('module config set caddy primary_domain iamtheinternet.org');
    await net.celilo('module config set caddy acme_ca https://acme-v02.api.letsencrypt.org/dir');
    await net.celilo('module config set caddy acme_email admin@iamtheinternet.org');

    // Deploy namecheap (DNS registrar)
    const namecheap = await net.celilo('module deploy namecheap --no-interactive');
    expect(namecheap.exitCode).toBe(0);

    // Deploy iptables — should detect external interface and NOT require upstream
    const iptables = await net.celilo('module deploy iptables');
    expect(iptables.exitCode).toBe(0);

    // Deploy caddy
    const caddy = await net.celilo('module deploy caddy --no-interactive', 180_000);
    expect(caddy.exitCode).toBe(0);

    // Verify: fw-main has DNAT rules on its external interface
    const fwMainRules = await net.exec('fw-main', 'iptables -t nat -L PREROUTING -n');
    expect(fwMainRules.stdout).toContain('DNAT');
    expect(fwMainRules.stdout).toContain('10.0.10.10');

    // Verify: no fw-isp container exists (topology didn't create it)
    const fwIspCheck = await net.exec('fw-isp', 'echo alive');
    expect(fwIspCheck.exitCode).not.toBe(0); // Container doesn't exist

    // Verify: DNS resolves
    await net.waitFor(
      async () => {
        const ip = await net.dig('www.iamtheinternet.org');
        return ip.length > 0;
      },
      30_000,
      'DNS resolution for www.iamtheinternet.org',
    );

    // Verify: ACME certificate obtained
    await net.waitFor(
      async () => {
        const result = await net.exec('caddy',
          'find /var/lib/caddy -name "*.crt" 2>/dev/null');
        return result.stdout.trim().length > 0;
      },
      60_000,
      'ACME certificate issuance',
    );

    // Verify: HTTPS accessible from the internet
    const curl = await net.exec('fw-ext',
      'curl -s --cacert /usr/local/share/ca-certificates/pebble-acme-root.crt https://www.iamtheinternet.org');
    expect(curl.stdout).toContain('Caddy reverse proxy is running');
  }, 300_000);
});
