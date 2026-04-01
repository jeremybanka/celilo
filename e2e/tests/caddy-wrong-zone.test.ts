import { afterAll, describe, expect, it } from 'vitest';
import { network } from '../src/network-builder';
import type { NetworkHandle } from '../src/types';

describe('caddy wrong zone', () => {
  let net: NetworkHandle;

  afterAll(async () => {
    await net?.stop();
  });

  it('fails to deploy caddy when target machine is on the wrong zone', async () => {
    // Start network with caddy machine on the APP network instead of DMZ
    net = await network()
      .app({ caddy: '10.0.20.10' })
      .start();

    // Add machines — caddy machine is on app zone, not dmz
    await net.conductor('machine add 192.168.0.1 --ssh-user root --earmark greenwave');
    await net.conductor('machine add 192.168.0.254 --ssh-user root --earmark iptables');
    await net.conductor('machine add 10.0.20.10 --ssh-user root');

    // Import modules
    await net.conductor('module import /conductor/modules/namecheap');
    await net.conductor('module import /conductor/modules/greenwave');
    await net.conductor('module import /conductor/modules/iptables');
    await net.conductor('module import /conductor/modules/caddy');

    // Configure
    await net.conductor('module secret set namecheap ddns_password test123');
    await net.conductor('module config set greenwave router_ip 192.168.0.1');
    await net.conductor('module secret set greenwave router_username admin');
    await net.conductor('module secret set greenwave router_password admin');
    await net.conductor('module config set iptables nat_ip 192.168.0.253');
    await net.conductor('module config set caddy hostname www');
    await net.conductor('module config set caddy acme_ca https://acme-v02.api.letsencrypt.org/dir');

    // Deploy prerequisites
    const namecheap = await net.conductor('module deploy namecheap --no-interactive');
    expect(namecheap.exitCode).toBe(0);

    const greenwave = await net.conductor('module deploy greenwave --no-interactive');
    expect(greenwave.exitCode).toBe(0);

    const iptables = await net.conductor('module deploy iptables');
    expect(iptables.exitCode).toBe(0);

    // Deploy caddy — should fail because no machine available in dmz zone
    const caddy = await net.conductor('module deploy caddy --no-interactive');
    expect(caddy.exitCode).not.toBe(0);

    // Error should mention the zone mismatch
    const output = caddy.stdout + caddy.stderr;
    expect(output).toMatch(/No.*infrastructure.*dmz|No suitable infrastructure/i);
  }, 300_000);
});
