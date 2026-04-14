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
