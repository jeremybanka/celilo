import { afterAll, describe, expect, test } from 'bun:test';
import { progress } from '@celilo/e2e';
import { CADDY_DEPLOYMENT } from '@celilo/e2e/fixtures';
import type { NetworkHandle } from '@celilo/e2e/types';

describe('caddy custom hostname', () => {
  let net: NetworkHandle;

  afterAll(async () => {
    await net?.stop();
  });

  test('deploys caddy with custom hostname "deathstar" and serves HTTPS', async () => {
    net = await CADDY_DEPLOYMENT().start();

    progress('adding machines', 'machines added');
    await net.celilo('machine add 192.168.0.1 --ssh-user root --earmark greenwave');
    await net.celilo('machine add 192.168.0.254 --ssh-user root --earmark iptables');
    await net.celilo('machine add 10.0.10.10 --ssh-user root');

    progress('importing modules', 'modules imported');
    await net.celilo('module import /celilo/modules/namecheap');
    await net.celilo('module import /celilo/modules/greenwave');
    await net.celilo('module import /celilo/modules/iptables');
    await net.celilo('module import /celilo/modules/caddy');

    progress('configuring modules', 'modules configured');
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

    progress('deploying namecheap', 'namecheap deployed');
    await net.celilo('module deploy namecheap --no-interactive');

    progress('deploying greenwave', 'greenwave deployed');
    await net.celilo('module deploy greenwave --no-interactive');

    progress('deploying iptables', 'iptables deployed');
    await net.celilo('module deploy iptables');

    progress('deploying caddy', 'caddy deployed');
    await net.celilo('module deploy caddy --no-interactive', 180_000);

    progress('verifying DNS for deathstar.iamtheinternet.org', 'DNS resolves');
    await net.waitFor(
      async () => {
        const ip = await net.dig('deathstar.iamtheinternet.org');
        return ip.length > 0;
      },
      30_000,
      'DNS resolution for deathstar.iamtheinternet.org',
    );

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

    // DEBUG: inspect the network state before HTTPS verification
    await net.debug('fw-ext');

    // Verify: HTTPS accessible from the internet
    progress('verifying HTTPS from internet', 'HTTPS verified with custom hostname deathstar');
    let lastCurlOutput = '';
    try {
      await net.waitFor(
        async () => {
          const result = await net.exec('fw-ext',
            'curl -sv --max-time 5 --cacert /usr/local/share/ca-certificates/pebble-acme-root.crt https://deathstar.iamtheinternet.org 2>&1');
          lastCurlOutput = result.stdout;
          return result.stdout.includes('Caddy reverse proxy is running');
        },
        30_000,
        'HTTPS response from deathstar.iamtheinternet.org',
      );
    } catch (err) {
      // Dump diagnostics before failing
      console.error('[DEBUG] Last curl output:', lastCurlOutput);
      const dnsCheck = await net.exec('fw-ext', 'dig +short deathstar.iamtheinternet.org @100.100.0.1');
      console.error('[DEBUG] DNS from fw-ext:', dnsCheck.stdout.trim());
      const caddyStatus = await net.exec('caddy', 'systemctl is-active caddy 2>/dev/null; curl -s http://localhost:80 2>&1 | head -5');
      console.error('[DEBUG] Caddy status:', caddyStatus.stdout.trim());
      const caddyfile = await net.exec('caddy', 'cat /etc/caddy/Caddyfile 2>/dev/null | head -20');
      console.error('[DEBUG] Caddyfile:', caddyfile.stdout.trim());
      throw err;
    }

    progress.done('HTTPS verified with custom hostname deathstar');
  }, 300_000);
});
