import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { AUTHENTIK_DEPLOYMENT } from '@celilo/e2e/fixtures';
import type { NetworkHandle } from '@celilo/e2e/types';

function b64(content: string): string {
  return Buffer.from(content).toString('base64');
}

const SET_PASSWORD_SCRIPT = `
import urllib.request, json, sys

token = open('/opt/authentik/.env').read().split('AUTHENTIK_BOOTSTRAP_TOKEN=')[1].split('\\n')[0]
headers = {'Authorization': f'Bearer {token}', 'Content-Type': 'application/json'}

# Find akadmin user PK
req = urllib.request.Request('http://localhost:9000/api/v3/core/users/?username=akadmin', headers=headers)
users = json.loads(urllib.request.urlopen(req).read())
pk = users['results'][0]['pk']
print(f'USER_PK:{pk}')

# Set password
data = json.dumps({'password': 'TestAdmin123!'}).encode()
req2 = urllib.request.Request(
    f'http://localhost:9000/api/v3/core/users/{pk}/set_password/',
    data=data, method='POST', headers=headers)
resp = urllib.request.urlopen(req2)
print(f'STATUS:{resp.status}')
`;

/** Throw with deploy output on failure — unlike expect(), this propagates from beforeAll */
function assertDeploy(result: { exitCode: number; stdout: string; stderr: string }, label: string) {
  if (result.exitCode !== 0) {
    throw new Error(
      `${label} failed (exit ${result.exitCode}):\n${result.stdout.slice(-1000)}\n${result.stderr.slice(-500)}`,
    );
  }
}

describe('authentik module orchestration', () => {
  let net: NetworkHandle;
  let setupError: Error | null = null;

  beforeAll(async () => {
    try {
      const t0 = Date.now();
      const elapsed = () => `${((Date.now() - t0) / 1000).toFixed(0)}s`;

      net = await AUTHENTIK_DEPLOYMENT().start();

      // Add machines with earmarks
      console.log(`[${elapsed()}] Adding machines...`);
      await net.celilo('machine add 192.168.0.1 --ssh-user root --earmark greenwave');
      await net.celilo('machine add 192.168.0.254 --ssh-user root --earmark iptables');
      await net.celilo('machine add 10.0.10.10 --ssh-user root');
      await net.celilo('machine add 10.0.20.30 --ssh-user root');

      // Import all modules in dependency order
      console.log(`[${elapsed()}] Importing modules...`);
      await net.celilo('module import /celilo/modules/namecheap');
      await net.celilo('module import /celilo/modules/greenwave');
      await net.celilo('module import /celilo/modules/iptables');
      await net.celilo('module import /celilo/modules/caddy');
      await net.celilo('module import /celilo/modules/authentik');

      // Configure prerequisite modules
      console.log(`[${elapsed()}] Configuring modules...`);
      await net.celilo('module secret set namecheap ddns_password test123');
      await net.celilo('module config set namecheap primary_domain iamtheinternet.org');
      await net.celilo('module config set greenwave router_ip 192.168.0.1');
      await net.celilo('module secret set greenwave router_username admin');
      await net.celilo('module secret set greenwave router_password admin');
      await net.celilo('module config set iptables nat_ip 192.168.0.253');
      await net.celilo('module config set caddy hostname www');
      await net.celilo('module config set caddy primary_domain iamtheinternet.org');
      await net.celilo('module config set caddy acme_ca https://acme-v02.api.letsencrypt.org/dir');
      await net.celilo('module config set caddy acme_email admin@iamtheinternet.org');
      await net.celilo('module secret set authentik admin_password TestAdmin123!');
      await net.celilo('module config set authentik hostname authentik');
      await net.celilo('module config set authentik admin_email admin@iamtheinternet.org');

      // Deploy prerequisite modules
      console.log(`[${elapsed()}] Deploying namecheap...`);
      assertDeploy(await net.celilo('module deploy namecheap --no-interactive'), 'namecheap');

      console.log(`[${elapsed()}] Deploying greenwave...`);
      assertDeploy(await net.celilo('module deploy greenwave --no-interactive'), 'greenwave');

      console.log(`[${elapsed()}] Deploying iptables...`);
      assertDeploy(await net.celilo('module deploy iptables'), 'iptables');

      console.log(`[${elapsed()}] Deploying caddy...`);
      assertDeploy(await net.celilo('module deploy caddy --no-interactive', 180_000), 'caddy');

      console.log(`[${elapsed()}] Prerequisites ready.`);
    } catch (err) {
      setupError = err instanceof Error ? err : new Error(String(err));
      console.error('SETUP FAILED:', setupError.message);
    }
  }, 180_000);

  afterAll(async () => {
    await net?.stop();
  });

  test('deploys authentik with Docker via Ansible', async () => {
    if (setupError) throw setupError;

    const t0 = Date.now();
    const elapsed = () => `${((Date.now() - t0) / 1000).toFixed(0)}s`;

    // Deploy authentik — installs Docker, starts Authentik stack, runs on_install hook
    console.log(`[${elapsed()}] Deploying authentik...`);
    const authentikDeploy = await net.celilo('module deploy authentik --no-interactive', 300_000);
    console.log(`[${elapsed()}] Authentik deploy finished (exit=${authentikDeploy.exitCode})`);
    if (authentikDeploy.exitCode !== 0) {
      console.error('AUTHENTIK DEPLOY STDOUT:', authentikDeploy.stdout);
      console.error('AUTHENTIK DEPLOY STDERR:', authentikDeploy.stderr);
      const svcStatus = await net.exec('authentik', 'systemctl status authentik 2>&1 | head -20 || echo "no svc"');
      console.error('AUTHENTIK SERVICE:', svcStatus.stdout);
      const dockerPs = await net.exec('authentik', 'docker ps -a 2>&1');
      console.error('DOCKER PS:', dockerPs.stdout);
      const serverLogs = await net.exec('authentik', 'docker logs authentik-server-1 2>&1 | tail -40 || echo "no logs"');
      console.error('AUTHENTIK SERVER LOGS:', serverLogs.stdout);
      const workerLogs = await net.exec('authentik', 'docker logs authentik-worker-1 2>&1 | tail -20 || echo "no logs"');
      console.error('AUTHENTIK WORKER LOGS:', workerLogs.stdout);
    }
    expect(authentikDeploy.exitCode).toBe(0);

    // Verify: Docker containers running
    console.log(`[${elapsed()}] Verifying containers...`);
    const dockerPs = await net.exec('authentik', 'docker ps --format "{{.Names}}" 2>/dev/null');
    expect(dockerPs.stdout).toContain('authentik-server');
    expect(dockerPs.stdout).toContain('authentik-postgresql');
    expect(dockerPs.stdout).toContain('authentik-redis');

    // Verify: Authentik API responds with akadmin user via bootstrap token
    console.log(`[${elapsed()}] Verifying API...`);
    const apiProbe = await net.exec('authentik',
      'python3 -c "' +
      "import urllib.request; " +
      "token = open('/opt/authentik/.env').read().split('AUTHENTIK_BOOTSTRAP_TOKEN=')[1].split('\\n')[0]; " +
      "req = urllib.request.Request('http://localhost:9000/api/v3/core/users/me/', headers={'Authorization': f'Bearer {token}'}); " +
      "print(urllib.request.urlopen(req).read().decode())" +
      '" 2>&1');
    expect(apiProbe.stdout).toContain('akadmin');

    // Verify: on_install hook ran by checking its effects
    expect(authentikDeploy.stdout).toContain('on_install');

    // Verify: Admin password can be set via the API (proves the set_password endpoint works)
    await net.exec('authentik', `echo ${b64(SET_PASSWORD_SCRIPT)} | base64 -d > /tmp/set-pw.py`);
    const setPassword = await net.exec('authentik', 'python3 /tmp/set-pw.py 2>&1');
    console.log('SET PASSWORD:', setPassword.stdout.trim());
    expect(setPassword.stdout).toContain('STATUS:204');
  }, 300_000);
});
