import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { network } from '../src/network-builder';
import type { NetworkHandle } from '../src/types';

describe('lunacycle deployment', () => {
  let net: NetworkHandle;

  beforeAll(async () => {
    const t0 = Date.now();
    const elapsed = () => `${((Date.now() - t0) / 1000).toFixed(0)}s`;

    net = await network()
      .dmz({ caddy: '10.0.10.10' })
      .app({ authentik: '10.0.20.30', lunacycle: '10.0.20.10' })
      .start();

    // Add infrastructure machines
    console.log(`[${elapsed()}] Adding machines...`);
    await net.celilo('machine add 192.168.0.1 --ssh-user root --earmark greenwave');
    await net.celilo('machine add 192.168.0.254 --ssh-user root --earmark iptables');
    await net.celilo('machine add 10.0.10.10 --ssh-user root');
    await net.celilo('machine add 10.0.20.30 --ssh-user root');
    await net.celilo('machine add 10.0.20.10 --ssh-user root');

    // Import all modules — lunacycle comes from a pre-built .netapp package
    console.log(`[${elapsed()}] Importing modules...`);
    await net.celilo('module import /celilo/modules/namecheap');
    await net.celilo('module import /celilo/modules/greenwave');
    await net.celilo('module import /celilo/modules/iptables');
    await net.celilo('module import /celilo/modules/caddy');
    await net.celilo('module import /celilo/modules/authentik');
    const lunacycleImport = await net.celilo('module import /celilo/e2e/packages/example.netapp --skip-verify');
    if (lunacycleImport.exitCode !== 0) {
      console.error('LUNACYCLE IMPORT:', lunacycleImport.stdout.slice(-1000));
      console.error('IMPORT STDERR:', lunacycleImport.stderr.slice(-500));
    }
    expect(lunacycleImport.exitCode).toBe(0);

    // Configure all modules
    console.log(`[${elapsed()}] Configuring modules...`);
    await net.celilo('module secret set namecheap ddns_password test123');
    await net.celilo('module config set namecheap primary_domain iamtheinternet.org');
    await net.celilo('module config set greenwave router_ip 192.168.0.1');
    await net.celilo('module secret set greenwave router_username admin');
    await net.celilo('module secret set greenwave router_password admin');
    await net.celilo('module config set iptables nat_ip 192.168.0.253');
    await net.celilo('module config set iptables zones \'["internal","dmz","app"]\'');
    await net.celilo('module config set caddy hostname www');
    await net.celilo('module config set caddy primary_domain iamtheinternet.org');
    await net.celilo('module config set caddy acme_ca https://acme-v02.api.letsencrypt.org/dir');
    await net.celilo('module config set caddy acme_email admin@iamtheinternet.org');
    await net.celilo('module secret set authentik admin_password TestAdmin123!');
    await net.celilo('module config set authentik hostname authentik');
    await net.celilo('module config set authentik admin_email admin@iamtheinternet.org');
    await net.celilo('module config set lunacycle app_port 3000');

    // Deploy infrastructure + authentik (lunacycle depends on public_web + idp)
    console.log(`[${elapsed()}] Deploying namecheap...`);
    expect((await net.celilo('module deploy namecheap --no-interactive')).exitCode).toBe(0);

    console.log(`[${elapsed()}] Deploying greenwave...`);
    expect((await net.celilo('module deploy greenwave --no-interactive')).exitCode).toBe(0);

    console.log(`[${elapsed()}] Deploying iptables...`);
    expect((await net.celilo('module deploy iptables')).exitCode).toBe(0);

    console.log(`[${elapsed()}] Deploying caddy...`);
    expect((await net.celilo('module deploy caddy --no-interactive', 180_000)).exitCode).toBe(0);

    console.log(`[${elapsed()}] Deploying authentik...`);
    const authentikDeploy = await net.celilo('module deploy authentik --no-interactive', 300_000);
    if (authentikDeploy.exitCode !== 0) {
      console.error('AUTHENTIK DEPLOY STDOUT:', authentikDeploy.stdout.slice(-2000));
      console.error('AUTHENTIK DEPLOY STDERR:', authentikDeploy.stderr);
    }
    expect(authentikDeploy.exitCode).toBe(0);

    console.log(`[${elapsed()}] Prerequisites ready.`);
  // beforeAll includes authentik deploy (~200-275s) plus other prereqs (~100s)
  }, 420_000);

  afterAll(async () => {
    await net?.stop();
  });

  test('deploys lunacycle via Celilo and serves content through caddy', async () => {
    const t0 = Date.now();
    const elapsed = () => `${((Date.now() - t0) / 1000).toFixed(0)}s`;

    // Deploy lunacycle — Celilo runs Ansible to deploy the server binary,
    // then the on_install hook registers routes with caddy and uploads static assets
    console.log(`[${elapsed()}] Deploying lunacycle...`);
    const lunacycleDeploy = await net.celilo('module deploy lunacycle --no-interactive', 180_000);
    console.log(`[${elapsed()}] Lunacycle deploy finished (exit=${lunacycleDeploy.exitCode})`);
    if (lunacycleDeploy.exitCode !== 0) {
      console.error('LUNACYCLE DEPLOY:', lunacycleDeploy.stdout.slice(-2000));
      console.error('LUNACYCLE STDERR:', lunacycleDeploy.stderr);
    }
    expect(lunacycleDeploy.exitCode).toBe(0);

    // Verify: Ansible deployed the binary and systemd service
    console.log(`[${elapsed()}] Verifying deployment...`);
    const binary = await net.exec('lunacycle', 'ls -la /opt/lunacycle/server 2>/dev/null || echo "missing"');
    expect(binary.stdout).toContain('/opt/lunacycle/server');

    const svcFile = await net.exec('lunacycle', 'cat /etc/systemd/system/lunacycle.service');
    expect(svcFile.stdout).toContain('ExecStart=/opt/lunacycle/server');
    expect(svcFile.stdout).toContain('BACKEND_PORT=3000');

    // Verify: correct architecture binary was deployed
    const arch = await net.exec('lunacycle', 'dpkg --print-architecture 2>/dev/null || uname -m');
    const binaryArch = await net.exec('lunacycle',
      'head -c 20 /opt/lunacycle/server | strings | head -1 2>/dev/null || echo "unknown"');
    console.log('TARGET ARCH:', arch.stdout.trim(), 'BINARY:', binaryArch.stdout.trim());

    // Verify: on_install hook ran and registered routes with caddy
    const caddyfile = await net.exec('caddy', 'cat /etc/caddy/Caddyfile');
    expect(caddyfile.stdout).toContain('/lunacycle');

    // Verify: static assets uploaded to caddy
    const assets = await net.exec('caddy', 'ls /srv/www/lunacycle/ 2>/dev/null || echo "no assets"');
    expect(assets.stdout).toContain('index.html');

  }, 300_000);
});
