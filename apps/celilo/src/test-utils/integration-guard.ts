import { execSync } from 'node:child_process';

/**
 * Guard for tests that can't run in the `unit` target / on the minimal CI
 * runner — they shell out to external tools (ansible, wg, terraform, docker…)
 * or assert platform-specific behavior. Such tests are integration tests by
 * Rule 7.1 and must NOT gate the unit CI.
 *
 * Returns `true` (→ skip) when:
 *   - CELILO_UNIT_ONLY=1 is set (the `unit` target forces them off), OR
 *   - a required tool is absent on this host, OR
 *   - we're on the wrong platform.
 *
 * Usage:  describe.skipIf(skipIntegration({ tools: ['ansible'] }))(...)
 *         test.skipIf(skipIntegration({ platform: 'darwin' }))(...)
 */
function hasTool(tool: string): boolean {
  try {
    execSync(`command -v ${tool}`, { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

export function skipIntegration(
  req: { tools?: string[]; platform?: NodeJS.Platform } = {},
): boolean {
  if (process.env.CELILO_UNIT_ONLY === '1') return true;
  if (req.tools?.some((t) => !hasTool(t))) return true;
  if (req.platform && process.platform !== req.platform) return true;
  return false;
}
