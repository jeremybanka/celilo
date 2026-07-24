/**
 * celilo-mgmt — on_restore hook (Phase 3 of openspec/specs/management-server-backup/spec.md).
 *
 * Reverses on_backup. Takes the laid-down contents of restore_dir and
 * routes each piece to where it has to land:
 *
 *   restore_dir/cross_module_state/modules/<id>/terraform/...
 *     → <cross_module_write_root>/modules/<id>/terraform/...
 *       (framework atomically rotates these into live storage post-hook
 *        via applyCrossModuleWriteRoot)
 *
 *   restore_dir/celilo.db          → restore_dir/system/celilo.db  (staged)
 *   restore_dir/master.key         → restore_dir/system/master.key (staged)
 *   restore_dir/machine-pool.json  → no-op (already in celilo.db)
 *
 * The system-level files (DB, master key) are STAGED rather than copied
 * to their live paths because the live celilo process has the DB open
 * during hook execution. The Phase 4 `celilo restore` wrapper picks up
 * the staged files after the hook returns, closes the DB, and performs
 * the swap.
 */

import { cpSync, existsSync, mkdirSync, readdirSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { defineHook } from '@celilo/capabilities';
import type { CeliloMgmtConfig } from '../celilo/types';

interface RestoreContext {
  /** Provided by the framework when cross_module_read is granted. */
  cross_module_write_root?: string;
}

export default defineHook<CeliloMgmtConfig, [], [], 'on_restore'>({
  hook: 'on_restore',
  requires: [],
  optional: [],
  handler: async (ctx) => {
    const { logger } = ctx;
    const c = ctx as unknown as RestoreContext & { restore_dir: string };
    const restoreDir = c.restore_dir;
    const crossModuleWriteRoot = c.cross_module_write_root;

    let restoredItems = 0;

    // 1. Cross-module terraform state. Move (not copy) each module's
    //    subtree from the artifact's cross_module_state/modules/ into
    //    the framework's cross_module_write_root. After the hook
    //    returns successfully, the framework's applyCrossModuleWrite
    //    Root rotates each into live storage atomically.
    const stagedCrossModule = join(restoreDir, 'cross_module_state', 'modules');
    if (crossModuleWriteRoot && existsSync(stagedCrossModule)) {
      const targetModulesDir = join(crossModuleWriteRoot, 'modules');
      mkdirSync(targetModulesDir, { recursive: true });
      for (const entry of readdirSync(stagedCrossModule, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const srcModuleDir = join(stagedCrossModule, entry.name);
        const destModuleDir = join(targetModulesDir, entry.name);
        // Move-by-rename when same filesystem; cpSync fallback if not
        // (e.g., temp dir on a different mount). Either way, the
        // result lands at the framework's expected layout.
        try {
          renameSync(srcModuleDir, destModuleDir);
        } catch {
          cpSync(srcModuleDir, destModuleDir, { recursive: true });
        }
        restoredItems += 1;
      }
      logger.info(`Staged terraform state for ${restoredItems} module(s) for atomic apply`);
    } else if (!crossModuleWriteRoot) {
      logger.warn(
        'cross_module_write_root was not provided — terraform state restore skipped. Verify the celilo-mgmt manifest declares cross_module_read in requires.capabilities.',
      );
    } else {
      logger.info('No cross-module terraform state in this artifact (none was captured)');
    }

    // 2. System-level files. Stage them under restore_dir/system/ so
    //    the Phase 4 `celilo restore` wrapper can pick them up,
    //    close the live DB, and swap. We can't do the swap from
    //    inside this hook process — celilo is using its own DB.
    const systemStagingDir = join(restoreDir, 'system');
    mkdirSync(systemStagingDir, { recursive: true });

    const stagedDb = join(restoreDir, 'celilo.db');
    if (existsSync(stagedDb)) {
      // Already at restore_dir/celilo.db — symlink-by-rename into
      // system/celilo.db so the wrapper has one canonical location.
      // Use copy not rename: restore_dir is a temp the framework owns;
      // moving files around inside it is fine, but a rename here would
      // make the artifact's top-level shape no longer mirror on_backup.
      cpSync(stagedDb, join(systemStagingDir, 'celilo.db'));
      logger.info('Staged celilo.db for system-state restore (Phase 4 wrapper applies the swap)');
      restoredItems += 1;
    } else {
      logger.warn('Artifact missing celilo.db — system DB restore will be skipped');
    }

    const stagedKey = join(restoreDir, 'master.key');
    if (existsSync(stagedKey)) {
      cpSync(stagedKey, join(systemStagingDir, 'master.key'));
      logger.info('Staged master.key for system-state restore');
      restoredItems += 1;
    } else {
      logger.warn('Artifact missing master.key — secrets will be unreadable after restore');
    }

    // 2b. Fleet SSH keypair → staged for the wrapper to lay back down at
    //     <dataDir>/.ssh/. Without the private half, the restored box
    //     can't SSH to managed machines with the key those machines
    //     already trust.
    const stagedSsh = join(restoreDir, 'ssh');
    if (existsSync(stagedSsh)) {
      cpSync(stagedSsh, join(systemStagingDir, 'ssh'), { recursive: true });
      logger.info('Staged fleet SSH keypair for system-state restore');
      restoredItems += 1;
    } else {
      logger.info('No fleet SSH keypair in this artifact (none was captured at backup time)');
    }

    // 2c. Module SOURCE code → staged for the wrapper to lay down at the
    //     target's modules dir (${dataDir}/modules/<id>). The wrapper also
    //     rewrites each module's source_path to the target path, so the
    //     restored box can deploy modules regardless of the source box's
    //     (possibly different-OS) absolute paths. See restore-from-file.ts.
    //     Older artifacts (pre-1.1) have no module_src/ — the wrapper still
    //     reconciles source_path; only the code laydown is skipped.
    const stagedModuleSrc = join(restoreDir, 'module_src');
    if (existsSync(stagedModuleSrc)) {
      cpSync(stagedModuleSrc, join(systemStagingDir, 'module_src'), { recursive: true });
      let n = 0;
      for (const e of readdirSync(stagedModuleSrc, { withFileTypes: true })) {
        if (e.isDirectory()) n += 1;
      }
      logger.info(`Staged source for ${n} module(s) for system-state restore`);
      restoredItems += n;
    } else {
      logger.info('No module source in this artifact (older backup) — code laydown skipped');
    }

    // 3. machine-pool.json: nothing to do. The machine inventory is
    //    inside the restored celilo.db; it'll come back when the DB
    //    is swapped. The JSON sibling exists purely for operator
    //    inspection of an artifact outside celilo.

    return {
      restored_items: restoredItems,
    };
  },
});
