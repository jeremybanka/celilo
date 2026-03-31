import { afterAll, describe, expect, it } from 'vitest';
import { AUTHENTIK_DEPLOYMENT } from '../src/fixtures';
import type { NetworkHandle } from '../src/types';

describe('authentik module orchestration', () => {
  let net: NetworkHandle;

  afterAll(async () => {
    await net?.stop();
  });

  it('deploys authentik with Docker via Ansible', async () => {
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

    // Configure prerequisite modules
    await net.conductor('module secret set namecheap ddns_password test123');
    await net.conductor('module config set greenwave router_ip 192.168.0.1');
    await net.conductor('module secret set greenwave router_username admin');
    await net.conductor('module secret set greenwave router_password admin');
    await net.conductor('module config set iptables nat_ip 192.168.0.253');
    await net.conductor('module config set caddy hostname www');
    await net.conductor('module config set caddy acme_ca https://acme-v02.api.letsencrypt.org/dir');

    // Configure authentik — only admin_password is user-provided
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
    const authentikDeploy = await net.conductor('module deploy authentik --no-interactive', 300_000);
    if (authentikDeploy.exitCode !== 0) {
      // Check what got deployed on the target
      // Check service and docker status
      const svcStatus = await net.exec('authentik', 'systemctl status authentik 2>&1 | head -15 || echo "no svc"');
      console.error('SVC STATUS:', svcStatus.stdout);
      const dockerPs = await net.exec('authentik', 'docker ps -a 2>&1');
      console.error('DOCKER PS:', dockerPs.stdout);
      const composeLog = await net.exec('authentik', 'cd /opt/authentik && docker compose logs --tail 20 2>&1 || echo "no compose logs"');
      console.error('COMPOSE LOGS:', composeLog.stdout.slice(-1500));
    }
    expect(authentikDeploy.exitCode).toBe(0);

    // Verify: Authentik API is responding on the container
    await net.waitFor(
      async () => {
        const result = await net.exec('authentik',
          'curl -sf http://localhost:9000/api/v3/admin/version/ -H "Authorization: Bearer $(grep AUTHENTIK_BOOTSTRAP_TOKEN /opt/authentik/.env | cut -d= -f2)" 2>/dev/null');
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
  }, 300_000);
});
