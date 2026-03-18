import { execSync } from 'node:child_process';

/**
 * Execute CLI command with proper isolation and error handling
 *
 * Disconnects stdin to ensure CLI cannot prompt for user input.
 * Any attempt to read from stdin will immediately fail, preventing hanging tests.
 *
 * @param cli - CLI command prefix (includes env vars and path)
 * @param command - Command to execute (e.g., "system config get")
 * @param options - Additional exec options
 * @returns Command output as string
 */
export function runCli(
	cli: string,
	command: string,
	options: { encoding?: 'utf-8' } = {},
): string {
	return execSync(`${cli} ${command}`, {
		encoding: options.encoding || 'utf-8',
		stdio: ['ignore', 'pipe', 'pipe'], // stdin ignored, stdout/stderr captured
		timeout: 30000, // 30 second timeout to prevent tests hanging indefinitely
	});
}

/**
 * Execute CLI command expecting failure
 * Returns stderr output for assertion
 *
 * Disconnects stdin to ensure CLI cannot prompt for user input.
 *
 * @param cli - CLI command prefix
 * @param command - Command to execute
 * @returns stderr output as string
 * @throws Error if command succeeds (when it should fail)
 */
export function runCliExpectingFailure(
	cli: string,
	command: string,
): string {
	try {
		execSync(`${cli} ${command}`, { stdio: ['ignore', 'pipe', 'pipe'] });
		throw new Error('Expected command to fail but it succeeded');
	} catch (error: unknown) {
		return (error as { stderr: Buffer }).stderr.toString();
	}
}
