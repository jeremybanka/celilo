/**
 * Build-bus hook dispatcher service.
 *
 * Stateful wrapper around `planHookDispatch` + `runHookDispatch`:
 * loads installed-module manifests from the celilo DB, dispatches
 * matching `on_upstream_publish` hooks when a verified PublishEvent
 * arrives, logs outcomes.
 *
 * Started by the `celilo subscribers serve` daemon (in-process,
 * sharing the same lifetime); the receiver-server calls
 * `dispatcher.handleEvent(event)` on every verified webhook.
 *
 * Module loading is injectable so tests can drive the dispatcher
 * with synthetic ModuleHookContext lists. Production loads from the
 * DB + filesystem (manifest.yml under each module's source_path).
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { PublishEvent } from '@celilo/event-bus/build-bus';
import { parse as parseYaml } from 'yaml';
import { getDb } from '../../db/client';
import { modules } from '../../db/schema';
import {
  type HookRunResult,
  type ModuleHookContext,
  type UpstreamHookEntry,
  planHookDispatch,
  runHookDispatch,
} from './hook-dispatch';

export interface HookDispatcher {
  /** Run the matching hooks for a single event. Returns the per-hook results. */
  handleEvent(event: PublishEvent): Promise<HookRunResult[]>;
  /** Clean up (currently a no-op; included for symmetry with the receiver). */
  stop(): Promise<void>;
}

export interface HookDispatcherOptions {
  /**
   * Override the module-loading step. Tests inject a fixture; in
   * production we omit and the dispatcher reads from the celilo
   * modules table.
   */
  loadModules?: () => ModuleHookContext[];
}

export async function startHookDispatcher(
  opts: HookDispatcherOptions = {},
): Promise<HookDispatcher> {
  const loadModules = opts.loadModules ?? loadInstalledModulesWithHooks;

  return {
    async handleEvent(event) {
      const moduleContexts = loadModules();
      const plans = planHookDispatch(event, moduleContexts);
      if (plans.length === 0) {
        console.log(
          `[build-bus] ${event.package.name}@${event.package.version} (${event.tag}) — no module hooks match`,
        );
        return [];
      }
      const results: HookRunResult[] = [];
      for (const plan of plans) {
        console.log(
          `[build-bus] ${event.package.name}@${event.package.version} → ${plan.module.moduleId} (${plan.hook.name ?? plan.hook.script})`,
        );
        const result = await runHookDispatch(plan);
        results.push(result);
        if (result.exitCode === 0) {
          console.log(`  ✓ exit 0 in ${result.durationMs}ms`);
        } else if (result.timedOut) {
          console.warn(`  ✗ timed out after ${result.durationMs}ms`);
        } else {
          console.warn(`  ✗ exit ${result.exitCode} in ${result.durationMs}ms`);
          if (result.stderr) console.warn(`    stderr: ${result.stderr.trim().slice(0, 500)}`);
        }
      }
      return results;
    },
    async stop() {
      // No long-running connections to clean up — modules are
      // re-loaded per event so we can hot-pick up new installs.
    },
  };
}

/**
 * Load every installed module's `on_upstream_publish` hooks from the
 * celilo DB + each module's manifest.yml. Modules without the hook
 * type are filtered out. Modules whose manifest fails to parse are
 * silently skipped — the operator sees this when they next run
 * `celilo module check`.
 */
function loadInstalledModulesWithHooks(): ModuleHookContext[] {
  const db = getDb();
  const rows = db.select({ id: modules.id, sourcePath: modules.sourcePath }).from(modules).all();
  const out: ModuleHookContext[] = [];
  for (const row of rows) {
    if (!row.sourcePath) continue;
    try {
      const parsed = parseYaml(readFileSync(join(row.sourcePath, 'manifest.yml'), 'utf-8')) as {
        hooks?: { on_upstream_publish?: UpstreamHookEntry[] };
      };
      const hooks = parsed.hooks?.on_upstream_publish ?? [];
      if (hooks.length === 0) continue;
      out.push({ moduleId: row.id, sourcePath: row.sourcePath, hooks });
    } catch {
      // Skip modules whose manifests can't be loaded — log when this
      // turns out to be a real problem rather than during routine
      // event dispatch.
    }
  }
  return out;
}
