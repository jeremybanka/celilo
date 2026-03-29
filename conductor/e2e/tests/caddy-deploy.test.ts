import { afterAll, describe, expect, it } from 'vitest';
import { CADDY_DEPLOYMENT } from '../src/fixtures';
import type { NetworkHandle } from '../src/types';

describe('caddy full deployment', () => {
  let net: NetworkHandle;

  afterAll(async () => {
    await net?.stop();
  });

  it('deploys caddy with DNS registration and HTTPS certificate', async () => {
    net = await CADDY_DEPLOYMENT().start();

    // Step 1: Add the caddy machine
    await net.conductor(
      'machine add 10.0.10.10 --ssh-user root --ssh-key /root/.ssh/id_ed25519 --zone dmz',
    );

    // Step 2: Import modules
    await net.conductor('module import /conductor/modules/namecheap');
    await net.conductor('module import /conductor/modules/caddy');

    // Step 3: Configure namecheap with test DDNS password
    await net.conductor('secret set namecheap ddns_password test123');

    // Step 4: Deploy namecheap (registers DNS)
    const namecheapDeploy = await net.conductor('module deploy namecheap');
    expect(namecheapDeploy.exitCode).toBe(0);

    // Step 5: Deploy caddy (triggers DDNS registration, Ansible installs Caddy, ACME cert)
    const caddyDeploy = await net.conductor('module deploy caddy');
    expect(caddyDeploy.exitCode).toBe(0);

    // Step 6: Verify DNS resolves www.iamtheinternet.com
    await net.waitFor(
      async () => {
        const ip = await net.dig('www.iamtheinternet.com');
        return ip.length > 0;
      },
      30_000,
      'DNS resolution for www.iamtheinternet.com',
    );

    // Step 7: Verify HTTPS works from outside the network
    const curl = await net.exec(
      'fw-ext',
      'curl -s https://www.iamtheinternet.com',
    );
    expect(curl.stdout).toContain('Caddy');
  }, 300_000); // 5 minutes for full deployment
});
