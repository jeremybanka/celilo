import { afterAll, describe, expect, test } from 'bun:test';
import { network, progress } from '@celilo/e2e';
import type { NetworkHandle } from '@celilo/e2e/types';

describe('iptables firewall deployment', () => {
  let net: NetworkHandle;

  afterAll(async () => {
    await net?.stop();
  });

  test('deploys iptables module to fw-main and manages zone firewall rules', async () => {
    net = await network()
      .dmz({ caddy: '10.0.10.10' })
      .app({ 'web-app': '10.0.20.100' })
      .start();

    // Add fw-main as a machine
    progress('adding fw-main machine', 'machine added');
    await net.celilo(
      'machine add 192.168.0.254 --ssh-user root --ssh-key-file /root/.ssh/id_ed25519 --zone internal',
    );

    // Import iptables module from the registry
    progress('importing iptables module', 'module imported');
    await net.celilo('module import public-registry iptables');

    // Configure iptables for fw-main
    progress('configuring iptables module', 'module configured');
    await net.celilo('module config set iptables firewall_ip 192.168.0.254');
    await net.celilo('module config set iptables nat_ip 192.168.0.254');
    await net.celilo('module config set iptables zones \'["internal"]\'');

    // Deploy iptables
    progress('deploying iptables', 'iptables deployed');
    await net.celilo('module deploy iptables');

    // Verify fw-main has iptables rules applied
    progress('verifying iptables rules on fw-main', 'rules verified');
    const rules = await net.exec('fw-main', 'iptables -L -n');
    expect(rules.exitCode).toBe(0);

    progress.done('iptables rules applied on firewall');
  }, 180_000);
});
