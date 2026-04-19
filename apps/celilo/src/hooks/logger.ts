/**
 * Hook Logger
 *
 * Provides a structured logger for hook scripts to report progress
 * back to the CLI. Integrates with FuelGauge for visual feedback.
 */

import type { FuelGauge } from '../cli/fuel-gauge';
import type { HookLogger } from './types';

/**
 * Create a hook logger that outputs to a FuelGauge progress indicator
 *
 * @param gauge - FuelGauge instance for visual output
 * @param moduleId - Module ID for log prefix
 * @param hookName - Hook name for log prefix
 * @returns HookLogger instance
 */
export function createGaugeLogger(
  gauge: FuelGauge,
  moduleId: string,
  hookName: string,
): HookLogger {
  const prefix = `[${moduleId}:${hookName}]`;
  const nonInteractive = !process.stdout.isTTY;

  function emit(line: string) {
    gauge.addOutput(line);
    if (nonInteractive) {
      process.stdout.write(`${line}\n`);
    }
  }

  return {
    info(message: string) {
      emit(`${prefix} ${message}`);
    },
    warn(message: string) {
      emit(`${prefix} ⚠ ${message}`);
    },
    error(message: string) {
      emit(`${prefix} ✗ ${message}`);
    },
    success(message: string) {
      emit(`${prefix} ✓ ${message}`);
    },
  };
}

/**
 * Create a hook logger that outputs to console (for testing/debugging)
 *
 * @param moduleId - Module ID for log prefix
 * @param hookName - Hook name for log prefix
 * @returns HookLogger instance
 */
export function createConsoleLogger(moduleId: string, hookName: string): HookLogger {
  const prefix = `[${moduleId}:${hookName}]`;

  return {
    info(message: string) {
      console.log(`${prefix} ${message}`);
    },
    warn(message: string) {
      console.warn(`${prefix} ⚠ ${message}`);
    },
    error(message: string) {
      console.error(`${prefix} ✗ ${message}`);
    },
    success(message: string) {
      console.log(`${prefix} ✓ ${message}`);
    },
  };
}

/**
 * Create a hook logger that captures messages for testing
 *
 * @returns Object with logger and captured messages array
 */
export function createCapturingLogger(): {
  logger: HookLogger;
  messages: Array<{ level: string; message: string }>;
} {
  const messages: Array<{ level: string; message: string }> = [];

  const logger: HookLogger = {
    info(message: string) {
      messages.push({ level: 'info', message });
    },
    warn(message: string) {
      messages.push({ level: 'warn', message });
    },
    error(message: string) {
      messages.push({ level: 'error', message });
    },
    success(message: string) {
      messages.push({ level: 'success', message });
    },
  };

  return { logger, messages };
}
