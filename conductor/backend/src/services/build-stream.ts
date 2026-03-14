/**
 * Build Stream Executor
 *
 * Executes build commands with streaming output and fuel-gauge progress indicator
 */

import { spawn } from 'node:child_process';
import { FuelGauge } from '../cli/fuel-gauge';

export interface BuildStreamOptions {
	command: string;
	args: string[];
	cwd: string;
	env?: Record<string, string>;
	onOutput?: (line: string) => void;
}

export interface BuildStreamResult {
	success: boolean;
	exitCode: number;
	output: string;
	error?: string;
}

/**
 * Execute build command with fuel-gauge progress indicator
 *
 * Features:
 * - Cylon-style back-and-forth progress bar
 * - Scrolling output preview (3-4 lines)
 * - On success: clean terminal
 * - On error: show last 8 lines of output
 *
 * @param options - Build execution options
 * @returns Build result with success status and output
 */
export async function executeBuildWithProgress(
	options: BuildStreamOptions,
): Promise<BuildStreamResult> {
	const { command, args, cwd, env, onOutput } = options;

	return new Promise((resolve) => {
		const outputLines: string[] = [];
		const errorLines: string[] = [];

		// Start fuel-gauge progress indicator
		const gauge = new FuelGauge('Building plugin');
		gauge.start();

		// Spawn child process
		const child = spawn(command, args, {
			cwd,
			env: { ...process.env, ...env },
			stdio: ['ignore', 'pipe', 'pipe'],
		});

		// Capture stdout - feed to fuel-gauge for display
		child.stdout.on('data', (data) => {
			const text = data.toString();
			outputLines.push(text);

			// Feed lines to fuel-gauge for scrolling display
			const lines = text.split('\n').filter((l) => l.trim());
			for (const line of lines) {
				gauge.addOutput(line);
			}

			if (onOutput) {
				onOutput(text);
			}
		});

		// Capture stderr - also feed to fuel-gauge
		child.stderr.on('data', (data) => {
			const text = data.toString();
			errorLines.push(text);

			// Show stderr in fuel-gauge too
			const lines = text.split('\n').filter((l) => l.trim());
			for (const line of lines) {
				gauge.addOutput(line);
			}

			if (onOutput) {
				onOutput(text);
			}
		});

		// Handle completion
		child.on('close', (exitCode) => {
			const output = outputLines.join('');
			const errorOutput = errorLines.join('');

			if (exitCode === 0) {
				// Success: clean terminal, no output left behind
				gauge.stop(true);
				resolve({
					success: true,
					exitCode: exitCode || 0,
					output: output + errorOutput,
				});
			} else {
				// Error: show last 8 lines for debugging
				gauge.stop(false);
				resolve({
					success: false,
					exitCode: exitCode || 1,
					output: output + errorOutput,
					error: `Build exited with code ${exitCode}`,
				});
			}
		});

		// Handle spawn errors
		child.on('error', (error) => {
			// Error: show output for debugging
			gauge.stop(false);
			resolve({
				success: false,
				exitCode: 1,
				output: outputLines.join(''),
				error: error.message,
			});
		});
	});
}
