import { afterAll, describe, expect, it } from 'vitest';
import { CADDY_DEPLOYMENT } from '../src/fixtures';
import type { NetworkHandle } from '../src/types';

describe('caddy custom hostname', () => {
  let net: NetworkHandle;

  afterAll(async () => {
    await net?.stop();
  });

  it('deploys caddy with custom hostname "deathstar" and serves HTTPS', async () => {
    net = await CADDY_DEPLOYMENT().start();

    // Add machines with earmarks
    await net.conductor('machine add 192.168.0.1 --ssh-user root --earmark greenwave');
    await net.conductor('machine add 192.168.0.254 --ssh-user root --earmark iptables');
    await net.conductor('machine add 10.0.10.10 --ssh-user root');

    // Import all modules
    await net.conductor('module import /conductor/modules/namecheap');
    await net.conductor('module import /conductor/modules/greenwave');
    await net.conductor('module import /conductor/modules/iptables');
    await net.conductor('module import /conductor/modules/caddy');

    // Pre-configure — use "deathstar" as hostname instead of "www"
    await net.conductor('module secret set namecheap ddns_password test123');
    await net.conductor('module config set greenwave router_ip 192.168.0.1');
    await net.conductor('module secret set greenwave router_username admin');
    await net.conductor('module secret set greenwave router_password admin');
    await net.conductor('module config set iptables nat_ip 192.168.0.253');
    await net.conductor('module config set caddy hostname deathstar');
    await net.conductor('module config set caddy acme_ca https://acme-v02.api.letsencrypt.org/dir');

    // Deploy all modules
    const namecheap = await net.conductor('module deploy namecheap --no-interactive');
    expect(namecheap.exitCode).toBe(0);

    const greenwave = await net.conductor('module deploy greenwave --no-interactive');
    expect(greenwave.exitCode).toBe(0);

    const iptables = await net.conductor('module deploy iptables');
    expect(iptables.exitCode).toBe(0);

    const caddy = await net.conductor('module deploy caddy --no-interactive', 180_000);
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
