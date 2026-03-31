import { afterAll, describe, expect, it } from 'vitest';
import { AUTHENTIK_DEPLOYMENT } from '../src/fixtures';
import type { NetworkHandle } from '../src/types';

describe('authentik module orchestration', () => {
  let net: NetworkHandle;

  afterAll(async () => {
    await net?.stop();
  });

  it('imports and configures authentik with full dependency chain', async () => {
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

    // Configure authentik — only admin_password is user-provided
    // The other 3 secrets (secret_key, postgres_password, bootstrap_token) auto-generate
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
    // Note: Ansible will fail at Docker installation because the e2e environment's
    // apt proxy cannot reach download.docker.com. This is a known limitation —
    // Docker-in-Docker requires HTTPS access that the simulated network doesn't provide.
    // We verify the pipeline up to and including Ansible invocation.
    const authentikDeploy = await net.conductor('module deploy authentik --no-interactive', 300_000);

    // Verify the deployment pipeline ran correctly even if Ansible fails on Docker install
    const stdout = authentikDeploy.stdout;
    expect(stdout).toContain('Infrastructure selected: machine');
    expect(stdout).toContain('Auto-generated');
    expect(stdout).toContain('Validation passed');
    expect(stdout).toContain('Deploying software');

    // Verify generated Ansible files are correct
    const playbook = await net.exec('management',
      'cat /var/lib/conductor/modules/authentik/generated/ansible/playbook.yml');
    expect(playbook.stdout).toContain('Deploy Authentik Identity Provider');
    expect(playbook.stdout).toContain('authentik_version');

    const inventory = await net.exec('management',
      'cat /var/lib/conductor/modules/authentik/generated/ansible/inventory/hosts.ini');
    expect(inventory.stdout).toContain('10.0.20.30');
    expect(inventory.stdout).toContain('authentik');

    // Verify secrets were auto-generated and stored in the Ansible secrets file
    const secretsExist = await net.exec('management',
      'test -f /var/lib/conductor/modules/authentik/generated/ansible/secrets.yml && echo "exists" || echo "missing"');
    expect(secretsExist.stdout.trim()).toBe('exists');

    // Verify the Docker Compose template was rendered correctly
    const dockerCompose = await net.exec('management',
      'cat /var/lib/conductor/modules/authentik/generated/ansible/roles/authentik/templates/docker-compose.yml.j2');
    expect(dockerCompose.stdout).toContain('goauthentik/server');
    expect(dockerCompose.stdout).toContain('postgresql');
    expect(dockerCompose.stdout).toContain('redis');
  }, 300_000);
});
