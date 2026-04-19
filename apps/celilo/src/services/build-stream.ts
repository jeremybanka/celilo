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
  stdin?: string;
  onOutput?: (line: string) => void;
  /** Transform each output line before display. Return null to suppress. Raw output is always captured for logs. */
  filterOutput?: (line: string) => string | null;
  title?: string; // Custom title for progress indicator (defaults to "Building module")
  noInteractive?: boolean; // Skip animation, stream output directly
}

export interface BuildStreamResult {
  success: boolean;
  exitCode: number;
  output: string;
  error?: string;
  backgrounded?: boolean; // True if user pressed ESC to background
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
  const {
    command,
    args,
    cwd,
    env,
    stdin,
    onOutput,
    filterOutput,
    title = 'Building module',
    noInteractive,
  } = options;

  return new Promise((resolve) => {
    const outputLines: string[] = [];
    const errorLines: string[] = [];
    let backgrounded = false;

    // Skip animation in tests/non-TTY or when --no-interactive
    const skipAnimation = !process.stdout.isTTY || !!noInteractive;

    // Start fuel-gauge progress indicator
    const gauge = new FuelGauge(title, {
      skipAnimation, // Skip animation in tests/non-TTY/no-interactive
      onBackground: () => {
        // User pressed ESC - return control immediately
        backgrounded = true;
        // Clean up signal handler when backgrounding
        process.off('SIGINT', sigintHandler);
        resolve({
          success: true,
          exitCode: 0,
          output: '',
          backgrounded: true,
        });
      },
    });
    gauge.start();

    // Spawn child process
    // Use shell: true to support script wrappers (e.g., tfenv's terraform script)
    const child = spawn(command, args, {
      cwd,
      env: { ...process.env, ...env },
      stdio: [stdin ? 'pipe' : 'ignore', 'pipe', 'pipe'],
      shell: true,
    });

    // Forward SIGINT (Ctrl+C) to child process
    const sigintHandler = () => {
      if (child && !child.killed) {
        child.kill('SIGINT');
      }
    };
    process.on('SIGINT', sigintHandler);

    // Pass stdin data if provided
    if (stdin && child.stdin) {
      child.stdin.write(stdin);
      child.stdin.end();
    }

    // Capture stdout - feed to fuel-gauge for display
    if (child.stdout) {
      child.stdout.on('data', (data) => {
        if (backgrounded) return; // Don't process output after backgrounding

        const text = data.toString();
        outputLines.push(text); // always capture raw for log

        const lines = text.split('\n');
        for (const line of lines) {
          if (!line.trim()) continue;
          const display = filterOutput ? filterOutput(line) : line;
          if (display === null) continue;

          if (skipAnimation) {
            process.stdout.write(`${display}\n`);
          }
          gauge.addOutput(display);
        }

        if (onOutput) {
          onOutput(text);
        }
      });
    }

    // Capture stderr - also feed to fuel-gauge
    if (child.stderr) {
      child.stderr.on('data', (data) => {
        if (backgrounded) return; // Don't process output after backgrounding

        const text = data.toString();
        errorLines.push(text);

        // In non-interactive mode, stream directly to stderr
        if (skipAnimation) {
          process.stderr.write(text);
        }

        // Show stderr in fuel-gauge too
        const lines = text.split('\n').filter((l: string) => l.trim());
        for (const line of lines) {
          gauge.addOutput(line);
        }

        if (onOutput) {
          onOutput(text);
        }
      });
    }

    // Handle completion
    child.on('close', (exitCode: number | null) => {
      if (backgrounded) return; // Already resolved when backgrounded

      // Clean up signal handler
      process.off('SIGINT', sigintHandler);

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
        // Error: show full output for debugging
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
      if (backgrounded) return; // Already resolved when backgrounded

      // Clean up signal handler
      process.off('SIGINT', sigintHandler);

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
