/**
 * Hook Executor
 *
 * Executes hook scripts in a controlled environment with:
 * - Timeout management (total + idle)
 * - Input validation
 * - Output validation
 * - Structured logging
 *
 * **Execution model:** hook scripts run *in-process* on the celilo CLI host.
 * `runScript` dynamically `import()`s the hook module and awaits its default
 * export. They do NOT execute on the target machine. A hook that needs to
 * touch the target initiates SSH outbound itself (see e.g.
 * modules/lunacycle/celilo/scripts/health-check.ts's `ssh()` helper). This
 * means hook scripts can freely use npm packages, make HTTP calls, read
 * local files, etc. — and conversely, anything they depend on (chromium,
 * system binaries, credentials) must be available on the celilo CLI host.
 *
 * Execution function (Rule 10.1) - performs side effects (script execution)
 */

import { existsSync, mkdirSync, readdirSync, rmdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import {
  type DeployedSystem,
  isCompiledHook,
  isMissingProviderInputError,
  moduleArtifactDir,
} from '@celilo/capabilities';
import {
  type ContractHookSignature,
  contractHookSignature,
  resolveContract,
  supportedContractVersions,
} from '../manifest/contracts';
import { isPrivilegedCapability } from '../manifest/validate';
import { pruneModuleArtifacts } from './artifact-retention';
import type { HookContext, HookDefinition, HookLogger, HookResult } from './types';

/** Default total timeout: 60 seconds */
const DEFAULT_TIMEOUT_MS = 60_000;

/**
 * Default idle timeout: 30 seconds since last log message.
 *
 * This is a *heuristic* for hooks that declared no bound of their own — it
 * catches a wedged hook faster than the total timeout would. It is NOT a
 * contract, and it must not silently override one: when a hook or a
 * subscription declares an explicit timeout, that declaration replaces this
 * heuristic entirely (see `invokeHook`).
 */
const IDLE_TIMEOUT_MS = 30_000;

/**
 * Validate hook inputs against a contract signature.
 *
 * Policy function (Rule 10.1) - validates inputs.
 *
 * The set of required inputs comes from the contract version registered for
 * the manifest's `celilo_contract`, NOT from the manifest itself. See
 * `apps/celilo/src/manifest/contracts/v1.ts`.
 *
 * @param signature - Contract hook signature for this hook name
 * @param inputs - Provided input values
 * @returns Error message if validation fails, null if valid
 */
export function validateHookInputs(
  signature: ContractHookSignature,
  inputs: Record<string, unknown>,
): string | null {
  const required = Object.entries(signature.inputs)
    .filter(([, def]) => def.required)
    .map(([name]) => name);

  const missing = required.filter((name) => !(name in inputs));
  if (missing.length > 0) {
    return `Missing required hook inputs: ${missing.join(', ')}`;
  }

  return null;
}

/**
 * Validate hook outputs against a contract signature.
 *
 * Policy function (Rule 10.1) - validates outputs.
 *
 * @param signature - Contract hook signature for this hook name
 * @param outputs - Returned output values
 * @returns Error message if validation fails, null if valid
 */
export function validateHookOutputs(
  signature: ContractHookSignature,
  outputs: Record<string, unknown>,
): string | null {
  const required = Object.entries(signature.outputs)
    .filter(([, def]) => def.required)
    .map(([name]) => name);

  const missing = required.filter((name) => !(name in outputs));
  if (missing.length > 0) {
    return `Hook did not return required outputs: ${missing.join(', ')}`;
  }

  return null;
}

/**
 * Resolve the absolute path to a hook script
 *
 * Policy function (Rule 10.1) - validates path
 *
 * @param modulePath - Absolute path to module directory
 * @param scriptPath - Relative script path from manifest
 * @returns Resolved absolute path
 */
export function resolveHookScript(modulePath: string, scriptPath: string): string {
  const resolved = resolve(modulePath, scriptPath);

  // Security: ensure resolved path is within module directory
  const normalizedModule = resolve(modulePath);
  if (!resolved.startsWith(normalizedModule)) {
    throw new Error(`Hook script path escapes module directory: ${scriptPath}`);
  }

  return resolved;
}

/**
 * Execute a hook script
 *
 * Execution function (Rule 10.1) - performs side effects
 *
 * @param scriptPath - Absolute path to the hook script
 * @param context - Hook context with config, secrets, logger, and inputs
 * @param timeoutMs - Total timeout in milliseconds
 * @param idleTimeoutMs - Kill after this much silence (no `ctx.logger` call).
 *   Pass `timeoutMs` to disable the idle heuristic — see `IDLE_TIMEOUT_MS`.
 * @returns Hook result with outputs
 */
export async function executeHookScript(
  scriptPath: string,
  context: HookContext,
  timeoutMs: number = DEFAULT_TIMEOUT_MS,
  idleTimeoutMs: number = IDLE_TIMEOUT_MS,
): Promise<Record<string, unknown>> {
  if (!existsSync(scriptPath)) {
    throw new Error(`Hook script not found: ${scriptPath}`);
  }

  // Create an idle timeout tracker
  let lastActivity = Date.now();
  const originalLogger = context.logger;

  // Wrap logger to track activity for idle timeout
  const trackedLogger: HookLogger = {
    info(message: string) {
      lastActivity = Date.now();
      originalLogger.info(message);
    },
    warn(message: string) {
      lastActivity = Date.now();
      originalLogger.warn(message);
    },
    error(message: string) {
      lastActivity = Date.now();
      originalLogger.error(message);
    },
    success(message: string) {
      lastActivity = Date.now();
      originalLogger.success(message);
    },
  };

  const trackedContext: HookContext = {
    ...context,
    logger: trackedLogger,
  };

  // Execute with timeout — disable idle timeout in debug mode
  const promises: Promise<Record<string, unknown>>[] = [
    runScript(scriptPath, trackedContext),
    createTimeoutPromise(timeoutMs, 'total'),
  ];
  if (!context.debug) {
    promises.push(createIdleTimeoutPromise(() => Date.now() - lastActivity, idleTimeoutMs));
  }
  const result = await Promise.race(promises);

  return result;
}

/**
 * Run a hook script by dynamically importing it.
 *
 * HOOK_API_V2 Phase 8 (D8): the executor only accepts hook scripts that
 * use `defineHook` from `@celilo/capabilities`. The compiled output
 * carries a brand symbol (`CELILO_HOOK_BRAND`) that this function
 * checks via `isCompiledHook`. Raw `async function(context)` exports are
 * rejected with a clear error pointing at the migration guide — no more
 * silent failures from forgotten brand registration.
 *
 * @param scriptPath - Absolute path to script
 * @param context - Hook context
 * @returns Script outputs
 */
async function runScript(
  scriptPath: string,
  context: HookContext,
): Promise<Record<string, unknown>> {
  const module = await import(scriptPath);

  if (typeof module.default !== 'function') {
    throw new Error(`Hook script must export a default function: ${scriptPath}`);
  }

  if (!isCompiledHook(module.default)) {
    throw new Error(
      `Hook script ${scriptPath} does not use defineHook(). As of HOOK_API_V2 Phase 8, all hook scripts must wrap their handler with defineHook from @celilo/capabilities so the executor can verify the brand and apply pre-flight checks. See reference/MODULE_DEVELOPMENT_GUIDE.md "Hooks" section for the migration pattern.`,
    );
  }

  const result = await module.default(context);

  if (result === null || result === undefined) {
    return {};
  }

  if (typeof result !== 'object' || Array.isArray(result)) {
    throw new Error('Hook script must return an object (or nothing)');
  }

  return result as Record<string, unknown>;
}

/**
 * Create a promise that rejects after a total timeout
 */
function createTimeoutPromise(timeoutMs: number, type: string): Promise<never> {
  return new Promise((_, reject) => {
    setTimeout(() => {
      reject(new Error(`Hook ${type} timeout exceeded (${Math.round(timeoutMs / 1000)}s)`));
    }, timeoutMs);
  });
}

/**
 * Create a promise that rejects when idle timeout is exceeded
 * Polls every 5 seconds to check idle duration
 */
function createIdleTimeoutPromise(
  getIdleDuration: () => number,
  idleTimeoutMs: number,
): Promise<never> {
  return new Promise((_, reject) => {
    const interval = setInterval(() => {
      if (getIdleDuration() >= idleTimeoutMs) {
        clearInterval(interval);
        reject(
          new Error(
            `Hook idle timeout exceeded (no log output for ${Math.round(idleTimeoutMs / 1000)}s)`,
          ),
        );
      }
    }, 5000);

    // Don't block process exit
    if (interval.unref) {
      interval.unref();
    }
  });
}

export interface InvokeHookOptions {
  debug?: boolean;
  /** Pre-loaded capability function interfaces to inject into context */
  capabilities?: Record<string, unknown>;
  /**
   * The module's 0..N deployed systems, injected as `ctx.systems`
   * (openspec/specs/module-systems-addressing/spec.md). Callers load these from the DB via
   * `getModuleSystems` — the executor stays decoupled from the database, the
   * same way `capabilities` is loaded by the caller. Defaults to `[]`.
   */
  systems?: DeployedSystem[];
  /**
   * Names of capabilities the hook's module declares in
   * `requires.capabilities`. The executor checks each one is present in
   * `capabilities` before invoking the hook handler and fails fast with a
   * clear error if any are missing. Added in HOOK_API_V2 Phase 3 (D3).
   *
   * Optional for backwards compatibility — callers that don't pass this
   * skip the pre-flight check, matching the pre-Phase-3 behavior.
   */
  requiredCapabilities?: string[];
  /**
   * Total timeout for THIS invocation, in milliseconds. Set by the caller
   * that knows the per-invocation bound — for a bus delivery that's the
   * subscription's `timeout_ms` (celilo#622). Takes precedence over the
   * manifest hook's own `timeout`, being the more specific declaration.
   */
  timeoutMs?: number;
}

/**
 * Decide the total and idle bounds for one hook invocation.
 *
 * Planning function (Rule 10.4) — pure, so the crux below is testable
 * without waiting on a real clock.
 *
 * **Idle-vs-total (celilo#622): an explicit declaration REPLACES the idle
 * heuristic rather than being capped by it** — the idle bound becomes the
 * total, which is the same as switching it off. The idle timer measures
 * silence since the last `ctx.logger` call, which is a proxy for "this hook
 * told us nothing about how long it needs". Once a hook or subscription
 * states a bound, that proxy is not merely redundant but wrong: honoring a
 * declared 120s total while still killing at 30s of silence honors the
 * declaration in name only. That is exactly how namecheap's ddns
 * `refresh_registrations` died — it declares `timeout_ms: 120000`, logs once
 * per name, and a single slow upstream response is 30s of silence.
 *
 * The cost is deliberate: a hook that declares a bound and then truly wedges
 * is now bounded only by that declared total, not killed early. That is the
 * declaring subscriber's call to make, and the dispatcher kills the handler
 * subprocess at the same `timeout_ms` regardless.
 *
 * @param declaredTimeoutMs - Explicitly declared total, or undefined
 * @param debug - Debug mode uses a long total and no idle timer at all
 */
export function resolveHookTimeouts(
  declaredTimeoutMs: number | undefined,
  debug: boolean,
): { timeoutMs: number; idleTimeoutMs: number } {
  const timeoutMs = debug
    ? 600_000 // 10 minutes for interactive debugging
    : (declaredTimeoutMs ?? DEFAULT_TIMEOUT_MS);

  return {
    timeoutMs,
    idleTimeoutMs: declaredTimeoutMs === undefined ? IDLE_TIMEOUT_MS : timeoutMs,
  };
}

/**
 * Verify every required capability is present in the loaded capability map.
 *
 * Policy function (Rule 10.1) — pure check, no side effects.
 *
 * @returns Error message listing missing capabilities, or null if all present
 */
export function checkRequiredCapabilities(
  hookName: string,
  requiredCapabilities: string[],
  loadedCapabilities: Record<string, unknown>,
): string | null {
  // Framework-granted privileges (e.g. cross_module_read) aren't loaded as
  // provider capability-functions — they're granted by the framework to the
  // specific hooks that use them (backup/restore), via a separate mechanism.
  // Don't treat them as missing providers for every hook (e.g. on_install).
  const missing = requiredCapabilities.filter(
    (name) => !isPrivilegedCapability(name) && !(name in loadedCapabilities),
  );
  if (missing.length === 0) return null;

  const lines = [
    `Hook '${hookName}' requires capability ${missing.length === 1 ? '' : 'capabilities '}${missing.map((n) => `'${n}'`).join(', ')} but no provider${missing.length === 1 ? ' is' : 's are'} loaded.`,
    `Install a module that provides ${missing.length === 1 ? missing[0] : 'each missing capability'} and retry.`,
  ];
  return lines.join(' ');
}

/**
 * Find the most recently created screenshot in a directory
 *
 * @param dir - Directory to scan
 * @param since - Only consider files created after this timestamp (ms)
 * @returns Path to screenshot, or undefined
 */
/**
 * Every file the hook wrote to this run's artifact directory.
 *
 * No mtime filter is needed and none is wanted: the directory is created
 * fresh for this run, so everything in it was written by this run. The
 * previous version returned only the newest `.png`, which discarded the
 * page content and the observed-request log — the two things that make a
 * screenshot diagnosable.
 */
function collectArtifacts(dir: string): string[] {
  try {
    return readdirSync(dir)
      .map((file) => join(dir, file))
      .filter((path) => {
        try {
          return statSync(path).isFile();
        } catch {
          return false;
        }
      })
      .sort();
  } catch {
    // Best effort — never mask the original error with a readdir failure.
    return [];
  }
}

/** `undefined` rather than `[]`, so an empty result carries no field at all. */
function nonEmpty(paths: string[]): string[] | undefined {
  return paths.length > 0 ? paths : undefined;
}

/** Remove a run's artifact directory when the hook wrote nothing into it. */
function discardIfEmpty(dir: string): void {
  try {
    if (readdirSync(dir).length === 0) rmdirSync(dir);
  } catch {
    // Best effort — a leftover directory is not worth failing a hook over.
  }
}

/**
 * Execute a named hook for a module
 *
 * Orchestration function - coordinates validation, resolution, and execution.
 *
 * Resolves the hook's inputs/outputs signature from the contract registry
 * keyed by `contractVersion`, validates the provided inputs against it,
 * runs the script, and validates the returned outputs.
 *
 * @param modulePath - Absolute path to module directory
 * @param hookName - Name of the hook to execute
 * @param contractVersion - Celilo contract version from `manifest.celilo_contract`
 * @param definition - Hook definition from manifest (script + timeout only)
 * @param inputs - Input values for the hook
 * @param config - Module configuration values
 * @param secrets - Module secret values (decrypted)
 * @param logger - Logger instance
 * @param options - Debug and other options
 * @returns Hook result
 */
export async function invokeHook(
  modulePath: string,
  hookName: string,
  contractVersion: string,
  definition: HookDefinition,
  inputs: Record<string, unknown>,
  config: Record<string, unknown>,
  secrets: Record<string, string>,
  logger: HookLogger,
  options: InvokeHookOptions = {},
): Promise<HookResult> {
  const startTime = Date.now();
  const debug = options.debug ?? false;

  // Resolve the hook's contract signature
  const contract = resolveContract(contractVersion);
  if (!contract) {
    return {
      success: false,
      outputs: {},
      error: `Unsupported celilo_contract version '${contractVersion}'. Supported: ${supportedContractVersions().join(', ')}`,
      duration: Date.now() - startTime,
    };
  }

  const signature = contractHookSignature(contract.hooks, hookName);
  if (!signature) {
    return {
      success: false,
      outputs: {},
      error: `Hook '${hookName}' is not part of celilo_contract ${contractVersion}`,
      duration: Date.now() - startTime,
    };
  }

  // Validate inputs against the contract signature
  const inputError = validateHookInputs(signature, inputs);
  if (inputError) {
    return {
      success: false,
      outputs: {},
      error: inputError,
      duration: Date.now() - startTime,
    };
  }

  // Resolve script path
  let scriptPath: string;
  try {
    scriptPath = resolveHookScript(modulePath, definition.script);
  } catch (error) {
    return {
      success: false,
      outputs: {},
      error: error instanceof Error ? error.message : String(error),
      duration: Date.now() - startTime,
    };
  }

  // Prepare this run's artifact directory. Per-run, because a hook writing
  // fixed filenames — a reasonable thing to do — would otherwise overwrite
  // its own previous artifacts and leave retention nothing to retain.
  // `moduleArtifactDir` is the one definition of that layout; a bus
  // subscriber, which gets no HookContext, calls it directly.
  // Path now, directory later. Creating it here would leak an empty
  // directory on every early return between this point and the try/finally
  // below — the capability pre-flight is one — and nothing ever cleans
  // those up, so a module accrues one per affected run forever.
  const screenshotDir = moduleArtifactDir(modulePath, `${hookName}-${startTime}`);

  // Build context
  const loadedCapabilities = options.capabilities ?? {};
  const context: HookContext = {
    ...inputs,
    config,
    secrets,
    systems: options.systems ?? [],
    logger,
    debug,
    screenshotDir,
    capabilities: loadedCapabilities,
  };

  // Pre-flight: every required capability must be loaded (HOOK_API_V2 D3).
  // Fail before invoking the handler so the script never sees a missing
  // capability. Skipped if the caller didn't pass requiredCapabilities,
  // for backwards compatibility with pre-Phase-3 invocation sites.
  if (options.requiredCapabilities && options.requiredCapabilities.length > 0) {
    const capError = checkRequiredCapabilities(
      hookName,
      options.requiredCapabilities,
      loadedCapabilities,
    );
    if (capError) {
      return {
        success: false,
        outputs: {},
        error: capError,
        duration: Date.now() - startTime,
      };
    }
  }

  // An explicitly declared bound — the subscription's `timeout_ms` for a bus
  // delivery, else the manifest hook's own `timeout`. The subscription wins:
  // it is the more specific declaration for this invocation.
  const { timeoutMs, idleTimeoutMs } = resolveHookTimeouts(
    options.timeoutMs ?? definition.timeout,
    debug,
  );

  // Create the artifact directory only once every early return is behind
  // us, so the `finally` below is guaranteed to run and reclaim it.
  mkdirSync(screenshotDir, { recursive: true });
  // Prune on write, so retention needs no scheduler of its own and cannot
  // fall behind a module that runs often.
  pruneModuleArtifacts(dirname(screenshotDir));

  // Execute
  try {
    logger.info(`Executing hook: ${hookName}`);
    const outputs = await executeHookScript(scriptPath, context, timeoutMs, idleTimeoutMs);

    // Validate outputs against the contract signature
    const outputError = validateHookOutputs(signature, outputs);
    if (outputError) {
      return {
        success: false,
        outputs,
        error: outputError,
        duration: Date.now() - startTime,
      };
    }

    logger.success(`Hook ${hookName} completed successfully`);
    return {
      success: true,
      outputs,
      artifactPaths: nonEmpty(collectArtifacts(screenshotDir)),
      duration: Date.now() - startTime,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.error(`Hook ${hookName} failed: ${message}`);

    // Artifacts the hook wrote before it failed — the post-mortem.
    const artifactPaths = nonEmpty(collectArtifacts(screenshotDir));
    if (artifactPaths) {
      logger.info(`Artifacts saved:\n  ${artifactPaths.join('\n  ')}`);
    }

    // Recognise the cross-module structured error so the orchestrator can
    // run the ensure interview and retry the hook. The check goes through
    // a duck-typed guard because @celilo/capabilities can be loaded from
    // either the workspace package or a module's bundled copy, and
    // `instanceof` fails across those identity boundaries.
    if (isMissingProviderInputError(error)) {
      return {
        success: false,
        outputs: {},
        error: message,
        artifactPaths,
        duration: Date.now() - startTime,
        missingProviderInput: {
          providerModuleId: error.providerModuleId,
          ensureId: error.ensureId,
          value: error.value,
          humanContext: error.humanContext,
        },
      };
    }

    return {
      success: false,
      outputs: {},
      error: message,
      artifactPaths,
      duration: Date.now() - startTime,
    };
  } finally {
    // Most hooks write nothing, and every hook invocation would otherwise
    // leave an empty directory behind. Discard it; a run that produced
    // artifacts keeps its directory.
    discardIfEmpty(screenshotDir);
  }
}
