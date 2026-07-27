/**
 * celilo-mgmt — on_backup hook (Phase 3 of openspec/specs/management-server-backup/spec.md).
 *
 * celilo-mgmt's backup IS the system backup: this hook gathers everything
 * required to reconstitute a working management server on a fresh box.
 *
 *   <backup_dir>/celilo.db                        SQLite .backup snapshot
 *   <backup_dir>/master.key                       encryption key (file copy)
 *   <backup_dir>/ssh/                             fleet SSH keypair (if deployed)
 *   <backup_dir>/machine-pool.json                snapshot of `celilo machine list`
 *   <backup_dir>/module_src/<id>/...              each module's SOURCE (no generated/)
 *   <backup_dir>/cross_module_state/index.json    framework-supplied module index
 *   <backup_dir>/cross_module_state/modules/<id>/terraform/...   per-module TF state
 *
 * The cross-module subtree is materialized by the framework into
 * <cross_module_root> via the cross_module_read privilege (Phase 2).
 * The hook copies that mirror into backup_dir so it travels inside the
 * encrypted envelope alongside the system files.
 *
 * The on_restore hook (sibling file) reverses every step.
 */

import { execSync } from 'node:child_process';
import {
  copyFileSync,
  cpSync,
  existsSync,
  readdirSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { Database } from 'bun:sqlite';
import { defineHook } from '@celilo/capabilities';
import type { CeliloMgmtConfig } from '../celilo/types';

/**
 * Data-schema version baked into the backup envelope manifest. Bump the
 * major when on_restore would need migration logic to load older
 * snapshots. Today on_restore just lays down the same file layout, so
 * v1.0 covers everything Phase 3 produces.
 */
const SCHEMA_VERSION = '1.1';

/**
 * celilo's state — DB, master.key, and the fleet SSH keypair — all live
 * under celilo's data dir, which is `dirname(db_path)`. celilo resolves
 * the data dir via CELILO_DATA_DIR / XDG (apps/celilo/src/config/paths.ts:
 * getDataDir → getMasterKeyPath = getDataDir()/master.key). On a management
 * box the celilo deb wrapper exports CELILO_DATA_DIR=/var/celilo, so
 * db_path = /var/celilo/celilo.db and the data dir is /var/celilo. A module
 * script can't import the backend's paths module, so we derive the data dir
 * from the DB path the same way on_install does (stateDir = dirname(db_path)).
 *
 * (The previous `$HOME/.celilo/master.key` guess was wrong for the deb
 * install — it would silently omit the master key, making every secret in
 * the snapshot unreadable on restore.)
 */
function getMasterKeyPath(stateDir: string): string {
  return process.env.CELILO_MASTER_KEY_PATH || join(stateDir, 'master.key');
}

/**
 * Consistent SQLite snapshot via bun:sqlite's serialize().
 *
 * celilo runs the DB in WAL mode (apps/celilo/src/db/client.ts), so committed
 * rows live in `celilo.db-wal` until a checkpoint folds them into the main
 * file. The main file is routinely a single near-empty page while ALL the
 * real data (20+ tables, modules, config, secrets) sits in the WAL. A readonly
 * connection reads THROUGH the WAL, so serialize() captures the full committed
 * state into one standalone file — exactly what restore needs.
 *
 * The previous implementation shelled out to `sqlite3 ".backup"` and fell back
 * to a plain copyFileSync when the CLI was absent. On a deb-installed box
 * there IS no sqlite3 CLI, so the fallback ran — and a plain copy of the main
 * file alone DROPS the WAL, producing a silently EMPTY backup (restore then
 * installs an empty DB). bun:sqlite is a Bun built-in, always available to the
 * hook, and reads the WAL correctly — no CLI dependency, no data loss.
 */
function snapshotDatabase(srcPath: string, destPath: string): void {
  const db = new Database(srcPath, { readonly: true });
  try {
    writeFileSync(destPath, db.serialize());
  } finally {
    db.close();
  }
}

/**
 * Snapshot of `celilo machine list` — the management-host inventory.
 * Persisted as JSON so a restore can validate / diff it even outside
 * the celilo process.
 */
function snapshotMachinePool(): unknown[] {
  try {
    const stdout = execSync('celilo machine list --json', { encoding: 'utf-8' });
    const parsed: unknown = JSON.parse(stdout);
    if (Array.isArray(parsed)) return parsed;
    return [];
  } catch {
    // No --json flag available (older celilo) or no machines registered
    // yet. Either case: write an empty array so on_restore has a stable
    // schema to read.
    return [];
  }
}

interface BackupContext {
  /** Provided by the framework when cross_module_read is granted. */
  cross_module_root?: string;
}

export default defineHook<CeliloMgmtConfig, [], [], 'on_backup'>({
  hook: 'on_backup',
  requires: [],
  optional: [],
  handler: async (ctx) => {
    const { config, logger } = ctx;
    // Inputs spread into the context root by the executor — cast to
    // pick up the contract's spec'd fields.
    const c = ctx as unknown as BackupContext & { backup_dir: string; db_path?: string };
    const backupDir = c.backup_dir;
    const crossModuleRoot = c.cross_module_root;

    // 1. SQLite snapshot of the celilo DB. Prefer the framework-injected
    //    db_path (getDbPath() — celilo's single source of truth, ISS-0014);
    //    fall back to the env var / config only for older executors.
    const dbPath = c.db_path || process.env.CELILO_DB_PATH || config.db_path;
    if (!dbPath) {
      throw new Error(
        'on_backup: no db_path available (framework did not inject db_path, and neither CELILO_DB_PATH nor config.db_path is set).',
      );
    }
    // celilo's data dir — master.key + the fleet keypair live here too.
    const stateDir = dirname(dbPath);
    const dbSnapshotPath = join(backupDir, 'celilo.db');
    logger.info(`Snapshotting celilo DB ${dbPath} → ${dbSnapshotPath}`);
    snapshotDatabase(dbPath, dbSnapshotPath);

    // 2. Master encryption key. The most critical file: without it the
    //    DB-stored secrets are unreadable. Copy by value, not by ref —
    //    the backup envelope is itself encrypted by the framework, so
    //    the key bytes are safe inside.
    const masterKeyPath = getMasterKeyPath(stateDir);
    if (existsSync(masterKeyPath)) {
      logger.info(`Copying master key ${masterKeyPath}`);
      copyFileSync(masterKeyPath, join(backupDir, 'master.key'));
    } else {
      logger.warn(
        `Master key not found at ${masterKeyPath} — secrets in the DB snapshot will be unreadable on restore.`,
      );
    }

    // 2b. Fleet SSH keypair. celilo authenticates to managed machines
    //     with this key (generated by on_install at <stateDir>/.ssh/).
    //     The DB carries only the PUBLIC half (ssh.public_key); without
    //     the PRIVATE half on disk a restored box can't reach the fleet,
    //     and re-keying means re-authorizing every managed machine. So it
    //     must travel inside the (encrypted) envelope.
    const sshDir = join(stateDir, '.ssh');
    if (existsSync(join(sshDir, 'id_ed25519'))) {
      logger.info(`Copying fleet SSH keypair from ${sshDir}`);
      cpSync(sshDir, join(backupDir, 'ssh'), { recursive: true });
    } else {
      logger.info(
        `No fleet SSH keypair at ${sshDir} — none captured (celilo-mgmt may not have been deployed yet).`,
      );
    }

    // 2c. Module SOURCE code (LEAN). The DB references every module by
    //     source_path, but the rest of this envelope carries only DB + state —
    //     not the module CODE (manifest, scripts, ansible, .tpl templates).
    //     Restoring onto a fresh box — especially a different OS, where the
    //     source box's absolute source_path doesn't exist — leaves the box
    //     unable to deploy ANY module. Capture each module's SOURCE so the
    //     envelope is self-contained, including non-registry modules (e.g.
    //     lunacycle) that a re-import-from-registry can't recover.
    //
    //     CRITICAL: celilo module dirs bundle large BUILD artifacts (dist/,
    //     coverage/, vendored node_modules, compiled binaries, *.netapp) —
    //     turnip's were ~1.6 GB, which made the in-memory tar+encrypt segfault.
    //     So we capture SOURCE only: exclude the build/vendored dirs by name
    //     AND any file > MAX_SRC_FILE_BYTES (catches compiled binaries / built
    //     assets generically, wherever they sit). Excluded content is rebuilt
    //     on deploy (`module build`/`generate`) or re-vendored on restore
    //     (installScriptDependencies). The restore wrapper lays these down at
    //     the target's modules dir and rewrites each source_path to the target
    //     (apps/celilo/src/services/restore-from-file.ts).
    const EXCLUDE_DIRS = new Set([
      'node_modules',
      'generated',
      'dist',
      'coverage',
      'coverage-raw',
      '.git',
      'screenshots',
      'e2e',
    ]);
    const MAX_SRC_FILE_BYTES = 2 * 1024 * 1024;
    const modulesSrcDir = join(stateDir, 'modules');
    let moduleSrcCount = 0;
    const skippedLarge: string[] = [];
    if (existsSync(modulesSrcDir)) {
      const dest = join(backupDir, 'module_src');
      for (const entry of readdirSync(modulesSrcDir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const srcModuleDir = join(modulesSrcDir, entry.name);
        cpSync(srcModuleDir, join(dest, entry.name), {
          recursive: true,
          filter: (src: string) => {
            const rel = src.slice(srcModuleDir.length).replace(/^\//, '');
            if (rel === '') return true; // module root
            if (rel.split('/').some((seg) => EXCLUDE_DIRS.has(seg))) return false;
            const st = statSync(src);
            if (st.isDirectory()) return true;
            if (src.endsWith('.netapp')) return false;
            if (st.size > MAX_SRC_FILE_BYTES) {
              skippedLarge.push(`${entry.name}/${rel} (${(st.size / 1048576).toFixed(1)}MB)`);
              return false;
            }
            return true;
          },
        });
        moduleSrcCount += 1;
      }
      logger.info(`Captured lean source for ${moduleSrcCount} module(s)`);
      if (skippedLarge.length > 0) {
        // No silent caps: name what was dropped. These are build artifacts the
        // target rebuilds on deploy; if one turns out to be needed source, the
        // module needs a build step on deploy (or a higher cap here).
        logger.info(
          `Skipped ${skippedLarge.length} large/non-source file(s) (rebuilt on deploy): ${skippedLarge.join(', ')}`,
        );
      }
    }

    // 3. Machine-pool snapshot. Mostly redundant with the DB (the
    //    machine table travels with celilo.db) but a JSON sibling is
    //    convenient for operator inspection of the artifact.
    const machinePool = snapshotMachinePool();
    writeFileSync(join(backupDir, 'machine-pool.json'), JSON.stringify(machinePool, null, 2));

    // 4. Cross-module terraform state. The framework already
    //    materialized a read-only mirror at cross_module_root when the
    //    cross_module_read privilege was granted; copy that subtree
    //    into backup_dir/cross_module_state/ so it travels in the
    //    encrypted envelope.
    let crossModuleCount = 0;
    if (crossModuleRoot && existsSync(crossModuleRoot)) {
      const dest = join(backupDir, 'cross_module_state');
      cpSync(crossModuleRoot, dest, { recursive: true });
      // Count modules captured (presence of <id>/terraform/ subdir).
      const modulesDir = join(dest, 'modules');
      if (existsSync(modulesDir)) {
        crossModuleCount = readdirSync(modulesDir, { withFileTypes: true }).filter((e) =>
          e.isDirectory(),
        ).length;
      }
      logger.info(`Captured terraform state for ${crossModuleCount} other module(s)`);
    } else {
      logger.warn(
        'cross_module_root was not provided — terraform state for OTHER modules is not in this artifact. Verify the celilo-mgmt manifest declares cross_module_read in requires.capabilities.',
      );
    }

    // Compute reportable totals. artifact_count = top-level files +
    // (per cross-module subtree). size_bytes = sum of regular files in
    // backup_dir.
    const { artifactCount, sizeBytes } = walkSummary(backupDir);

    return {
      artifact_count: artifactCount,
      size_bytes: sizeBytes,
      schema_version: SCHEMA_VERSION,
    };
  },
});

/**
 * Walk a directory tree counting files and summing sizes. Used for the
 * contract-required outputs of on_backup. Skips symlinks (TF state
 * shouldn't contain any).
 */
function walkSummary(dir: string): { artifactCount: number; sizeBytes: number } {
  let count = 0;
  let bytes = 0;
  const stack: string[] = [dir];
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) break;
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const p = join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(p);
      } else if (entry.isFile()) {
        count += 1;
        try {
          bytes += statSync(p).size;
        } catch {
          /* file vanished mid-walk; ignore */
        }
      }
    }
  }
  return { artifactCount: count, sizeBytes: bytes };
}
