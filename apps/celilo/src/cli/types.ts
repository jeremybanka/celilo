/**
 * CLI types
 */

/**
 * Parsed command-line arguments
 */
export interface ParsedCommand {
  command: string;
  subcommand?: string;
  args: string[];
  flags: Record<string, string | boolean>;
}

/**
 * Command result
 */
export interface CommandSuccess {
  success: true;
  message: string;
  data?: unknown;
  /**
   * When true, the CLI writes `message` directly to stdout (no clack formatting).
   * Use for commands designed to be consumed by scripts (e.g. `module secret get`).
   */
  rawOutput?: boolean;
}

export interface CommandError {
  success: false;
  error: string;
  details?: unknown;
}

export type CommandResult = CommandSuccess | CommandError;

/**
 * Command handler function
 */
export type CommandHandler = (
  args: string[],
  flags: Record<string, string | boolean>,
) => Promise<CommandResult>;
