// cele2e-ci-unsafe: caddy `auth` ACME challenge flakily connection-refused on
// the builder while `www` succeeds concurrently (a load-induced TCP timing
// flicker; not a celilo-code ordering bug). Quarantined out of --ci-safe to keep
// the nightly green while it's fixed deliberately with captured diagnostics —
// see #271 (no-ambient-red policy: #258). --complete still runs it.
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
import { greenwaveRouterIp, network, progress } from '@celilo/e2e';
import type { NetworkHandle } from '@celilo/e2e/types';

function b64(content: string): string {
  return Buffer.from(content).toString('base64');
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
    net = await network().dmz({ caddy: '10.226.10.10' }).app({ authentik: '10.226.20.30' }).start();

    // Honest model: the firewall provides the dmz + app zones before any
    // service is placed in them.
    progress('deploying firewall (provides dmz, app)', 'firewall deployed');
    await net.deployFirewall({ zones: ['dmz', 'app'] });

    progress('adding machines', 'machines added');
    await net.celilo(`machine add ${greenwaveRouterIp()} --ssh-user root --earmark greenwave`);
    await net.celilo('machine add 10.226.10.10 --ssh-user root');
    await net.celilo('machine add 10.226.20.30 --ssh-user root');

    progress('importing modules', 'modules imported');
    await net.celilo('module import /celilo/modules/namecheap');
    await net.celilo('module import /celilo/modules/greenwave');
    await net.celilo('module import /celilo/modules/caddy');
    await net.celilo('module import /celilo/modules/authentik');

    progress('configuring modules', 'modules configured');
    await net.celilo(
      `module secret set namecheap ddns_passwords '{"iamtheinternet.org":"test123"}'`,
    );
    await net.celilo(`module config set greenwave router_ip ${greenwaveRouterIp()}`);
    await net.celilo('module secret set greenwave router_username admin');
    await net.celilo('module secret set greenwave router_password admin');
    await net.celilo('module config set caddy hostname www');
    await net.celilo(
      `module config set caddy hostnames '["www.iamtheinternet.org","auth.iamtheinternet.org"]'`,
    );
    await net.celilo('module config set caddy acme_ca https://acme-v02.api.letsencrypt.org/dir');
    await net.celilo('module config set caddy acme_email admin@iamtheinternet.org');
    await net.celilo('module secret set authentik admin_password TestAdmin123!');
    await net.celilo('module config set authentik hostname authentik');
    await net.celilo('module config set authentik admin_email admin@iamtheinternet.org');
    await net.celilo('module config set authentik domain iamtheinternet.org');
    progress.done('network ready, modules imported and configured');
  }, 120_000);

  // Stage 1: Deploy infrastructure modules
  test('deploy infrastructure (namecheap, greenwave, iptables)', async () => {
    try {
      requireStage('network');

      progress('deploying namecheap', 'namecheap deployed');
      await net.celilo('module deploy namecheap');

      progress('deploying greenwave', 'greenwave deployed');
      await net.celilo('module deploy greenwave');

      // Verify iptables rules on fw-main (deployed by deployFirewall in
      // the network-startup stage).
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

      progress('deploying caddy', 'caddy deployed');
      await net.celilo('module deploy caddy', 180_000);

      // Verify DNS resolves
      progress('verifying DNS resolution', 'DNS resolves');
      await net.waitFor(
        async () => {
          const ip = await net.dig('www.iamtheinternet.org');
          return ip.length > 0;
        },
        30_000,
        'DNS resolution for www.iamtheinternet.org',
      );

      // Verify ACME certificate
      progress('verifying ACME certificate', 'ACME certificate issued');
      await net.waitFor(
        async () => {
          const result = await net.exec('caddy', 'find /var/lib/caddy -name "*.crt" 2>/dev/null');
          return result.stdout.trim().length > 0;
        },
        60_000,
        'ACME certificate issuance',
      );

      // Verify HTTPS from the internet (retry — caddy may need a moment after cert issuance)
      progress('verifying HTTPS from internet', 'HTTPS verified from internet');
      await net.waitFor(
        async () => {
          const result = await net.exec(
            'fw-ext',
            'curl -sf --max-time 5 --cacert /usr/local/share/ca-certificates/pebble-acme-root.crt https://www.iamtheinternet.org 2>&1',
          );
          return result.stdout.includes('Caddy reverse proxy is running');
        },
        30_000,
        'HTTPS response from www.iamtheinternet.org',
      );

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

      progress('deploying authentik', 'authentik deployed');
      const authentikDeploy = await net.celilo('module deploy authentik', 300_000);

      // Verify Docker containers running
      progress('verifying containers', 'containers running');
      const dockerPs = await net.exec('authentik', 'docker ps --format "{{.Names}}" 2>/dev/null');
      expect(dockerPs.stdout).toContain('authentik-server');
      expect(dockerPs.stdout).toContain('authentik-postgresql');
      expect(dockerPs.stdout).toContain('authentik-redis');

      // Verify API responds
      progress('verifying API', 'API responding');
      const apiProbe = await net.exec(
        'authentik',
        'python3 -c "' +
          'import urllib.request; ' +
          "token = open('/opt/authentik/.env').read().split('AUTHENTIK_BOOTSTRAP_TOKEN=')[1].split('\\n')[0]; " +
          "req = urllib.request.Request('http://localhost:9000/api/v3/core/users/me/', headers={'Authorization': f'Bearer {token}'}); " +
          'print(urllib.request.urlopen(req).read().decode())' +
          '" 2>&1',
      );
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

    // Set target_ip for backup hook (dynamic key, not in manifest)
    const setIpScript = `
import Database from 'bun:sqlite';
const db = new Database('/var/lib/celilo/celilo.db');
db.prepare('INSERT OR REPLACE INTO module_configs (module_id, key, value, created_at, updated_at) VALUES (?, ?, ?, unixepoch(), unixepoch())').run('authentik', 'target_ip', '10.226.20.30');
console.log('OK');
`;
    await net.exec(
      'management',
      `echo '${Buffer.from(setIpScript).toString('base64')}' | base64 -d | bun run -`,
    );

    // Set up backup storage
    progress('setting up backup storage', 'backup storage ready');
    await net.celilo('storage add local --name TestBackups --path /tmp/celilo-test-backups');

    // Create test user
    progress('creating test user', 'test user created');
    await net.exec(
      'authentik',
      `echo ${b64(CREATE_USER_SCRIPT)} | base64 -d > /tmp/create-user.py`,
    );
    const createResult = await net.exec('authentik', 'python3 /tmp/create-user.py 2>&1');
    progress(`create user: ${createResult.stdout.trim()}`);
    expect(createResult.exitCode).toBe(0);
    expect(createResult.stdout).toMatch(/CREATED:\d+|EXISTS:\d+/);

    // Verify user exists
    await net.exec('authentik', `echo ${b64(CHECK_USER_SCRIPT)} | base64 -d > /tmp/check-user.py`);
    const checkBefore = await net.exec('authentik', 'python3 /tmp/check-user.py 2>&1');
    expect(checkBefore.stdout).toContain('FOUND:');

    // Create backup
    progress('creating backup', 'backup created');
    const backupCreate = await net.celilo('backup create --force', 120_000);
    expect(backupCreate.stdout).toContain('authentik backed up');

    // Get backup ID
    const backupList = await net.celilo('backup list');
    const authentikLine = backupList.stdout
      .split('\n')
      .find((line) => line.includes('authentik') && line.includes('✓'));
    const backupId = authentikLine?.trim().match(/[a-f0-9]{8}/)?.[0];
    expect(backupId).toBeDefined();
    progress(`backup ID: ${backupId}`);

    // Delete user
    progress('deleting test user', 'test user deleted');
    await net.exec(
      'authentik',
      `echo ${b64(DELETE_USER_SCRIPT)} | base64 -d > /tmp/delete-user.py`,
    );
    const deleteResult = await net.exec('authentik', 'python3 /tmp/delete-user.py 2>&1');
    expect(deleteResult.stdout).toMatch(/DELETED:\d+/);

    // Verify user gone
    const checkGone = await net.exec('authentik', 'python3 /tmp/check-user.py 2>&1');
    expect(checkGone.stdout).toContain('NOT_FOUND');

    // Restore
    progress(`restoring backup ${backupId}`);
    const restore = await net.celilo(`backup restore ${backupId} --yes`, 300_000);
    expect(restore.stdout).toContain('on_restore completed');

    // Wait for API after restore
    progress('waiting for API after restore', 'API healthy after restore');
    await net.waitFor(
      async () => {
        const r = await net.exec(
          'authentik',
          'curl -sf -o /dev/null -w "%{http_code}" http://localhost:9000/-/health/ready/ 2>/dev/null',
        );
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
