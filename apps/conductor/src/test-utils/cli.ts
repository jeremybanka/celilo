import { execSync } from 'node:child_process';

/**
 * Execute CLI command with proper isolation and error handling
 *
 * Disconnects stdin to ensure CLI cannot prompt for user input.
 * Any attempt to read from stdin will immediately fail, preventing hanging tests.
 *
 * When command fails, throws error with stderr included in message for test assertions.
 *
 * @param cli - CLI command prefix (includes env vars and path)
 * @param command - Command to execute (e.g., "system config get")
 * @param options - Additional exec options
 * @returns Command output as string
 * @throws Error with stderr message when command fails
 */
export function runCli(cli: string, command: string, options: { encoding?: 'utf-8' } = {}): string {
  try {
    return execSync(`${cli} ${command}`, {
      encoding: options.encoding || 'utf-8',
      stdio: ['ignore', 'pipe', 'pipe'], // stdin ignored, stdout/stderr captured
      timeout: 30000, // 30 second timeout to prevent tests hanging indefinitely
    });
  } catch (error: unknown) {
    // CLI writes errors to stdout (via @clack/prompts), so capture both
    const stdout = (error as { stdout?: Buffer }).stdout?.toString() || '';
    const stderr = (error as { stderr?: Buffer }).stderr?.toString() || '';
    // Combine both stdout and stderr (some commands write to both)
    const output = [stdout, stderr].filter(Boolean).join('\n') || (error as Error).message;
    throw new Error(output);
  }
}

/**
 * Execute CLI command expecting failure
 * Returns combined stdout + stderr for assertion
 *
 * Disconnects stdin to ensure CLI cannot prompt for user input.
 *
 * @param cli - CLI command prefix
 * @param command - Command to execute
 * @returns combined output as string
 * @throws Error if command succeeds (when it should fail)
 */
export function runCliExpectingFailure(cli: string, command: string): string {
  try {
    execSync(`${cli} ${command}`, { stdio: ['ignore', 'pipe', 'pipe'] });
    throw new Error('Expected command to fail but it succeeded');
  } catch (error: unknown) {
    // CLI writes errors to stdout (via @clack/prompts), so capture both
    const stdout = (error as { stdout?: Buffer }).stdout?.toString() || '';
    const stderr = (error as { stderr?: Buffer }).stderr?.toString() || '';
    return [stdout, stderr].filter(Boolean).join('\n') || (error as Error).message;
  }
}
