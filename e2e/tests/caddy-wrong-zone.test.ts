import { afterAll, describe, expect, test } from 'bun:test';
import { network, progress } from '@celilo/e2e';
import type { NetworkHandle } from '@celilo/e2e/types';

describe('caddy wrong zone', () => {
  let net: NetworkHandle;

  afterAll(async () => {
    await net?.stop();
  });

  test('fails to deploy caddy when target machine is on the wrong zone', async () => {
    // Start network with caddy machine on the APP network instead of DMZ
    net = await network()
      .app({ caddy: '10.0.20.10' })
      .start();

    // Add machines — caddy machine is on app zone, not dmz
    progress('adding machines (caddy on wrong zone)', 'machines added');
    await net.celilo('machine add 192.168.0.1 --ssh-user root --earmark greenwave');
    await net.celilo('machine add 192.168.0.254 --ssh-user root --earmark iptables');
    await net.celilo('machine add 10.0.20.10 --ssh-user root');

    // Import modules
    progress('importing modules', 'modules imported');
    await net.celilo('module import /celilo/modules/namecheap');
    await net.celilo('module import /celilo/modules/greenwave');
    await net.celilo('module import /celilo/modules/iptables');
    await net.celilo('module import /celilo/modules/caddy');

    // Configure
    progress('configuring modules', 'modules configured');
    await net.celilo('module secret set namecheap ddns_password test123');
    await net.celilo('module config set namecheap primary_domain iamtheinternet.org');
    await net.celilo('module config set greenwave router_ip 192.168.0.1');
    await net.celilo('module secret set greenwave router_username admin');
    await net.celilo('module secret set greenwave router_password admin');
    await net.celilo('module config set iptables nat_ip 192.168.0.253');
    await net.celilo('module config set caddy hostname www');
    await net.celilo('module config set caddy primary_domain iamtheinternet.org');
    await net.celilo('module config set caddy acme_ca https://acme-v02.api.letsencrypt.org/dir');
    await net.celilo('module config set caddy acme_email admin@iamtheinternet.org');

    // Deploy prerequisites
    progress('deploying prerequisites', 'prerequisites deployed');
    await net.celilo('module deploy namecheap --no-interactive');
    await net.celilo('module deploy greenwave --no-interactive');
    await net.celilo('module deploy iptables');

    // Deploy caddy — should fail because no machine available in dmz zone
    progress('attempting caddy deploy (expect failure)', 'caddy deploy rejected');
    const caddy = await net.celilo('module deploy caddy --no-interactive', { check: false });
    expect(caddy.exitCode).not.toBe(0);

    // Error should mention the zone mismatch
    const output = caddy.stdout + caddy.stderr;
    expect(output).toMatch(/No.*infrastructure.*dmz|No suitable infrastructure/i);

    progress.done('caddy deploy correctly rejected — no machine in dmz zone');
  }, 300_000);
});
