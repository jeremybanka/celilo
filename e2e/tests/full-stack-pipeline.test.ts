/**
 * Full Stack Pipeline Test
 *
 * Deploys the complete Celilo stack in layers on a single network:
 *   1. Infrastructure: namecheap, greenwave, iptables
 *   2. Web: caddy with HTTPS via simulated internet
 *   3. Identity: authentik with Docker
 *   4. Backup/restore: create user, backup, delete, restore, verify
 *
 * Each stage depends on the previous. If caddy fails, authentik is
 * skipped. If authentik fails, backup/restore is skipped.
 *
 * Replaces: caddy-deploy, authentik-deploy, authentik-backup-restore
 */

import { afterAll, describe, expect, test } from 'bun:test';
import { network, progress } from '@celilo/e2e';
import type { NetworkHandle } from '@celilo/e2e/types';

function b64(content: string): string {
  return Buffer.from(content).toString('base64');
}

function assertDeploy(result: { exitCode: number; stdout: string; stderr: string }, label: string) {
  if (result.exitCode !== 0) {
    throw new Error(
      `${label} deploy failed (exit ${result.exitCode}):\n${result.stdout.slice(-1500)}\n${result.stderr.slice(-500)}`,
    );
  }
}

// -- Python scripts for authentik user management --

const CREATE_USER_SCRIPT = `
import urllib.request, json, sys
token = open('/opt/authentik/.env').read().split('AUTHENTIK_BOOTSTRAP_TOKEN=')[1].split('\\n')[0]
headers = {'Authorization': f'Bearer {token}', 'Content-Type': 'application/json'}
data = json.dumps({'username': 'delete_me', 'name': 'Delete Me', 'is_active': True, 'email': 'delete_me@test.local'}).encode()
req = urllib.request.Request('http://localhost:9000/api/v3/core/users/', data=data, method='POST', headers=headers)
try:
    user = json.loads(urllib.request.urlopen(req).read())
    print(f'CREATED:{user["pk"]}')
except urllib.error.HTTPError as e:
    body = e.read().decode()
    if 'already exists' in body or 'unique' in body.lower():
        req2 = urllib.request.Request('http://localhost:9000/api/v3/core/users/?username=delete_me', headers=headers)
        users = json.loads(urllib.request.urlopen(req2).read())
        print(f'EXISTS:{users["results"][0]["pk"]}' if users['results'] else f'ERROR:{body}')
    else:
        print(f'ERROR:{body}'); sys.exit(1)
`;

const DELETE_USER_SCRIPT = `
import urllib.request, json, sys
token = open('/opt/authentik/.env').read().split('AUTHENTIK_BOOTSTRAP_TOKEN=')[1].split('\\n')[0]
headers = {'Authorization': f'Bearer {token}', 'Content-Type': 'application/json'}
req = urllib.request.Request('http://localhost:9000/api/v3/core/users/?username=delete_me', headers=headers)
users = json.loads(urllib.request.urlopen(req).read())
if not users['results']: print('NOT_FOUND'); sys.exit(0)
pk = users['results'][0]['pk']
urllib.request.urlopen(urllib.request.Request(f'http://localhost:9000/api/v3/core/users/{pk}/', method='DELETE', headers=headers))
print(f'DELETED:{pk}')
`;

const CHECK_USER_SCRIPT = `
import urllib.request, json
token = open('/opt/authentik/.env').read().split('AUTHENTIK_BOOTSTRAP_TOKEN=')[1].split('\\n')[0]
headers = {'Authorization': f'Bearer {token}'}
req = urllib.request.Request('http://localhost:9000/api/v3/core/users/?username=delete_me', headers=headers)
users = json.loads(urllib.request.urlopen(req).read())
print(f'FOUND:{users["results"][0]["pk"]}' if users['results'] else 'NOT_FOUND')
`;

// -- Pipeline --

describe('full stack pipeline', () => {
  let net: NetworkHandle;
  let stageError: string | null = null;

  /** Skip this test if a prior stage failed */
  function requireStage(stage: string) {
    if (stageError) {
      throw new Error(`Skipped: ${stage} stage failed — ${stageError}`);
    }
  }

  afterAll(async () => {
    await net?.stop();
  });

  // Stage 0: Start network with all machines we'll need
  test('start network', async () => {
    net = await network()
      .dmz({ caddy: '10.0.10.10' })
      .app({ authentik: '10.0.20.30' })
      .start();

    progress('adding machines');
    await net.celilo('machine add 192.168.0.1 --ssh-user root --earmark greenwave');
    await net.celilo('machine add 192.168.0.254 --ssh-user root --earmark iptables');
    await net.celilo('machine add 10.0.10.10 --ssh-user root');
    await net.celilo('machine add 10.0.20.30 --ssh-user root');

    progress('importing modules');
    await net.celilo('module import /celilo/modules/namecheap');
    await net.celilo('module import /celilo/modules/greenwave');
    await net.celilo('module import /celilo/modules/iptables');
    await net.celilo('module import /celilo/modules/caddy');
    await net.celilo('module import /celilo/modules/authentik');

    progress('configuring modules');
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
    progress.done('network ready, modules imported and configured');
  }, 120_000);

  // Stage 1: Deploy infrastructure modules
  test('deploy infrastructure (namecheap, greenwave, iptables)', async () => {
    try {
      requireStage('network');

      progress('deploying namecheap');
      assertDeploy(await net.celilo('module deploy namecheap --no-interactive'), 'namecheap');

      progress('deploying greenwave');
      assertDeploy(await net.celilo('module deploy greenwave --no-interactive'), 'greenwave');

      progress('deploying iptables');
      assertDeploy(await net.celilo('module deploy iptables'), 'iptables');

      // Verify iptables rules on fw-main
      const rules = await net.exec('fw-main', 'iptables -L -n');
      expect(rules.exitCode).toBe(0);
      progress.done('infrastructure deployed');
    } catch (err) {
      stageError = `infrastructure: ${err instanceof Error ? err.message : String(err)}`;
      throw err;
    }
  }, 120_000);

  // Stage 2: Deploy caddy with HTTPS
  test('deploy caddy and verify HTTPS', async () => {
    try {
      requireStage('infrastructure');

      progress('deploying caddy');
      const caddy = await net.celilo('module deploy caddy --no-interactive', 180_000);
      if (caddy.exitCode !== 0) {
        const journal = await net.exec('caddy', 'journalctl -xeu caddy.service --no-pager -n 30 2>&1 || echo "No logs"');
        console.error('[DEBUG] Caddy journal:\n', journal.stdout);
        const caddyfile = await net.exec('caddy', 'cat /etc/caddy/Caddyfile 2>&1 || echo "No Caddyfile"');
        console.error('[DEBUG] Caddyfile:\n', caddyfile.stdout);
      }
      assertDeploy(caddy, 'caddy');

      // Verify DNS resolves
      progress('verifying DNS resolution');
      await net.waitFor(
        async () => {
          const ip = await net.dig('www.iamtheinternet.org');
          return ip.length > 0;
        },
        30_000,
        'DNS resolution for www.iamtheinternet.org',
      );

      // Verify ACME certificate
      progress('verifying ACME certificate');
      await net.waitFor(
        async () => {
          const result = await net.exec('caddy', 'find /var/lib/caddy -name "*.crt" 2>/dev/null');
          return result.stdout.trim().length > 0;
        },
        60_000,
        'ACME certificate issuance',
      );

      // Verify HTTPS from the internet
      progress('verifying HTTPS from internet');
      const curl = await net.exec('fw-ext',
        'curl -s --cacert /usr/local/share/ca-certificates/pebble-acme-root.crt https://www.iamtheinternet.org');
      expect(curl.stdout).toContain('Caddy reverse proxy is running');

      progress.done('caddy deployed with valid HTTPS');
    } catch (err) {
      stageError = `caddy: ${err instanceof Error ? err.message : String(err)}`;
      throw err;
    }
  }, 300_000);

  // Stage 3: Deploy authentik
  test('deploy authentik and verify API', async () => {
    try {
      requireStage('caddy');

      progress('deploying authentik');
      const authentikDeploy = await net.celilo('module deploy authentik --no-interactive', 300_000);
      progress(`authentik deploy finished (exit=${authentikDeploy.exitCode})`);
      if (authentikDeploy.exitCode !== 0) {
        console.error('STDOUT:', authentikDeploy.stdout.slice(-2000));
        console.error('STDERR:', authentikDeploy.stderr);
        const dockerPs = await net.exec('authentik', 'docker ps -a 2>&1');
        console.error('DOCKER PS:', dockerPs.stdout);
        const logs = await net.exec('authentik', 'docker logs authentik-server-1 2>&1 | tail -40 || echo "no logs"');
        console.error('SERVER LOGS:', logs.stdout);
      }
      assertDeploy(authentikDeploy, 'authentik');

      // Verify Docker containers running
      progress('verifying containers');
      const dockerPs = await net.exec('authentik', 'docker ps --format "{{.Names}}" 2>/dev/null');
      expect(dockerPs.stdout).toContain('authentik-server');
      expect(dockerPs.stdout).toContain('authentik-postgresql');
      expect(dockerPs.stdout).toContain('authentik-redis');

      // Verify API responds
      progress('verifying API');
      const apiProbe = await net.exec('authentik',
        'python3 -c "' +
        "import urllib.request; " +
        "token = open('/opt/authentik/.env').read().split('AUTHENTIK_BOOTSTRAP_TOKEN=')[1].split('\\n')[0]; " +
        "req = urllib.request.Request('http://localhost:9000/api/v3/core/users/me/', headers={'Authorization': f'Bearer {token}'}); " +
        "print(urllib.request.urlopen(req).read().decode())" +
        '" 2>&1');
      expect(apiProbe.stdout).toContain('akadmin');

      // Verify on_install hook ran
      expect(authentikDeploy.stdout).toContain('on_install');

      progress.done('authentik deployed with working API');
    } catch (err) {
      stageError = `authentik: ${err instanceof Error ? err.message : String(err)}`;
      throw err;
    }
  }, 420_000);

  // Stage 4: Backup, delete user, restore, verify user returns
  test('backup and restore preserves data', async () => {
    requireStage('authentik');

    // Set container_ip for backup hook (dynamic key, not in manifest)
    const setIpScript = `
import Database from 'bun:sqlite';
const db = new Database('/var/lib/celilo/celilo.db');
db.prepare('INSERT OR REPLACE INTO module_configs (module_id, key, value, created_at, updated_at) VALUES (?, ?, ?, unixepoch(), unixepoch())').run('authentik', 'container_ip', '10.0.20.30');
console.log('OK');
`;
    await net.exec('management', `echo '${Buffer.from(setIpScript).toString('base64')}' | base64 -d | bun run -`);

    // Set up backup storage
    progress('setting up backup storage');
    const storageAdd = await net.celilo('storage add local --name TestBackups --path /tmp/celilo-test-backups');
    assertDeploy(storageAdd, 'storage add');

    // Create test user
    progress('creating test user');
    await net.exec('authentik', `echo ${b64(CREATE_USER_SCRIPT)} | base64 -d > /tmp/create-user.py`);
    const createResult = await net.exec('authentik', 'python3 /tmp/create-user.py 2>&1');
    progress(`create user: ${createResult.stdout.trim()}`);
    expect(createResult.exitCode).toBe(0);
    expect(createResult.stdout).toMatch(/CREATED:\d+|EXISTS:\d+/);

    // Verify user exists
    await net.exec('authentik', `echo ${b64(CHECK_USER_SCRIPT)} | base64 -d > /tmp/check-user.py`);
    const checkBefore = await net.exec('authentik', 'python3 /tmp/check-user.py 2>&1');
    expect(checkBefore.stdout).toContain('FOUND:');

    // Create backup
    progress('creating backup');
    const backupCreate = await net.celilo('backup create --force', 120_000);
    progress(`backup: exit=${backupCreate.exitCode}`);
    expect(backupCreate.exitCode).toBe(0);
    expect(backupCreate.stdout).toContain('authentik backed up');

    // Get backup ID
    const backupList = await net.celilo('backup list');
    const authentikLine = backupList.stdout.split('\n').find((line) => line.includes('authentik') && line.includes('✓'));
    const backupId = authentikLine?.trim().match(/[a-f0-9]{8}/)?.[0];
    expect(backupId).toBeDefined();
    progress(`backup ID: ${backupId}`);

    // Delete user
    progress('deleting test user');
    await net.exec('authentik', `echo ${b64(DELETE_USER_SCRIPT)} | base64 -d > /tmp/delete-user.py`);
    const deleteResult = await net.exec('authentik', 'python3 /tmp/delete-user.py 2>&1');
    expect(deleteResult.stdout).toMatch(/DELETED:\d+/);

    // Verify user gone
    const checkGone = await net.exec('authentik', 'python3 /tmp/check-user.py 2>&1');
    expect(checkGone.stdout).toContain('NOT_FOUND');

    // Restore
    progress(`restoring backup ${backupId}`);
    const restore = await net.celilo(`backup restore ${backupId} --yes`, 300_000);
    progress(`restore: exit=${restore.exitCode}`);
    expect(restore.exitCode).toBe(0);
    expect(restore.stdout).toContain('on_restore completed');

    // Wait for API after restore
    progress('waiting for API after restore');
    await net.waitFor(
      async () => {
        const r = await net.exec('authentik',
          'curl -sf -o /dev/null -w "%{http_code}" http://localhost:9000/-/health/ready/ 2>/dev/null');
        return r.stdout.trim() === '204';
      },
      300_000,
      'Authentik API after restore',
    );

    // Verify user is back
    const checkBack = await net.exec('authentik', 'python3 /tmp/check-user.py 2>&1');
    progress(`after restore: ${checkBack.stdout.trim()}`);
    expect(checkBack.stdout).toContain('FOUND:');

    progress.done('backup/restore cycle verified');
  }, 600_000);
});
