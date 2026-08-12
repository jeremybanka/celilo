import { afterAll, describe, expect, test } from 'bun:test';
import { greenwaveRouterIp, progress } from '@celilo/e2e';
import { CADDY_DEPLOYMENT } from '@celilo/e2e/fixtures';
import type { NetworkHandle } from '@celilo/e2e/types';

/**
 * The Axon Q1000K and the GreenWave C4000XG speak an identical CGI protocol.
 * The ONLY difference is the TR-181 vendor extension prefix, so that is what
 * this suite exists to pin — `.axonRouter()` puts the shared fw-isp simulator
 * in Axon mode, and the assertions below fail if the module's spelling and the
 * router's spelling ever drift apart.
 *
 * `greenwaveRouterIp()` still names the address: there is one fw-isp container
 * in the topology regardless of which device it impersonates.
 */
describe('axon port forwarding', () => {
  let net: NetworkHandle;

  afterAll(async () => {
    await net?.stop();
  });

  test('forwards ports from ISP external to internal machines', async () => {
    net = await CADDY_DEPLOYMENT().axonRouter().start();

    progress('starting HTTP server on caddy', 'HTTP server started');
    await net.exec('caddy', 'bash -c "echo listening | nc -l -p 8080 &"');

    progress('logging into router API', 'router login successful');
    const loginResult = await net.exec(
      'fw-isp',
      `curl -sk -X POST https://${greenwaveRouterIp()}/cgi/cgi_action -d 'username=admin&password=admin' -c /tmp/cookies`,
    );
    expect(loginResult.exitCode).toBe(0);

    // Body field order and spelling mirror buildAddPortForwardBody() in
    // modules/axon/scripts/router-api.ts — X_AXON_INTERFACE, not the C4000XG's
    // chipset-named X_LANTIQ_COM_INTERFACE.
    progress('adding port forward rule', 'port forward added');
    const addResult = await net.exec(
      'fw-isp',
      `curl -sk -X POST https://${greenwaveRouterIp()}/cgi/cgi_set -b /tmp/cookies -H 'X-Requested-With: XMLHttpRequest' -d 'Object=Device.NAT.PortMapping&Operation=Add&ExternalPort=8080&ExternalPortEndRange=8080&InternalPort=8080&InternalClient=10.226.10.10&Enable=1&Description=test_forward&Protocol=TCP&X_AXON_Via=UI&AllInterfaces=0&RemoteHost=&X_AXON_INTERFACE=wan'`,
    );
    expect(addResult.exitCode).toBe(0);

    progress('verifying port forward in listing', 'port forward listed');
    const listResult = await net.exec(
      'fw-isp',
      `curl -sk https://${greenwaveRouterIp()}/cgi/cgi_get?Object=Device.NAT.PortMapping. -b /tmp/cookies`,
    );
    expect(listResult.stdout).toContain('8080');
    expect(listResult.stdout).toContain('10.226.10.10');

    // The provenance tag round-trips under the Axon spelling. Asserting the
    // GreenWave spelling is ABSENT is the half that actually bites: without it
    // this test passes against a simulator still in C4000XG mode, and the fork
    // would be gated by a suite that never noticed the prefix.
    expect(listResult.stdout).toContain('X_AXON_Via');
    expect(listResult.stdout).not.toContain('X_GWS_Via');
    expect(listResult.stdout).not.toContain('X_LANTIQ_COM_INTERFACE');

    progress.done('port forward created and listed under the X_AXON_ prefix');
  }, 120_000);
});
