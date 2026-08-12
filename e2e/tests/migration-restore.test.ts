/**
 * E2E test: the celilo-mgr migration loop — backup → bootstrap → restore,
 * with the backup riding through S3 (MinIO) end-to-end.
 *
 * This is the BLOCKING gate for migration decision D4
 * (openspec/specs/management-server-backup/spec.md). It proves a freshly-installed celilo box can
 * adopt another box's entire management state — modules, config, and the fleet
 * SSH identity — by pulling the backup straight out of the S3 bucket, the same
 * way the real Pi cutover will. Design: apps/celilo/designs/P5_MIGRATION_E2E.md.
 *
 * Topology: 'default' (greenwave fw-isp + fw-main). TWO management-class boxes:
 *   - `management`   (10.226.1.100) — the SOURCE. Full `apt install
 *     celilo-bootstrap` → celilo-mgmt self-deploys, generates a fleet key,
 *     writes config. This is the box we back up.
 *   - `celilo-mgr-2` (10.226.1.101) — the fresh TARGET. Plain `apt install
 *     celilo` (no bootstrap → empty celilo), then `storage add s3` →
 *     `backup pull` → `restore --from`. This is the box we migrate ONTO.
 *
 * The S3 path is faithful: celilo's real s3.ts provider PUSHES from the source
 * (`module backup --storage`) and PULLS to the target (`backup pull`), against
 * the MinIO sim on internet-external — reached over the box's internet egress,
 * exactly like real s3.amazonaws.com. No /etc/hosts, no LAN shortcut.
 *
 * Budget: source bootstrap (the long pole) runs CONCURRENTLY with the target's
 * apt-install-celilo so the whole loop fits the 5-minute per-test cap.
 */

import { afterAll, describe, expect, test } from 'bun:test';
import { network, progress } from '@celilo/e2e';
import type { NetworkHandle } from '@celilo/e2e/types';

const REPO_ROOT = `${import.meta.dir}/../..`;
const CELILO_MGMT_MODULE_DIR = `${REPO_ROOT}/modules/celilo-mgmt`;

// MinIO sim — the S3 backup target. Bucket + well-known root creds are
// pre-created by the sim's startup script (config/routing/minio-startup.sh).
const S3_ENDPOINT = 'http://minio.lab';
const S3_BUCKET = 'celilo-backups';
const S3_ACCESS_KEY = 'minioadmin';
const S3_SECRET_KEY = 'minioadmin';

/** base64 a file body so it survives dockerExec's host-shell wrapping
 * (newlines + quotes would otherwise be mangled). */
function b64(body: string): string {
  return Buffer.from(body).toString('base64');
}

/** Extract the ssh-ed25519 public key token from `system config get` output,
 * tolerant of surrounding ANSI / formatting. */
function sshKey(output: string): string | null {
  const m = output.match(/ssh-ed25519 [A-Za-z0-9+/=]+/);
  return m ? m[0] : null;
}

/**
 * Seed the e2e sim plumbing a box needs before `apt install celilo*`:
 *   - the celilo user's bunfig → @celilo/* resolves from the npm-sim
 *   - /etc/celilo/env → the celilo wrapper sees the e2e registry
 * (Identical to the bootstrap-apt test's plumbing; both boxes need it.)
 */
async function seedSimPlumbing(net: NetworkHandle, box: string): Promise<void> {
  const bunfig = b64('[install.scopes]\n"@celilo" = "http://npm-registry.lab"\n');
  await net.exec(
    box,
    `mkdir -p /var/celilo && echo ${bunfig} | base64 -d > /var/celilo/.bunfig.toml`,
  );
  const celiloEnv = b64('CELILO_REGISTRY_URL=http://e2e-registry.lab\n');
  await net.exec(box, `mkdir -p /etc/celilo && echo ${celiloEnv} | base64 -d > /etc/celilo/env`);
}

/** Poll a real HTTPS GET to mise.jdx.dev until the box's egress + Pebble CA are
 * ready, or apt's mise-repo fetch races the CA and fails on TLS. */
async function waitInternetReady(net: NetworkHandle, box: string): Promise<void> {
  for (let i = 0; i < 40; i++) {
    const probe = await net.exec(
      box,
      'curl -fsSL --max-time 3 https://mise.jdx.dev/gpg-key.pub -o /dev/null 2>&1',
    );
    if (probe.exitCode === 0) return;
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(
    `[${box}] timed out (40s) waiting for https://mise.jdx.dev — Pebble CA / egress down`,
  );
}

/** Add the apt sources both boxes need: the celilo-bootstrap repo (sim,
 * unsigned → [trusted=yes]) and the real mise repo. */
async function addAptSources(net: NetworkHandle, box: string): Promise<void> {
  const arch = (await net.exec(box, 'dpkg --print-architecture')).stdout.trim();
  const res = await net.exec(
    box,
    `apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq gnupg ca-certificates >/dev/null && echo "deb [trusted=yes] http://apt.celilo.lab/ stable main" > /etc/apt/sources.list.d/celilo.list && install -dm755 /etc/apt/keyrings && curl -fsSL https://mise.jdx.dev/gpg-key.pub | gpg --dearmor -o /etc/apt/keyrings/mise.gpg && echo "deb [signed-by=/etc/apt/keyrings/mise.gpg arch=${arch}] https://mise.jdx.dev/deb stable main" > /etc/apt/sources.list.d/mise.list && apt-get update -qq`,
    90_000,
  );
  if (res.exitCode !== 0) {
    throw new Error(
      `[${box}] adding apt sources failed (${res.exitCode}):\n${res.stdout}\n${res.stderr}`,
    );
  }
}

describe('celilo-mgr migration: backup → bootstrap → restore via S3', () => {
  let net: NetworkHandle;

  afterAll(async () => {
    await net?.stop();
  });

  test('a fresh box adopts the source box state by pulling its backup from S3', async () => {
    // --- Stage 1: bring up SOURCE + fresh TARGET ---
    progress('bringing up source + fresh target', 'boxes ready');
    net = await network()
      .topology('default')
      .managementVariant('vanilla')
      .secondaryManagementVariant('vanilla')
      .start();

    // celilo-mgmt must be in the registry for the bootstrap postinst's import.
    progress('publishing celilo-mgmt to the e2e registry', 'module published');
    await net.publishModule(CELILO_MGMT_MODULE_DIR);

    // --- Stage 2: bootstrap SOURCE and prep TARGET concurrently (budget) ---
    progress('bootstrapping source + installing celilo on target (concurrent)', 'both installed');

    const bootstrapSource = async (): Promise<void> => {
      await seedSimPlumbing(net, 'management');
      await waitInternetReady(net, 'management');
      await addAptSources(net, 'management');
      const install = await net.exec(
        'management',
        'DEBIAN_FRONTEND=noninteractive apt-get install -y celilo-bootstrap 2>&1',
        270_000,
      );
      if (install.exitCode !== 0) {
        throw new Error(
          `[management] apt install celilo-bootstrap exited ${install.exitCode}\n${install.stdout.slice(-3000)}`,
        );
      }
      // The bootstrap deploy is deferred out of the postinst; its completion
      // signal is celilo-mgmt's on_install writing network.internal (never
      // seeded by the harness). Poll for it.
      for (let i = 0; i < 70; i++) {
        const cfg = await net.exec(
          'management',
          'celilo system config get network.internal.subnet 2>&1',
        );
        if (cfg.stdout.includes('10.226.1.0/24')) return;
        await new Promise((r) => setTimeout(r, 3000));
      }
      const log = await net.exec(
        'management',
        'tail -40 /var/log/celilo-bootstrap-deploy.log 2>&1',
      );
      throw new Error(`[management] deferred deploy did not complete in 210s.\n${log.stdout}`);
    };

    const prepTarget = async (): Promise<void> => {
      await seedSimPlumbing(net, 'celilo-mgr-2');
      await waitInternetReady(net, 'celilo-mgr-2');
      await addAptSources(net, 'celilo-mgr-2');
      // Plain celilo (NOT celilo-bootstrap): the deb creates the celilo user,
      // installs @celilo/cli, inits an EMPTY DB — no celilo-mgmt, no deploy.
      // restore brings the state. This is also what fits the 5-min budget.
      const install = await net.exec(
        'celilo-mgr-2',
        'DEBIAN_FRONTEND=noninteractive apt-get install -y celilo 2>&1',
        180_000,
      );
      if (install.exitCode !== 0) {
        throw new Error(
          `[celilo-mgr-2] apt install celilo exited ${install.exitCode}\n${install.stdout.slice(-3000)}`,
        );
      }
    };

    await Promise.all([bootstrapSource(), prepTarget()]);

    // Capture the SOURCE's fleet identity — the thing the migration must carry.
    const srcKeyOut = await net.exec('management', 'celilo system config get ssh.public_key 2>&1');
    const sourceKey = sshKey(srcKeyOut.stdout);
    if (!sourceKey) throw new Error(`source has no ssh.public_key:\n${srcKeyOut.stdout}`);

    // The fresh target must NOT already have the source's identity (proves the
    // restore is what brings it, not a shared-volume artifact).
    const targetKeyBefore = sshKey(
      (await net.exec('celilo-mgr-2', 'celilo system config get ssh.public_key 2>&1')).stdout,
    );
    expect(targetKeyBefore).not.toBe(sourceKey);
    expect((await net.exec('celilo-mgr-2', 'celilo module list 2>&1')).stdout).not.toContain(
      'celilo-mgmt',
    );

    // celilo#120 setup (restore must repopulate module source, not absolute paths): drop a sentinel into the SOURCE's celilo-mgmt SOURCE tree.
    // The backup must capture module source (on_backup) and the restore must lay
    // it down on the target (restore-from-file). The target imports celilo-mgmt
    // from the registry (no sentinel) before restore, so if the sentinel appears
    // on the target afterwards it could ONLY have come from the backup's
    // module_src/ — proving module CODE travels end-to-end, not just DB state.
    // The sentinel value keeps the retired id: it is an opaque marker, not a reference.
    const SENTINEL = 'ISS-0051-SOURCE-SENTINEL';
    await net.exec('management', `touch /var/celilo/modules/celilo-mgmt/${SENTINEL}`);

    // --- Stage 3: back the SOURCE up to S3 (MinIO) via celilo's S3 provider ---
    progress('adding S3 storage + backing up celilo-mgmt to MinIO', 'backup in S3');
    const addStorageSrc = await net.exec(
      'management',
      `celilo storage add s3 --name aws-backups --bucket ${S3_BUCKET} --region us-east-1 ` +
        `--endpoint ${S3_ENDPOINT} --access-key-id ${S3_ACCESS_KEY} --secret-access-key ${S3_SECRET_KEY} 2>&1`,
      60_000,
    );
    // verify's write-test is the live proof the box reaches MinIO over egress.
    if (!/verified|write test passed/i.test(addStorageSrc.stdout)) {
      throw new Error(`[management] storage add s3 did not verify:\n${addStorageSrc.stdout}`);
    }

    const backup = await net.exec(
      'management',
      'celilo module backup celilo-mgmt --storage aws-backups --force 2>&1',
      120_000,
    );
    if (backup.exitCode !== 0) {
      throw new Error(
        `[management] module backup celilo-mgmt failed (${backup.exitCode}):\n${backup.stdout}`,
      );
    }

    // --- Stage 4: pull the backup down to the TARGET from S3 and restore ---
    progress('pulling backup from S3 onto the fresh box + restoring', 'restored');
    const addStorageDst = await net.exec(
      'celilo-mgr-2',
      `celilo storage add s3 --name aws-backups --bucket ${S3_BUCKET} --region us-east-1 ` +
        `--endpoint ${S3_ENDPOINT} --access-key-id ${S3_ACCESS_KEY} --secret-access-key ${S3_SECRET_KEY} 2>&1`,
      60_000,
    );
    if (!/verified|write test passed/i.test(addStorageDst.stdout)) {
      throw new Error(`[celilo-mgr-2] storage add s3 did not verify:\n${addStorageDst.stdout}`);
    }

    // The new command under test: list the bucket, pull the newest celilo-mgmt
    // artifact (celilo's real S3 download path), land it locally.
    const pull = await net.exec(
      'celilo-mgr-2',
      'celilo backup pull --storage aws-backups --module celilo-mgmt --output /var/celilo/pulled.backup 2>&1',
      120_000,
    );
    if (pull.exitCode !== 0) {
      throw new Error(`[celilo-mgr-2] backup pull failed (${pull.exitCode}):\n${pull.stdout}`);
    }

    // restore-from-file requires the artifact's module (celilo-mgmt) to already
    // exist in the target DB — on a real fresh box bootstrap.sh / celilo-bootstrap
    // imports it first. We used plain `apt install celilo` (no bootstrap) to save
    // the throwaway deploy, so import celilo-mgmt from the registry here. This
    // makes the target non-empty → restore then needs --force, which IS the
    // documented migration path (MIGRATION.md Phase D.3: bootstrap-then-restore
    // --force over the box's throwaway fresh state).
    const importMgmt = await net.exec(
      'celilo-mgr-2',
      'celilo module import celilo-mgmt 2>&1',
      120_000,
    );
    if (importMgmt.exitCode !== 0) {
      throw new Error(
        `[celilo-mgr-2] module import celilo-mgmt failed (${importMgmt.exitCode}):\n${importMgmt.stdout}`,
      );
    }

    // celilo#121 regression gate (restore must not trust the current DB's source_path): simulate recovery onto a POLLUTED box. Set the
    // target's celilo-mgmt source_path to a FOREIGN (macOS) path — exactly what a
    // box left over from a prior cross-OS restore carries. The code still lives at
    // ${getModuleStoragePath()}/celilo-mgmt (the import put it there); restore must
    // load on_restore from THERE, not the stale path (else: EACCES mkdir
    // /Users/...screenshots). A fresh-box-only test hid this. All complexity is
    // base64'd so it survives dockerExec's host-shell wrapping.
    const polluteSh = b64(
      [
        'set -e',
        "cat > /tmp/pollute.ts <<'TSEOF'",
        "import { Database } from 'bun:sqlite';",
        "const db = new Database('/var/celilo/celilo.db');",
        'db.run("UPDATE modules SET source_path = ? WHERE id = ?", "/Users/nobody/Library/Application Support/celilo/modules/celilo-mgmt", "celilo-mgmt");',
        'db.close();',
        'TSEOF',
        'chmod 644 /tmp/pollute.ts',
        "sudo -u celilo bash -c 'cd /var/celilo && mise exec -- bun run /tmp/pollute.ts'",
        'echo POLLUTED',
      ].join('\n'),
    );
    const pollute = await net.exec(
      'celilo-mgr-2',
      `echo ${polluteSh} | base64 -d > /tmp/pollute.sh && bash /tmp/pollute.sh`,
      60_000,
    );
    if (!pollute.stdout.includes('POLLUTED')) {
      throw new Error(
        `[celilo-mgr-2] could not inject foreign source_path:\n${pollute.stdout}\n${pollute.stderr}`,
      );
    }

    // --- Transfer the source master key out-of-band (the one root secret) ---
    // The pulled backup is encrypted with the SOURCE's master key, and the
    // master.key itself lives INSIDE that encrypted tar — so it cannot decrypt
    // itself. The master key is the migration's single out-of-band secret: the
    // operator carries /var/celilo/master.key to the new box separately (like an
    // SSH key), exactly as restore-from-file requires ("the current master key
    // must match the one the artifact was encrypted with"). NOT a cheat — this
    // IS the migration mechanism; the only thing a backup can't carry is the key
    // that encrypts it. We do it AFTER backup pull (which still needed the
    // target's own key to read the storage creds) and BEFORE restore. Encode
    // inside the source container so the captured base64 is whitespace-tolerant.
    progress('transferring the source master key out-of-band', 'master key staged');
    const srcMasterKeyB64 = (
      await net.exec('management', 'base64 -w0 /var/celilo/master.key')
    ).stdout.trim();
    if (!srcMasterKeyB64) {
      throw new Error('[management] could not read /var/celilo/master.key');
    }
    const stageKey = await net.exec(
      'celilo-mgr-2',
      `echo ${srcMasterKeyB64} | base64 -d > /var/celilo/master.key && chown celilo:celilo /var/celilo/master.key && chmod 0600 /var/celilo/master.key && echo STAGED`,
    );
    if (!stageKey.stdout.includes('STAGED')) {
      throw new Error(
        `[celilo-mgr-2] staging master key failed:\n${stageKey.stdout}\n${stageKey.stderr}`,
      );
    }

    // Restore with --force over the imported (non-empty) target — the documented
    // bootstrap-then-restore migration path.
    const restore = await net.exec(
      'celilo-mgr-2',
      'celilo restore --from /var/celilo/pulled.backup --force 2>&1',
      120_000,
    );
    if (restore.exitCode !== 0) {
      throw new Error(`[celilo-mgr-2] restore failed (${restore.exitCode}):\n${restore.stdout}`);
    }

    // --- Stage 5: assert the target now equals the source ---
    progress('verifying the migrated box matches the source', 'equivalence verified');

    // 5a. The fleet SSH identity transferred — THE migration-critical fact.
    const targetKeyAfter = sshKey(
      (await net.exec('celilo-mgr-2', 'celilo system config get ssh.public_key 2>&1')).stdout,
    );
    expect(targetKeyAfter).toBe(sourceKey);

    // 5b. celilo-mgmt is now present on the migrated box.
    expect((await net.exec('celilo-mgr-2', 'celilo module list 2>&1')).stdout).toContain(
      'celilo-mgmt',
    );

    // 5c. System config matches the source (network.internal.subnet was set by
    // the source's deploy; the fresh box never had it until restore).
    const targetSubnet = await net.exec(
      'celilo-mgr-2',
      'celilo system config get network.internal.subnet 2>&1',
    );
    expect(targetSubnet.stdout).toContain('10.226.1.0/24');

    // 5d. The source's registered machine (127.0.0.1 from the bootstrap) is on
    // the migrated box too.
    const srcMachines = await net.exec('management', 'celilo machine list 2>&1');
    const dstMachines = await net.exec('celilo-mgr-2', 'celilo machine list 2>&1');
    if (srcMachines.stdout.includes('127.0.0.1')) {
      expect(dstMachines.stdout).toContain('127.0.0.1');
    }

    // 5e. celilo#120 (restore must repopulate module source, not absolute paths): module SOURCE travelled in the backup and landed on the
    // target, with source_path reconciled to THIS box. (a) the sentinel — only
    // reachable via the backup's module_src/ — is present; (b) source_path was
    // rewritten to the target's modules dir, not the source box's path; (c) the
    // operation that broke pre-fix (template generation dereferencing
    // module.sourcePath) no longer fails with "Module path does not exist".
    const sentinel = await net.exec(
      'celilo-mgr-2',
      `test -f /var/celilo/modules/celilo-mgmt/${SENTINEL} && echo PRESENT || echo MISSING`,
    );
    expect(sentinel.stdout).toContain('PRESENT');

    const status = await net.exec('celilo-mgr-2', 'celilo module status celilo-mgmt 2>&1');
    expect(status.stdout).toContain('Source: /var/celilo/modules/celilo-mgmt');

    const gen = await net.exec('celilo-mgr-2', 'celilo module generate celilo-mgmt 2>&1', 120_000);
    expect(gen.stdout).not.toContain('Module path does not exist');

    progress.done(
      'fresh box migrated from S3: fleet key + celilo-mgmt + config + module SOURCE all match the source',
    );
  }, 300_000);
});
