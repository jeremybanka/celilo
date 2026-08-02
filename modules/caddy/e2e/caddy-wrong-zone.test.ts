import { afterAll, describe, expect, test } from 'bun:test';
import { greenwaveRouterIp, network, progress } from '@celilo/e2e';
import type { NetworkHandle } from '@celilo/e2e/types';

describe('caddy wrong zone', () => {
  let net: NetworkHandle;

  afterAll(async () => {
    await net?.stop();
  });

  test('fails to deploy caddy when target machine is on the wrong zone', async () => {
    // Start network with caddy machine on the APP network instead of DMZ
    net = await network()
      .app({ caddy: '10.226.20.10' })
      .start();

    // Honest model: the firewall provides only the app zone here. caddy
    // requires dmz, which is deliberately NOT provided — so the deploy
    // must still fail for lack of dmz infrastructure.
    progress('deploying firewall (provides app only)', 'firewall deployed');
    await net.deployFirewall({ zones: ['app'] });

    // Add machines — caddy machine is on app zone, not dmz
    progress('adding machines (caddy on wrong zone)', 'machines added');
    await net.celilo(`machine add ${greenwaveRouterIp()} --ssh-user root --earmark greenwave`);
    await net.celilo('machine add 10.226.20.10 --ssh-user root');

    // Import modules
    progress('importing modules', 'modules imported');
    await net.celilo('module import namecheap');
    await net.celilo('module import greenwave');
    await net.celilo('module import caddy');

    // Configure
    progress('configuring modules', 'modules configured');
    await net.celilo(
      `module secret set namecheap ddns_passwords '{"iamtheinternet.org":"test123"}'`,
    );
    await net.celilo(`module config set greenwave router_ip ${greenwaveRouterIp()}`);
    await net.celilo('module secret set greenwave router_username admin');
    await net.celilo('module secret set greenwave router_password admin');
    await net.celilo('module config set caddy hostname www');
    await net.celilo(`module config set caddy hostnames '["www.iamtheinternet.org"]'`);
    await net.configureAcme();
    await net.celilo('module config set caddy acme_email admin@iamtheinternet.org');

    // Deploy prerequisites
    progress('deploying prerequisites', 'prerequisites deployed');
    await net.celilo('module deploy namecheap');
    await net.celilo('module deploy greenwave');

    // Deploy caddy — should fail because no machine available in dmz zone
    progress('attempting caddy deploy (expect failure)', 'caddy deploy rejected');
    const caddy = await net.celilo('module deploy caddy', { check: false });
    expect(caddy.exitCode).not.toBe(0);

    // Error should mention the zone mismatch
    const output = caddy.stdout + caddy.stderr;
    expect(output).toMatch(/No.*infrastructure.*dmz|No suitable infrastructure/i);

    progress.done('caddy deploy correctly rejected — no machine in dmz zone');
  }, 300_000);
});
