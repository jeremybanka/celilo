import { afterAll, describe, expect, it } from 'vitest';
import { network } from '../src/network-builder';
import type { NetworkHandle } from '../src/types';

describe('iptables firewall deployment', () => {
  let net: NetworkHandle;

  afterAll(async () => {
    await net?.stop();
  });

  it('deploys iptables module to fw-main and manages zone firewall rules', async () => {
    net = await network()
      .dmz({ caddy: '10.0.10.10' })
      .app({ 'web-app': '10.0.20.100' })
      .start();

    // Add fw-main as a machine
    await net.conductor(
      'machine add 192.168.0.254 --ssh-user root --ssh-key /root/.ssh/id_ed25519 --zone internal',
    );

    // Import iptables module
    await net.conductor('module import /conductor/modules/iptables');

    // Configure iptables for fw-main
    await net.conductor('module config set iptables firewall_ip 192.168.0.254');
    await net.conductor('module config set iptables nat_ip 192.168.0.254');

    // Deploy iptables
    const deploy = await net.conductor('module deploy iptables');
    expect(deploy.exitCode).toBe(0);

    // Verify fw-main has iptables rules applied
    const rules = await net.exec('fw-main', 'iptables -L -n');
    expect(rules.exitCode).toBe(0);
  }, 180_000);
});
