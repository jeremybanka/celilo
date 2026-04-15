import { afterAll, describe, expect, test } from 'bun:test';
import { CADDY_DEPLOYMENT } from '@celilo/e2e/fixtures';
import type { NetworkHandle } from '@celilo/e2e/types';

describe('caddy custom hostname', () => {
  let net: NetworkHandle;

  afterAll(async () => {
    await net?.stop();
  });

  test('deploys caddy with custom hostname "deathstar" and serves HTTPS', async () => {
    net = await CADDY_DEPLOYMENT().start();

    // Add machines with earmarks
    await net.celilo('machine add 192.168.0.1 --ssh-user root --earmark greenwave');
    await net.celilo('machine add 192.168.0.254 --ssh-user root --earmark iptables');
    await net.celilo('machine add 10.0.10.10 --ssh-user root');

    // Import all modules
    await net.celilo('module import /celilo/modules/namecheap');
    await net.celilo('module import /celilo/modules/greenwave');
    await net.celilo('module import /celilo/modules/iptables');
    await net.celilo('module import /celilo/modules/caddy');

    // Pre-configure — use "deathstar" as hostname instead of "www"
    await net.celilo('module secret set namecheap ddns_password test123');
    await net.celilo('module config set namecheap primary_domain iamtheinternet.org');
    await net.celilo('module config set greenwave router_ip 192.168.0.1');
    await net.celilo('module secret set greenwave router_username admin');
    await net.celilo('module secret set greenwave router_password admin');
    await net.celilo('module config set iptables nat_ip 192.168.0.253');
    await net.celilo('module config set caddy hostname deathstar');
    await net.celilo('module config set caddy primary_domain iamtheinternet.org');
    await net.celilo('module config set caddy acme_ca https://acme-v02.api.letsencrypt.org/dir');
    await net.celilo('module config set caddy acme_email admin@iamtheinternet.org');

    // Deploy all modules
    const namecheap = await net.celilo('module deploy namecheap --no-interactive');
    expect(namecheap.exitCode).toBe(0);

    const greenwave = await net.celilo('module deploy greenwave --no-interactive');
    expect(greenwave.exitCode).toBe(0);

    const iptables = await net.celilo('module deploy iptables');
    expect(iptables.exitCode).toBe(0);

    const caddy = await net.celilo('module deploy caddy --no-interactive', 180_000);
    expect(caddy.exitCode).toBe(0);

    // Verify: DNS resolves deathstar.iamtheinternet.org
    await net.waitFor(
      async () => {
        const ip = await net.dig('deathstar.iamtheinternet.org');
        return ip.length > 0;
      },
      30_000,
      'DNS resolution for deathstar.iamtheinternet.org',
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
      'curl -s --cacert /usr/local/share/ca-certificates/pebble-acme-root.crt https://deathstar.iamtheinternet.org');
    expect(curl.stdout).toContain('Caddy reverse proxy is running');
  }, 300_000);
});
