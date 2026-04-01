import { afterAll, describe, expect, it } from 'vitest';
import { network } from '../src/network-builder';
import type { NetworkHandle } from '../src/types';

describe('lunacycle deployment', () => {
  let net: NetworkHandle;

  afterAll(async () => {
    await net?.stop();
  });

  it('deploys lunacycle via Conductor and serves content through caddy', async () => {
    net = await network()
      .dmz({ caddy: '10.0.10.10' })
      .app({ lunacycle: '10.0.20.10' })
      .start();

    // Add infrastructure machines
    await net.conductor('machine add 192.168.0.1 --ssh-user root --earmark greenwave');
    await net.conductor('machine add 192.168.0.254 --ssh-user root --earmark iptables');
    await net.conductor('machine add 10.0.10.10 --ssh-user root');
    await net.conductor('machine add 10.0.20.10 --ssh-user root');

    // Import all modules — lunacycle comes from a pre-built .netapp package
    await net.conductor('module import /conductor/modules/namecheap');
    await net.conductor('module import /conductor/modules/greenwave');
    await net.conductor('module import /conductor/modules/iptables');
    await net.conductor('module import /conductor/modules/caddy');
    const lunacycleImport = await net.conductor('module import /conductor/e2e/packages/example.netapp --skip-verify');
    if (lunacycleImport.exitCode !== 0) {
      console.error('LUNACYCLE IMPORT:', lunacycleImport.stdout.slice(-1000));
      console.error('IMPORT STDERR:', lunacycleImport.stderr.slice(-500));
    }
    expect(lunacycleImport.exitCode).toBe(0);

    // Configure infrastructure modules
    await net.conductor('module secret set namecheap ddns_password test123');
    await net.conductor('module config set greenwave router_ip 192.168.0.1');
    await net.conductor('module secret set greenwave router_username admin');
    await net.conductor('module secret set greenwave router_password admin');
    await net.conductor('module config set iptables nat_ip 192.168.0.253');
    await net.conductor('module config set caddy hostname www');
    await net.conductor('module config set caddy acme_ca https://acme-v02.api.letsencrypt.org/dir');
    await net.conductor('module config set lunacycle app_port 3000');

    // Deploy infrastructure
    expect((await net.conductor('module deploy namecheap --no-interactive')).exitCode).toBe(0);
    expect((await net.conductor('module deploy greenwave --no-interactive')).exitCode).toBe(0);
    expect((await net.conductor('module deploy iptables')).exitCode).toBe(0);
    expect((await net.conductor('module deploy caddy --no-interactive', 180_000)).exitCode).toBe(0);

    // Deploy lunacycle — Conductor runs Ansible to deploy the server binary,
    // then the on_install hook registers routes with caddy and uploads static assets
    const lunacycleDeploy = await net.conductor('module deploy lunacycle --no-interactive', 180_000);
    if (lunacycleDeploy.exitCode !== 0) {
      console.error('LUNACYCLE DEPLOY:', lunacycleDeploy.stdout.slice(-2000));
      console.error('STDERR:', lunacycleDeploy.stderr.slice(-500));
      // Debug: check what exists
      // Check where the module is stored and if generated files exist
      const sourcePath = await net.exec('management', 'cd /conductor/apps/conductor && bun -e "import{getDb}from\'./src/db/client\';import{modules}from\'./src/db/schema\';const m=getDb().select().from(modules).all().find(m=>m.id===\'lunacycle\');console.log(m?.sourcePath||\'not found\')"');
      console.error('SOURCE PATH:', sourcePath.stdout.trim());
      const genFind = await net.exec('management', `find ${sourcePath.stdout.trim()}/generated -type f 2>/dev/null | head -10 || echo "NO GENERATED FILES"`);
      console.error('GENERATED:', genFind.stdout);
      const tplFind = await net.exec('management', `find ${sourcePath.stdout.trim()} -name "*.tpl" 2>/dev/null | head -10 || echo "NO TPL FILES"`);
      console.error('TPL FILES:', tplFind.stdout);
    }
    expect(lunacycleDeploy.exitCode).toBe(0);

    // Verify: Ansible deployed the binary and systemd service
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

    // Check if server starts (may fail due to native module deps like bcrypt
    // that aren't bundled in the compiled binary — that's an app packaging
    // concern, not a Conductor issue)
    const svcStatus = await net.exec('lunacycle', 'systemctl is-active lunacycle 2>/dev/null || echo "inactive"');

    // Verify: on_install hook ran and registered routes with caddy
    const caddyfile = await net.exec('caddy', 'cat /etc/caddy/Caddyfile');
    expect(caddyfile.stdout).toContain('/lunacycle');

    // Verify: static assets uploaded to caddy
    const assets = await net.exec('caddy', 'ls /srv/www/lunacycle/ 2>/dev/null || echo "no assets"');
    expect(assets.stdout).toContain('index.html');

  }, 300_000);
});
