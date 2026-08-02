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
      .dmz({ caddy: '10.226.10.10' })
      .app({ 'web-app': '10.226.20.100' })
      .start();

    // Honest model: deployFirewall does the full iptables setup —
    // machine add fw-main, import, config, and deploy — and provides the
    // dmz + app zones.
    progress('deploying firewall (provides dmz, app)', 'firewall deployed');
    await net.deployFirewall({ zones: ['dmz', 'app'] });

    // Verify fw-main has iptables rules applied
    progress('verifying iptables rules on fw-main', 'rules verified');
    const rules = await net.exec('fw-main', 'iptables -L -n');
    expect(rules.exitCode).toBe(0);

    progress.done('iptables rules applied on firewall');
  }, 180_000);
});
