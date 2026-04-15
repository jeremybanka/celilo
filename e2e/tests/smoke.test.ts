import { afterAll, describe, expect, test } from 'bun:test';
import { network, progress, type NetworkHandle } from '@celilo/e2e';

describe('e2e smoke test', () => {
  let net: NetworkHandle;

  afterAll(async () => {
    await net?.stop();
  });

  test('starts the network and verifies basic connectivity', async () => {
    net = await network()
      .dmz({ caddy: '10.0.10.10' })
      .withRoutingVerification()
      .start();

    // Management can reach fw-main
    const pingFwMain = await net.exec('management', 'ping -c1 -W3 192.168.0.254');
    expect(pingFwMain.exitCode).toBe(0);

    // Management can reach dmz machine
    const pingCaddy = await net.exec('management', 'ping -c1 -W3 10.0.10.10');
    expect(pingCaddy.exitCode).toBe(0);

    // Management can reach internet DNS
    const pingRootDns = await net.exec('management', 'ping -c1 -W3 100.64.0.53');
    expect(pingRootDns.exitCode).toBe(0);

    // DMZ machine can reach internet (through fw-main → fw-isp → fw-ext)
    const dmzToInternet = await net.exec('caddy', 'ping -c1 -W5 100.64.0.53');
    expect(dmzToInternet.exitCode).toBe(0);

    // DNS resolution works through the full chain
    const dnsResult = await net.dig('iamtheinternet.org');
    // Should get NS record or SOA at minimum
    expect(dnsResult.length).toBeGreaterThan(0);

    progress.done('network connectivity verified across all zones');
  }, 180_000);
});
