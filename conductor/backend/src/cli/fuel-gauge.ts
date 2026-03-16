/**
 * Fuel-Gauge Progress Indicator
 *
 * Custom Cylon-style progress bar with scrolling output preview
 * Features:
 * - Back-and-forth animated bar (like Battlestar Galactica Cylon eye)
 * - 3-4 lines of scrolling greyed-out output above the bar
 * - On success: clears output, shows only success message
 * - On error: shows last 8 lines of output for debugging
 */

import * as readline from 'node:readline';
import { stdout } from 'node:process';
import * as p from '@clack/prompts';

/**
 * ANSI color codes for terminal output
 */
const colors = {
	cyan: (text: string) => `\x1b[36m${text}\x1b[0m`,
	dim: (text: string) => `\x1b[2m${text}\x1b[0m`,
	mutedPurple: (text: string) => `\x1b[38;5;238m${text}\x1b[0m`, // 256-color very dark gray-purple (barely visible)
	reset: '\x1b[0m',
};

export interface FuelGaugeOptions {
	output?: NodeJS.WriteStream;
	skipAnimation?: boolean; // For testing
	onBackground?: () => void; // Callback when ESC pressed
}

/**
 * Fuel-Gauge progress indicator with Cylon-style animation
 */
export class FuelGauge {
	private title: string;
	private outputLines: string[] = [];
	private barPosition = 0;
	private barDirection = 1; // 1 = right, -1 = left
	private intervalId: NodeJS.Timeout | null = null;
	private readonly maxDisplayLines = 4; // Show 3-4 lines of output
	private readonly errorDisplayLines = 8; // Show more lines on error
	private readonly output: NodeJS.WriteStream;
	private readonly skipAnimation: boolean;
	private readonly onBackground?: () => void;
	private running = false;
	private hasNewOutput = false; // Track if new output arrived
	private keyListener?: (chunk: Buffer) => void;

	constructor(title: string, options: FuelGaugeOptions = {}) {
		this.title = title;
		this.output = options.output || stdout;
		this.skipAnimation = options.skipAnimation || false;
		this.onBackground = options.onBackground;
	}

	/**
	 * Start the fuel-gauge animation
	 */
	start(): void {
		if (this.skipAnimation) {
			// Test mode: just track state
			this.running = true;
			return;
		}

		this.running = true;

		// Hide cursor
		this.output.write('\x1B[?25l');

		// Set up keyboard listener for ESC key
		if (this.onBackground && process.stdin.isTTY) {
			process.stdin.setRawMode(true);
			process.stdin.resume();

			this.keyListener = (chunk: Buffer) => {
				// ESC key is 0x1b
				if (chunk[0] === 0x1b && chunk.length === 1) {
					this.background();
				}
			};

			process.stdin.on('data', this.keyListener);
		}

		// Draw initial frame
		this.draw();

		// Start animation loop (check for new output every 100ms)
		// Only renders when new output arrives, not continuously
		this.intervalId = setInterval(() => {
			this.render();
		}, 100);
	}

	/**
	 * Add output line (will be shown in scrolling preview)
	 */
	addOutput(line: string): void {
		const cleaned = this.stripAnsi(line);
		this.outputLines.push(cleaned);

		// Keep last 100 lines for memory efficiency
		if (this.outputLines.length > 100) {
			this.outputLines.shift();
		}

		// Mark that we have new output to render
		this.hasNewOutput = true;
	}

	/**
	 * Background the animation (user pressed ESC)
	 */
	private background(): void {
		if (!this.running) return;

		// Clean up
		this.cleanup();

		// Show message
		p.log.info(`${this.title} (backgrounded)`);

		// Notify caller
		if (this.onBackground) {
			this.onBackground();
		}
	}

	/**
	 * Stop the animation and finalize
	 *
	 * @param success - If true, clear output; if false, show error lines
	 */
	stop(success: boolean): void {
		if (!this.running) return;

		this.running = false;

		if (this.skipAnimation) {
			// Test mode: no rendering
			return;
		}

		// Clean up resources
		this.cleanup();

		if (success) {
			// Success: clean terminal, just show completion message
			p.log.success(this.title);
		} else {
			// Error: show last N lines for debugging
			p.log.error(this.title);
			console.log('');
			console.log(colors.dim('Last output:'));
			const errorLines = this.outputLines.slice(-this.errorDisplayLines);
			for (const line of errorLines) {
				if (line.trim()) {
					console.log(colors.dim(`  ${line}`));
				}
			}
			console.log('');
		}
	}

	/**
	 * Clean up resources (keyboard listener, animation, cursor)
	 */
	private cleanup(): void {
		// Stop animation
		if (this.intervalId) {
			clearInterval(this.intervalId);
			this.intervalId = null;
		}

		// Remove keyboard listener
		if (this.keyListener && process.stdin.isTTY) {
			process.stdin.off('data', this.keyListener);
			process.stdin.setRawMode(false);
			process.stdin.pause();
			this.keyListener = undefined;
		}

		// Clear display and show cursor
		if (!this.skipAnimation) {
			this.clearDisplay();
			this.output.write('\x1B[?25h');
		}
	}

	/**
	 * Get all captured output
	 */
	getOutput(): string[] {
		return [...this.outputLines];
	}

	/**
	 * Build progress bar string (pure function for testing)
	 *
	 * @param position - Current position of the "eye"
	 * @param width - Total width of the bar
	 * @param direction - Direction of movement (1 = right, -1 = left)
	 * @returns Progress bar string with ANSI colors
	 */
	buildProgressBar(position: number, width: number, direction: number): string {
		const gradient = ['█', '▓', '▒', '░'];
		const barEmpty = '·';
		const barLength = gradient.length;

		let bar = '';
		for (let i = 0; i < width; i++) {
			const offset = i - position;

			if (offset >= 0 && offset < barLength) {
				if (direction === 1) {
					// Moving right: gradient reversed so solid block is at the front (right side)
					// Result: ░▒▓█
					bar += gradient[barLength - 1 - offset];
				} else {
					// Moving left: gradient normal so solid block is at the front (left side)
					// Result: █▓▒░
					bar += gradient[offset];
				}
			} else {
				bar += barEmpty;
			}
		}
		return bar;
	}

	/**
	 * Format output lines for display (pure function for testing)
	 *
	 * @param lines - All output lines
	 * @param maxLines - Maximum lines to show
	 * @returns Formatted lines (truncated if needed)
	 */
	formatOutputLines(lines: string[], maxLines: number): string[] {
		const recentLines = lines.slice(-maxLines);
		const termWidth = this.output.columns || 80;
		const maxLen = termWidth - 4;

		return recentLines.map((line) => {
			const truncated =
				line.length > maxLen ? `${line.slice(0, maxLen - 3)}...` : line;
			return `  ${truncated}`;
		});
	}

	/**
	 * Strip ANSI codes from text (pure function)
	 */
	private stripAnsi(text: string): string {
		return text.replace(/\x1b\[[0-9;]*m/g, '');
	}

	/**
	 * Render the fuel-gauge (called by animation loop)
	 */
	private render(): void {
		// Only render when there's new output to show
		if (!this.hasNewOutput) {
			return;
		}

		// Calculate terminal width
		const termWidth = this.output.columns || 80;
		const barWidth = Math.max(termWidth - 4, 20); // Leave margins

		// Update bar position (Cylon effect)
		this.barPosition += this.barDirection;
		if (this.barPosition >= barWidth - 4) {
			this.barDirection = -1; // Move left
		} else if (this.barPosition <= 0) {
			this.barDirection = 1; // Move right
		}

		// Clear previous render and draw new frame
		this.clearDisplay();
		this.draw();

		// Reset flag after rendering
		this.hasNewOutput = false;
	}

	/**
	 * Draw the current frame
	 */
	private draw(): void {
		// Title
		this.output.write(colors.cyan(`▸ ${this.title}\n`));

		// Output preview lines
		const displayLines = this.formatOutputLines(
			this.outputLines,
			this.maxDisplayLines,
		);

		for (const line of displayLines) {
			this.output.write(colors.dim(line));
			this.output.write('\n');
		}

		// Pad with empty lines if we have fewer than maxDisplayLines
		const paddingLines = this.maxDisplayLines - displayLines.length;
		for (let i = 0; i < paddingLines; i++) {
			this.output.write('\n');
		}

		// Fuel-gauge bar with hint text
		const termWidth = this.output.columns || 80;
		const hintText = '(esc to bg; ^C to cancel)';
		const barWidth = Math.max(termWidth - 4 - hintText.length - 2, 20); // Leave room for hint
		const plainBar = this.buildProgressBar(this.barPosition, barWidth, this.barDirection);

		// Apply colors (cyan for gradient blocks, muted purple for empty dots)
		let coloredBar = '  ';
		for (let i = 0; i < plainBar.length; i++) {
			const char = plainBar[i];
			if (char === '·') {
				coloredBar += colors.mutedPurple('·');
			} else {
				// All gradient characters (█▓▒░) get cyan color
				coloredBar += colors.cyan(char);
			}
		}

		// Add hint text in muted purple
		coloredBar += `  ${colors.mutedPurple(hintText)}`;

		this.output.write(coloredBar);
		this.output.write('\n');
	}

	/**
	 * Clear the displayed lines (move cursor up and clear)
	 */
	private clearDisplay(): void {
		const totalLines = 1 + this.maxDisplayLines + 1; // title + output + bar
		for (let i = 0; i < totalLines; i++) {
			readline.moveCursor(this.output, 0, -1); // Move up
			readline.clearLine(this.output, 0); // Clear line
		}
		readline.cursorTo(this.output, 0); // Move to start of line
	}
}
