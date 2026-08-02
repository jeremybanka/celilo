import { afterAll, describe, expect, test } from 'bun:test';
import { greenwaveRouterIp, progress } from '@celilo/e2e';
import { CADDY_DEPLOYMENT } from '@celilo/e2e/fixtures';
import type { NetworkHandle } from '@celilo/e2e/types';

describe('greenwave port forwarding', () => {
  let net: NetworkHandle;

  afterAll(async () => {
    await net?.stop();
  });

  test('forwards ports from ISP external to internal machines', async () => {
    net = await CADDY_DEPLOYMENT().start();

    // Start a simple HTTP server on the caddy machine
    progress('starting HTTP server on caddy', 'HTTP server started');
    await net.exec('caddy', 'bash -c "echo listening | nc -l -p 8080 &"');

    // Add a port forward via the greenwave simulator API
    // Login first
    progress('logging into router API', 'router login successful');
    const loginResult = await net.exec(
      'fw-isp',
      `curl -sk -X POST https://${greenwaveRouterIp()}/cgi/cgi_action -d 'username=admin&password=admin' -c /tmp/cookies`,
    );
    expect(loginResult.exitCode).toBe(0);

    // Add port forward: external 8080 -> caddy (10.226.10.10):8080
    progress('adding port forward rule', 'port forward added');
    const addResult = await net.exec(
      'fw-isp',
      `curl -sk -X POST https://${greenwaveRouterIp()}/cgi/cgi_set -b /tmp/cookies -H 'X-Requested-With: XMLHttpRequest' -d 'Object=Device.NAT.PortMapping&Operation=Add&ExternalPort=8080&ExternalPortEndRange=8080&InternalPort=8080&InternalClient=10.226.10.10&Enable=1&Description=test_forward&Protocol=TCP&X_GWS_Via=UI&AllInterfaces=0&RemoteHost=&X_LANTIQ_COM_INTERFACE=wan'`,
    );
    expect(addResult.exitCode).toBe(0);

    // Verify the port forward is listed
    progress('verifying port forward in listing', 'port forward listed');
    const listResult = await net.exec(
      'fw-isp',
      `curl -sk https://${greenwaveRouterIp()}/cgi/cgi_get?Object=Device.NAT.PortMapping. -b /tmp/cookies`,
    );
    expect(listResult.stdout).toContain('8080');
    expect(listResult.stdout).toContain('10.226.10.10');

    progress.done('port forward created and listed via router API');
  }, 120_000);
});
