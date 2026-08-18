/**
 * Hook type definitions
 *
 * Types for the module lifecycle hook system.
 * Hooks allow modules to execute custom logic at deployment milestones
 * (e.g., container_created triggers web automation for API key creation).
 */

import type { DeployedSystem } from '@celilo/capabilities';

/**
 * Hook definition from module manifest.
 *
 * Inputs and outputs are no longer carried by the manifest — they live in the
 * contract registry (see `apps/celilo/src/manifest/contracts/v1.ts`),
 * keyed by the manifest's `celilo_contract` version. The executor resolves
 * the signature at runtime.
 */
export interface HookDefinition {
  /** Path to hook script relative to module directory */
  script: string;
  /** Total timeout in milliseconds (default: 60000) */
  timeout?: number;
  /** If true, hook needs interactive terminal (no FuelGauge wrapping) */
  interactive?: boolean;
}

/**
 * Logger interface provided to hook scripts.
 *
 * Mirrors `HookLogger` in `@celilo/capabilities/types` — kept in sync so
 * concrete loggers we build here (createGaugeLogger, createConsoleLogger,
 * createCapturingLogger) satisfy both the in-process consumers and the
 * cross-package contract used by `wrapWithLogging`.
 */
export interface HookLogger {
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
  success(message: string): void;
  /** Begin a logical span. Subsequent log calls nest under it visually. */
  beginStep?(name: string): void;
  /** End the current span (success). */
  endStep?(name: string): void;
  /** End the current span (failure) with an error message. */
  failStep?(name: string, error: string): void;
}

/**
 * Context passed to hook scripts
 */
export interface HookContext {
  /** Module configuration values */
  config: Record<string, unknown>;
  /** Module secret values (decrypted) */
  secrets: Record<string, string>;
  /**
   * The 0..N systems this module has deployed onto (openspec/specs/module-systems-addressing/spec.md).
   * Always an array — no singular convenience, so the 0/1/N reality stays visible.
   */
  systems: DeployedSystem[];
  /** Logger for reporting progress */
  logger: HookLogger;
  /** Run in debug mode (e.g., Playwright headless: false) */
  debug: boolean;
  /** Directory for saving screenshots on failure */
  screenshotDir: string;
  /** Capability function interfaces from provider modules (e.g., context.capabilities.dns_registrar) */
  capabilities: Record<string, unknown>;
  /** Dynamic inputs specified in manifest (e.g., vps_ip) */
  [key: string]: unknown;
}

/**
 * Surfaced by `invokeHook` when a capability call inside the hook threw
 * a `MissingProviderInputError`. Callers (notably `module-deploy.ts`)
 * use this to drive the cross-module ensure interview and retry the
 * hook. See `apps/celilo/designs/CROSS_MODULE_CONFIG_INTERVIEW.md`.
 */
export interface MissingProviderInputDetails {
  providerModuleId: string;
  ensureId: string;
  value: string;
  humanContext?: string;
}

/**
 * Result returned from hook execution
 */
export interface HookResult {
  success: boolean;
  outputs: Record<string, unknown>;
  error?: string;
  /**
   * Every file the hook wrote to its per-run artifact directory.
   * All of them, not just the newest image: a screenshot without the
   * DOM and the observed requests is the least useful third of a
   * post-mortem.
   */
  artifactPaths?: string[];
  /** Duration in milliseconds */
  duration: number;
  /**
   * Set when the hook failed because a capability call needs the
   * framework to extend another module's config. Mutually exclusive
   * with `success: true`.
   */
  missingProviderInput?: MissingProviderInputDetails;
}

/**
 * Supported lifecycle hook names — re-exported from `@celilo/capabilities`,
 * which owns the one list (celilo#821).
 *
 * This was a second hand-maintained copy, and it had already drifted: it was
 * missing `reconcile_routes`, so caddy's public_web reconcile hook was a hook
 * the celilo side of the codebase did not believe in.
 */
export type { HookName } from '@celilo/capabilities';
export { HOOK_NAMES } from '@celilo/capabilities';

import type { HookName } from '@celilo/capabilities';

/**
 * Hook manifest section - maps hook names to definitions
 */
export type HookManifest = Partial<Record<HookName, HookDefinition>>;

/**
 * Render collected artifacts for an operator-facing error message.
 *
 * One definition, because three call sites rendered the single old
 * `screenshotPath` three separate times and would have drifted the moment
 * one of them learned about the others.
 */
export function describeArtifacts(artifactPaths: string[] | undefined): string {
  if (!artifactPaths || artifactPaths.length === 0) return '';
  const label = artifactPaths.length === 1 ? 'Artifact saved' : 'Artifacts saved';
  return `\n\n${label}:\n  ${artifactPaths.join('\n  ')}`;
}
