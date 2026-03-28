/**
 * Hook type definitions
 *
 * Types for the plugin lifecycle hook system.
 * Hooks allow plugins to execute custom logic at deployment milestones
 * (e.g., container_created triggers web automation for API key creation).
 */

/**
 * Hook definition from plugin manifest
 */
export interface HookDefinition {
  /** Path to hook script relative to plugin directory */
  script: string;
  /** Total timeout in milliseconds (default: 60000) */
  timeout?: number;
  /** Input variable names the hook expects */
  inputs?: string[];
  /** Output variable names the hook must return */
  outputs?: string[];
  /** If true, hook needs interactive terminal (no FuelGauge wrapping) */
  interactive?: boolean;
}

/**
 * Logger interface provided to hook scripts
 */
export interface HookLogger {
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
  success(message: string): void;
}

/**
 * Context passed to hook scripts
 */
export interface HookContext {
  /** Plugin configuration values */
  config: Record<string, unknown>;
  /** Plugin secret values (decrypted) */
  secrets: Record<string, string>;
  /** Logger for reporting progress */
  logger: HookLogger;
  /** Run in debug mode (e.g., Playwright headless: false) */
  debug: boolean;
  /** Directory for saving screenshots on failure */
  screenshotDir: string;
  /** Capability function interfaces from provider plugins (e.g., context.capabilities.email_reader) */
  capabilities: Record<string, unknown>;
  /** Dynamic inputs specified in manifest (e.g., vps_ip) */
  [key: string]: unknown;
}

/**
 * Result returned from hook execution
 */
export interface HookResult {
  success: boolean;
  outputs: Record<string, unknown>;
  error?: string;
  /** Path to failure screenshot, if captured */
  screenshotPath?: string;
  /** Duration in milliseconds */
  duration: number;
}

/**
 * Supported lifecycle hook names
 */
export type HookName =
  | 'container_created'
  | 'on_install'
  | 'on_uninstall'
  | 'health_check'
  | 'validate_config';

/**
 * Hook manifest section - maps hook names to definitions
 */
export type HookManifest = Partial<Record<HookName, HookDefinition>>;
