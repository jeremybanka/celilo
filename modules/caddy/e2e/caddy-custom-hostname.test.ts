import { afterAll, describe, test } from 'bun:test';
import {
  assertFrontedServicePositives,
  greenwaveRouterIp,
  internalNatIp,
  progress,
} from '@celilo/e2e';
import { CADDY_DEPLOYMENT } from '@celilo/e2e/fixtures';
import type { NetworkHandle } from '@celilo/e2e/types';

describe('caddy custom hostname', () => {
  let net: NetworkHandle;

  afterAll(async () => {
    await net?.stop();
  });

  test('deploys caddy with custom hostname "deathstar" and serves HTTPS', async () => {
    net = await CADDY_DEPLOYMENT().observe('internalDevice', 'publicInternet').start();

    // Honest model: the firewall provides the dmz zone before any dmz
    // service is placed. deployFirewall adds fw-main, deploys iptables,
    // and writes network.dmz.* to system config — so the subsequent
    // `machine add 10.226.10.10` infers zone=dmz correctly.
    progress('deploying firewall (provides dmz)', 'firewall deployed');
    await net.deployFirewall({ zones: ['dmz'] });

    progress('adding machines', 'machines added');
    await net.celilo(`machine add ${greenwaveRouterIp()} --ssh-user root --earmark greenwave`);
    await net.celilo('machine add 10.226.10.10 --ssh-user root');

    progress('importing modules', 'modules imported');
    await net.celilo('module import namecheap');
    await net.celilo('module import greenwave');
    await net.celilo('module import caddy');

    progress('configuring modules', 'modules configured');
    await net.celilo(
      `module secret set namecheap ddns_passwords '{"iamtheinternet.org":"test123"}'`,
    );
    await net.celilo(`module config set greenwave router_ip ${greenwaveRouterIp()}`);
    await net.celilo('module secret set greenwave router_username admin');
    await net.celilo('module secret set greenwave router_password admin');
    await net.celilo('module config set caddy hostname deathstar');
    await net.celilo(`module config set caddy hostnames '["deathstar.iamtheinternet.org"]'`);
    await net.configureAcme();
    await net.celilo('module config set caddy acme_email admin@iamtheinternet.org');

    progress('deploying namecheap', 'namecheap deployed');
    await net.celilo('module deploy namecheap');

    progress('deploying greenwave', 'greenwave deployed');
    await net.celilo('module deploy greenwave');

    progress('deploying caddy', 'caddy deployed');
    await net.celilo('module deploy caddy', 180_000);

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
        const result = await net.exec('caddy', 'find /var/lib/caddy -name "*.crt" 2>/dev/null');
        return result.stdout.trim().length > 0;
      },
      60_000,
      'ACME certificate issuance',
    );

    progress('verifying HTTPS from internet', 'HTTPS verified with custom hostname deathstar');
    await net.waitFor(
      async () => {
        const result = await net.exec(
          'fw-ext',
          'curl -sf --max-time 5 --cacert /usr/local/share/ca-certificates/pebble-acme-root.crt https://deathstar.iamtheinternet.org 2>&1',
        );
        return result.stdout.includes('Caddy reverse proxy is running');
      },
      30_000,
      'HTTPS response from deathstar.iamtheinternet.org',
    );

    // Positive vantage assertions (ISS-0117): the internet resolves the name to a public
    // IP and gets valid HTTPS; an internal device reaches the service via the firewall natIp.
    progress('asserting vantages', 'vantages asserted');
    await assertFrontedServicePositives(net, {
      fqdn: 'deathstar.iamtheinternet.org',
      natIp: internalNatIp(),
    });

    progress.done('HTTPS verified with custom hostname deathstar');
  }, 300_000);
});
