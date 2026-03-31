import { afterAll, describe, expect, it } from 'vitest';
import { AUTHENTIK_DEPLOYMENT } from '../src/fixtures';
import type { NetworkHandle } from '../src/types';

describe('authentik module orchestration', () => {
  let net: NetworkHandle;

  afterAll(async () => {
    await net?.stop();
  });

  it('imports and configures authentik with dependency chain', async () => {
    net = await AUTHENTIK_DEPLOYMENT().start();

    // Add machines with earmarks
    await net.conductor('machine add 192.168.0.1 --ssh-user root --earmark greenwave');
    await net.conductor('machine add 192.168.0.254 --ssh-user root --earmark iptables');
    await net.conductor('machine add 10.0.10.10 --ssh-user root');
    await net.conductor('machine add 10.0.20.30 --ssh-user root');

    // Import all modules in dependency order
    await net.conductor('module import /conductor/modules/namecheap');
    await net.conductor('module import /conductor/modules/greenwave');
    await net.conductor('module import /conductor/modules/iptables');
    await net.conductor('module import /conductor/modules/caddy');
    await net.conductor('module import /conductor/modules/authentik');

    // Verify authentik is listed
    const list = await net.conductor('module list');
    expect(list.stdout).toContain('authentik');

    // Configure prerequisite modules
    await net.conductor('module secret set namecheap ddns_password test123');
    await net.conductor('module config set greenwave router_ip 192.168.0.1');
    await net.conductor('module secret set greenwave router_username admin');
    await net.conductor('module secret set greenwave router_password admin');
    await net.conductor('module config set iptables nat_ip 192.168.0.253');
    await net.conductor('module config set caddy hostname www');
    await net.conductor('module config set caddy acme_ca https://acme-v02.api.letsencrypt.org/dir');

    // Configure authentik
    // admin_password is the only user-provided secret; the rest auto-generate
    await net.conductor('module secret set authentik admin_password TestAdmin123!');
    await net.conductor('module config set authentik hostname authentik');

    // Deploy prerequisite modules
    const namecheapDeploy = await net.conductor('module deploy namecheap --no-interactive');
    expect(namecheapDeploy.exitCode).toBe(0);

    const greenwaveDeploy = await net.conductor('module deploy greenwave --no-interactive');
    expect(greenwaveDeploy.exitCode).toBe(0);

    const iptablesDeploy = await net.conductor('module deploy iptables');
    expect(iptablesDeploy.exitCode).toBe(0);

    const caddyDeploy = await net.conductor('module deploy caddy --no-interactive', 180_000);
    expect(caddyDeploy.exitCode).toBe(0);

    // Deploy authentik
    // Note: In the e2e environment, this deploys to a Docker container that simulates
    // an LXC machine. The Ansible role installs Docker and runs docker-compose inside it.
    // This is Docker-in-Docker which works but is resource-intensive.
    // The deployment may take longer than caddy due to pulling Docker images.
    const authentikDeploy = await net.conductor('module deploy authentik --no-interactive', 300_000);
    expect(authentikDeploy.exitCode).toBe(0);

    // Verify: Authentik API is responding on the container
    await net.waitFor(
      async () => {
        const result = await net.exec('authentik',
          'curl -sf http://localhost:9000/api/v3/admin/version/ -H "Authorization: Bearer $(cat /opt/authentik/.env | grep AUTHENTIK_BOOTSTRAP_TOKEN | cut -d= -f2)" 2>/dev/null');
        return result.stdout.includes('version');
      },
      120_000,
      'Authentik API readiness',
    );

    // Verify: DNS resolves auth.iamtheinternet.org
    await net.waitFor(
      async () => {
        const ip = await net.dig('auth.iamtheinternet.org');
        return ip.length > 0;
      },
      30_000,
      'DNS resolution for auth.iamtheinternet.org',
    );

    // Verify: HTTPS accessible from the internet (via caddy reverse proxy)
    const curl = await net.exec('fw-ext',
      'curl -s --cacert /usr/local/share/ca-certificates/pebble-acme-root.crt https://auth.iamtheinternet.org/ -o /dev/null -w "%{http_code}" 2>/dev/null || echo "failed"');
    // Authentik redirects to login flow, so 200 or 302 are both valid
    const status = curl.stdout.trim();
    expect(['200', '302', '301']).toContain(status);
  }, 300_000);
});
