import { afterAll, describe, expect, test } from 'bun:test';
import { network, progress, ZONE_GATEWAYS, type NetworkHandle } from '@celilo/e2e';

describe('e2e smoke test', () => {
  let net: NetworkHandle;

  afterAll(async () => {
    await net?.stop();
  });

  test('starts the network and verifies basic connectivity', async () => {
    net = await network()
      .dmz({ caddy: '10.226.10.10' })
      .withRoutingVerification()
      .start();

    // Management can reach fw-main
    progress('pinging fw-main from management', 'fw-main reachable');
    const pingFwMain = await net.exec('management', `ping -c1 -W3 ${ZONE_GATEWAYS.internal}`);
    expect(pingFwMain.exitCode).toBe(0);

    // Management can reach dmz machine
    progress('pinging caddy from management', 'caddy reachable');
    const pingCaddy = await net.exec('management', 'ping -c1 -W3 10.226.10.10');
    expect(pingCaddy.exitCode).toBe(0);

    // Management can reach internet DNS
    progress('pinging internet DNS from management', 'internet DNS reachable');
    const pingRootDns = await net.exec('management', 'ping -c1 -W3 100.64.0.53');
    expect(pingRootDns.exitCode).toBe(0);

    // DMZ machine can reach internet (through fw-main → fw-isp → fw-ext)
    progress('pinging internet from DMZ', 'DMZ has internet access');
    const dmzToInternet = await net.exec('caddy', 'ping -c1 -W5 100.64.0.53');
    expect(dmzToInternet.exitCode).toBe(0);

    // DNS resolution works through the full chain
    progress('verifying DNS resolution chain', 'DNS resolves');
    const dnsResult = await net.dig('iamtheinternet.org');
    // Should get NS record or SOA at minimum
    expect(dnsResult.length).toBeGreaterThan(0);

    progress.done('network connectivity verified across all zones');
  }, 180_000);
});
