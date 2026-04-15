/**
 * E2E Test: Authentik Backup and Restore
 *
 * Deploys the full stack (namecheap → greenwave → iptables → caddy → authentik),
 * creates a test user, backs up, deletes the user, restores, and
 * verifies the user is back.
 */

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { AUTHENTIK_DEPLOYMENT } from '@celilo/e2e/fixtures';
import type { NetworkHandle } from '@celilo/e2e/types';

/** Base64-encode a string for safe shell transport */
function b64(content: string): string {
  return Buffer.from(content).toString('base64');
}

const CREATE_USER_SCRIPT = `
import urllib.request, json, sys

token = open('/opt/authentik/.env').read().split('AUTHENTIK_BOOTSTRAP_TOKEN=')[1].split('\\n')[0]
headers = {'Authorization': f'Bearer {token}', 'Content-Type': 'application/json'}

data = json.dumps({
    'username': 'delete_me',
    'name': 'Delete Me',
    'is_active': True,
    'email': 'delete_me@test.local'
}).encode()
req = urllib.request.Request('http://localhost:9000/api/v3/core/users/', data=data, method='POST', headers=headers)
try:
    resp = urllib.request.urlopen(req)
    user = json.loads(resp.read())
    print(f'CREATED:{user["pk"]}')
except urllib.error.HTTPError as e:
    body = e.read().decode()
    if 'already exists' in body or 'unique' in body.lower():
        req2 = urllib.request.Request('http://localhost:9000/api/v3/core/users/?username=delete_me', headers=headers)
        users = json.loads(urllib.request.urlopen(req2).read())
        if users['results']:
            print(f'EXISTS:{users["results"][0]["pk"]}')
        else:
            print(f'ERROR:{body}')
            sys.exit(1)
    else:
        print(f'ERROR:{body}')
        sys.exit(1)
`;

const DELETE_USER_SCRIPT = `
import urllib.request, json, sys

token = open('/opt/authentik/.env').read().split('AUTHENTIK_BOOTSTRAP_TOKEN=')[1].split('\\n')[0]
headers = {'Authorization': f'Bearer {token}', 'Content-Type': 'application/json'}

req = urllib.request.Request('http://localhost:9000/api/v3/core/users/?username=delete_me', headers=headers)
users = json.loads(urllib.request.urlopen(req).read())
if not users['results']:
    print('NOT_FOUND')
    sys.exit(0)

pk = users['results'][0]['pk']
req2 = urllib.request.Request(f'http://localhost:9000/api/v3/core/users/{pk}/', method='DELETE', headers=headers)
urllib.request.urlopen(req2)
print(f'DELETED:{pk}')
`;

const CHECK_USER_SCRIPT = `
import urllib.request, json

token = open('/opt/authentik/.env').read().split('AUTHENTIK_BOOTSTRAP_TOKEN=')[1].split('\\n')[0]
headers = {'Authorization': f'Bearer {token}'}

req = urllib.request.Request('http://localhost:9000/api/v3/core/users/?username=delete_me', headers=headers)
users = json.loads(urllib.request.urlopen(req).read())
if users['results']:
    print(f'FOUND:{users["results"][0]["pk"]}')
else:
    print('NOT_FOUND')
`;

/** Throw with deploy output on failure — unlike expect(), this propagates from beforeAll */
function assertDeploy(result: { exitCode: number; stdout: string; stderr: string }, label: string) {
  if (result.exitCode !== 0) {
    throw new Error(
      `${label} failed (exit ${result.exitCode}):\n${result.stdout.slice(-1000)}\n${result.stderr.slice(-500)}`,
    );
  }
}

describe('authentik backup and restore', () => {
  let net: NetworkHandle;
  let setupError: Error | null = null;

  beforeAll(async () => {
    try {
      const t0 = Date.now();
      const elapsed = () => `${((Date.now() - t0) / 1000).toFixed(0)}s`;

      net = await AUTHENTIK_DEPLOYMENT().start();

      console.log(`[${elapsed()}] Adding machines...`);
      await net.celilo('machine add 192.168.0.1 --ssh-user root --earmark greenwave');
      await net.celilo('machine add 192.168.0.254 --ssh-user root --earmark iptables');
      await net.celilo('machine add 10.0.10.10 --ssh-user root');
      await net.celilo('machine add 10.0.20.30 --ssh-user root');

      console.log(`[${elapsed()}] Importing modules...`);
      await net.celilo('module import /celilo/modules/namecheap');
      await net.celilo('module import /celilo/modules/greenwave');
      await net.celilo('module import /celilo/modules/iptables');
      await net.celilo('module import /celilo/modules/caddy');
      await net.celilo('module import /celilo/modules/authentik');

      console.log(`[${elapsed()}] Configuring modules...`);
      await net.celilo('module secret set namecheap ddns_password test123');
      await net.celilo('module config set namecheap primary_domain iamtheinternet.org');
      await net.celilo('module config set greenwave router_ip 192.168.0.1');
      await net.celilo('module secret set greenwave router_username admin');
      await net.celilo('module secret set greenwave router_password admin');
      await net.celilo('module config set iptables firewall_ip 192.168.0.254');
      await net.celilo('module config set iptables nat_ip 192.168.0.253');

      // Set zones as a proper JSON array via CLI
      await net.celilo('module config set iptables zones \'["dmz","app","secure"]\'');

      // Zone IPs are dynamic per_selection keys (not declared in manifest),
      // so we insert them directly into the DB
      const insertScript = `
import Database from 'bun:sqlite';
const db = new Database('/var/lib/celilo/celilo.db');
const stmt = db.prepare('INSERT OR REPLACE INTO module_configs (module_id, key, value, created_at, updated_at) VALUES (?, ?, ?, unixepoch(), unixepoch())');
stmt.run('iptables', 'zone_ip_dmz', '10.0.10.1');
stmt.run('iptables', 'zone_ip_app', '10.0.20.1');
stmt.run('iptables', 'zone_ip_secure', '10.0.30.1');
console.log('OK: zone IPs configured');
`;
      await net.exec(
        'management',
        `echo '${Buffer.from(insertScript).toString('base64')}' | base64 -d | bun run -`,
      );

      await net.celilo('module config set caddy hostname www');
      await net.celilo('module config set caddy primary_domain iamtheinternet.org');
      await net.celilo(
        'module config set caddy acme_ca https://acme-v02.api.letsencrypt.org/dir',
      );
      await net.celilo('module config set caddy acme_email admin@iamtheinternet.org');
      await net.celilo('module secret set authentik admin_password TestAdmin123!');
      await net.celilo('module config set authentik hostname authentik');
      await net.celilo('module config set authentik admin_email admin@iamtheinternet.org');

      // Deploy prerequisites only (not authentik — that goes in the test body)
      console.log(`[${elapsed()}] Deploying namecheap...`);
      assertDeploy(await net.celilo('module deploy namecheap --no-interactive'), 'namecheap');

      console.log(`[${elapsed()}] Deploying greenwave...`);
      assertDeploy(await net.celilo('module deploy greenwave --no-interactive'), 'greenwave');

      console.log(`[${elapsed()}] Deploying iptables...`);
      assertDeploy(await net.celilo('module deploy iptables --no-interactive'), 'iptables');

      console.log(`[${elapsed()}] Deploying caddy...`);
      assertDeploy(await net.celilo('module deploy caddy --no-interactive', 180_000), 'caddy');

      console.log(`[${elapsed()}] Prerequisites ready.`);
    } catch (err) {
      setupError = err instanceof Error ? err : new Error(String(err));
      console.error('SETUP FAILED:', setupError.message);
    }
  }, 300_000);

  afterAll(async () => {
    await net?.stop();
  });

  test('backs up authentik, deletes a user, restores, and user comes back', async () => {
    if (setupError) throw setupError;

    const t0 = Date.now();
    const elapsed = () => `${((Date.now() - t0) / 1000).toFixed(0)}s`;

    // Deploy authentik — Docker + images are pre-installed in the app-zone image.
    // The Ansible health check retries are limited; we do the real wait below.
    console.log(`[${elapsed()}] Deploying authentik...`);
    const authentikDeploy = await net.celilo(
      'module deploy authentik --no-interactive',
      300_000,
    );
    // The deploy may "fail" because the Ansible health check times out before
    // authentik finishes starting. That's OK — we wait for it ourselves below.
    console.log(`[${elapsed()}] Authentik deploy finished (exit=${authentikDeploy.exitCode})`);
    if (authentikDeploy.exitCode !== 0) {
      // Check if it was just the health check that failed (Docker containers running)
      const dockerPs = await net.exec('authentik', 'docker ps --format "{{.Names}}" 2>/dev/null');
      if (!dockerPs.stdout.includes('authentik-server')) {
        console.error('AUTHENTIK STDOUT:', authentikDeploy.stdout);
        console.error('AUTHENTIK STDERR:', authentikDeploy.stderr);
        const logs = await net.exec(
          'authentik',
          'docker logs authentik-server-1 2>&1 | tail -40 || echo "no logs"',
        );
        console.error('SERVER LOGS:', logs.stdout);
        throw new Error('Authentik deploy failed — containers not running');
      }
      console.log(`[${elapsed()}] Deploy exited non-zero but containers are running — waiting for health`);
    }

    // Ensure container_ip is set (the backup hook needs it to SSH into the machine).
    // container_ip is auto-derived during infrastructure selection and not a declared
    // manifest variable, so config set rejects it. Insert directly via bun.
    const setIpScript = `
import Database from 'bun:sqlite';
const db = new Database('/var/lib/celilo/celilo.db');
db.prepare('INSERT OR REPLACE INTO module_configs (module_id, key, value, created_at, updated_at) VALUES (?, ?, ?, unixepoch(), unixepoch())').run('authentik', 'container_ip', '10.0.20.30');
console.log('OK: container_ip set');
`;
    const setIp = await net.exec(
      'management',
      `echo '${Buffer.from(setIpScript).toString('base64')}' | base64 -d | bun run -`,
    );
    console.log(`[${elapsed()}] Set container_ip: ${setIp.stdout.trim()}`);

    // Set up backup storage
    console.log(`[${elapsed()}] Setting up backup storage...`);
    const storageAdd = await net.celilo(
      'storage add local --name TestBackups --path /tmp/celilo-test-backups',
    );
    if (storageAdd.exitCode !== 0) {
      console.error('STORAGE ADD STDOUT:', storageAdd.stdout);
      console.error('STORAGE ADD STDERR:', storageAdd.stderr);
    }
    expect(storageAdd.exitCode).toBe(0);

    // If deploy succeeded, the Ansible health check already confirmed the API is up.
    // If deploy failed but containers are running, wait for health ourselves.
    if (authentikDeploy.exitCode !== 0) {
      console.log(`[${elapsed()}] Waiting for Authentik API...`);
      await net.waitFor(
        async () => {
          const r = await net.exec(
            'authentik',
            'curl -sf -o /dev/null -w "%{http_code}" http://localhost:9000/-/health/ready/ 2>/dev/null',
          );
          return r.stdout.trim() === '204';
        },
        600_000,
        'Authentik API ready',
      );
    } else {
      console.log(`[${elapsed()}] Authentik API confirmed healthy by deploy`);
    }

    // Create test user
    console.log(`[${elapsed()}] Creating delete_me user...`);
    await net.exec('authentik', `echo ${b64(CREATE_USER_SCRIPT)} | base64 -d > /tmp/create-user.py`);
    const createResult = await net.exec('authentik', 'python3 /tmp/create-user.py 2>&1');
    console.log(`[${elapsed()}] Create: ${createResult.stdout.trim()}`);
    expect(createResult.exitCode).toBe(0);
    expect(createResult.stdout).toMatch(/CREATED:\d+|EXISTS:\d+/);

    // Verify user exists
    await net.exec('authentik', `echo ${b64(CHECK_USER_SCRIPT)} | base64 -d > /tmp/check-user.py`);
    const checkBefore = await net.exec('authentik', 'python3 /tmp/check-user.py 2>&1');
    console.log(`[${elapsed()}] Before backup: ${checkBefore.stdout.trim()}`);
    expect(checkBefore.stdout).toContain('FOUND:');

    // Create backup
    console.log(`[${elapsed()}] Creating backup...`);
    const backupCreate = await net.celilo('backup create --force', 120_000);
    console.log(`[${elapsed()}] Backup: exit=${backupCreate.exitCode}`);
    if (backupCreate.exitCode !== 0) {
      console.error('BACKUP STDOUT:', backupCreate.stdout);
      console.error('BACKUP STDERR:', backupCreate.stderr);
    }
    expect(backupCreate.exitCode).toBe(0);
    expect(backupCreate.stdout).toContain('authentik backed up');

    // Verify backup files on disk
    const backupFiles = await net.exec(
      'management',
      'find /tmp/celilo-test-backups -name "*.backup" -type f',
    );
    const authentikBackupFile = backupFiles.stdout
      .trim()
      .split('\n')
      .find((f) => f.includes('authentik'));
    expect(authentikBackupFile).toBeDefined();
    console.log(`[${elapsed()}] Backup file: ${authentikBackupFile}`);

    // Verify file is encrypted JSON
    const head = await net.exec('management', `head -c 20 "${authentikBackupFile}"`);
    expect(head.stdout).toContain('{');

    // Get backup ID
    const backupList = await net.celilo('backup list');
    const authentikLine = backupList.stdout
      .split('\n')
      .find((line) => line.includes('authentik') && line.includes('✓'));
    const backupId = authentikLine?.trim().match(/[a-f0-9]{8}/)?.[0];
    expect(backupId).toBeDefined();
    console.log(`[${elapsed()}] Backup ID: ${backupId}`);

    // Delete the test user
    console.log(`[${elapsed()}] Deleting user...`);
    await net.exec('authentik', `echo ${b64(DELETE_USER_SCRIPT)} | base64 -d > /tmp/delete-user.py`);
    const deleteResult = await net.exec('authentik', 'python3 /tmp/delete-user.py 2>&1');
    console.log(`[${elapsed()}] Delete: ${deleteResult.stdout.trim()}`);
    expect(deleteResult.stdout).toMatch(/DELETED:\d+/);

    // Verify user is gone
    const checkGone = await net.exec('authentik', 'python3 /tmp/check-user.py 2>&1');
    console.log(`[${elapsed()}] After delete: ${checkGone.stdout.trim()}`);
    expect(checkGone.stdout).toContain('NOT_FOUND');

    // Restore backup
    console.log(`[${elapsed()}] Restoring backup ${backupId}...`);
    const restore = await net.celilo(`backup restore ${backupId} --yes`, 300_000);
    console.log(`[${elapsed()}] Restore: exit=${restore.exitCode}`);
    if (restore.exitCode !== 0) {
      console.error('RESTORE STDOUT:', restore.stdout);
      console.error('RESTORE STDERR:', restore.stderr);
    }
    expect(restore.exitCode).toBe(0);
    expect(restore.stdout).toContain('on_restore completed');

    // Wait for API after restore — authentik re-runs Django migrations on startup
    console.log(`[${elapsed()}] Waiting for API after restore...`);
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
    console.log(`[${elapsed()}] After restore: ${checkBack.stdout.trim()}`);
    expect(checkBack.stdout).toContain('FOUND:');

    console.log(`[${elapsed()}] Test passed!`);
  }, 1_200_000);
});
