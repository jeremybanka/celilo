/**
 * Hook-dispatch planning + execution for the build bus
 * ([[openspec/changes/build-bus-poll-cd/proposal.md]] Phase 4).
 *
 * Pure: planHookDispatch(event, modules) → HookDispatchPlan[].
 * Decides which module hooks match the event without spawning
 * anything; the executor (runHookDispatch) takes a plan and
 * spawns the actual scripts.
 *
 * The hook script gets the event in its environment:
 *   CELILO_EVENT_PAYLOAD          — full PublishEvent as JSON
 *   CELILO_EVENT_REGISTRY         — convenience (also in payload)
 *   CELILO_EVENT_TAG              — convenience
 *   CELILO_EVENT_PACKAGE_NAME     — convenience
 *   CELILO_EVENT_PACKAGE_VERSION  — convenience
 *
 * Non-zero exit is logged but doesn't gate the receiver — failures
 * are operational signal for the operator, not a publish blocker.
 */

import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { type PublishEvent, matchesRule } from '@celilo/event-bus/build-bus';

/** Mirrors UpstreamPublishHookSchema in the manifest schema. */
export interface UpstreamHookEntry {
  name?: string;
  match: { registry?: string; tag?: string; package_pattern?: string };
  script: string;
  timeout?: number;
}

/**
 * What the dispatcher knows about a single installed module that
 * declares on_upstream_publish hooks. Built by the dispatcher's
 * loader (which reads the celilo modules table + each module's
 * manifest.yml); injected as a list into planHookDispatch.
 */
export interface ModuleHookContext {
  moduleId: string;
  sourcePath: string;
  hooks: UpstreamHookEntry[];
}

export interface HookDispatchPlan {
  module: ModuleHookContext;
  hook: UpstreamHookEntry;
  /** Absolute path the executor will spawn. */
  scriptPath: string;
  /** Env vars to pass to the script. */
  env: Record<string, string>;
}

/**
 * Pure: walk every (module, hook) combination, keep the ones whose
 * match rule fires for this event. Same world → same plan; injects
 * nothing.
 *
 * The manifest's match uses snake_case (`package_pattern`) to match
 * YAML conventions, but the @celilo/event-bus/build-bus matcher
 * uses camelCase (`packagePattern`). Bridge that here so the
 * manifest stays YAML-idiomatic and the typed-API stays JS-idiomatic.
 */
export function planHookDispatch(
  event: PublishEvent,
  modules: ModuleHookContext[],
): HookDispatchPlan[] {
  const plans: HookDispatchPlan[] = [];
  const env = buildHookEnv(event);
  for (const module of modules) {
    for (const hook of module.hooks) {
      const rule = {
        registry: hook.match.registry,
        tag: hook.match.tag,
        packagePattern: hook.match.package_pattern,
      };
      if (!matchesRule(event, rule)) continue;
      plans.push({
        module,
        hook,
        scriptPath: join(module.sourcePath, hook.script),
        env,
      });
    }
  }
  return plans;
}

function buildHookEnv(event: PublishEvent): Record<string, string> {
  return {
    CELILO_EVENT_PAYLOAD: JSON.stringify(event),
    CELILO_EVENT_REGISTRY: event.registry,
    CELILO_EVENT_TAG: event.tag,
    CELILO_EVENT_PACKAGE_NAME: event.package.name,
    CELILO_EVENT_PACKAGE_VERSION: event.package.version,
  };
}

const DEFAULT_TIMEOUT_SEC = 600;

export interface HookRunResult {
  module: string;
  hookName: string;
  scriptPath: string;
  exitCode: number | null;
  durationMs: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

/**
 * Run one plan entry. Spawns `bash -c <scriptPath>` so shell features
 * (pipe, redirect, env-var expansion) work inside the hook. Captures
 * stdout/stderr for the operator log; kills the process on timeout.
 *
 * Doesn't throw — the result carries the outcome. Caller (dispatcher)
 * logs failures and keeps going to the next plan entry.
 */
export async function runHookDispatch(plan: HookDispatchPlan): Promise<HookRunResult> {
  const timeoutSec = plan.hook.timeout ?? DEFAULT_TIMEOUT_SEC;
  const hookName = plan.hook.name ?? plan.hook.script;
  const startedAt = Date.now();

  return new Promise((resolve) => {
    // `detached: true` puts bash + its children in their own
    // process group so the timeout can kill the whole subtree (not
    // just the bash parent, which would otherwise leave a `sleep`
    // running). `process.kill(-pid, …)` signals the group.
    const child = spawn('bash', [plan.scriptPath], {
      env: { ...process.env, ...plan.env },
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
    });
    const pgid = child.pid; // process group leader == its own PID

    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let killTimer: ReturnType<typeof setTimeout> | undefined;
    const killGroup = (signal: NodeJS.Signals) => {
      if (pgid == null) return;
      try {
        process.kill(-pgid, signal);
      } catch {
        // Group already gone — fall back to direct child signal.
        try {
          child.kill(signal);
        } catch {
          // ignore
        }
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      killGroup('SIGTERM');
      // SIGTERM may not be honored by long-running children
      // (`sleep`, network waits). Follow up with SIGKILL after a
      // brief grace period.
      killTimer = setTimeout(() => killGroup('SIGKILL'), 200);
    }, timeoutSec * 1000);

    child.stdout?.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf-8');
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf-8');
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      resolve({
        module: plan.module.moduleId,
        hookName,
        scriptPath: plan.scriptPath,
        exitCode: null,
        durationMs: Date.now() - startedAt,
        stdout,
        stderr: `${stderr}\nspawn error: ${err.message}`,
        timedOut: false,
      });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      resolve({
        module: plan.module.moduleId,
        hookName,
        scriptPath: plan.scriptPath,
        exitCode: code,
        durationMs: Date.now() - startedAt,
        stdout,
        stderr,
        timedOut,
      });
    });
  });
}
