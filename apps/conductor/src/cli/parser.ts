/**
 * Command-line argument parser
 *
 * Policy functions (Rule 10.1) - parsing and validation only
 */

import type { ParsedCommand } from './types';

/**
 * Parse command-line arguments
 *
 * Expected format:
 *   conductor <command> [subcommand] [args...] [--flags]
 *
 * Examples:
 *   conductor module import ./path/to/module
 *   conductor module list
 *   conductor module config set homebridge hostname myhost
 *   conductor module generate homebridge
 *   conductor secret set homebridge api_key mykey123
 *
 * @param argv - Process argv array (usually process.argv)
 * @returns Parsed command structure
 */
export function parseArguments(argv: string[]): ParsedCommand {
  // Skip node/bun executable and script name (first 2 args)
  const args = argv.slice(2);

  if (args.length === 0) {
    return {
      command: 'help',
      args: [],
      flags: {},
    };
  }

  // Handle --help or -h as first argument
  const firstArg = args[0];
  if (firstArg === '--help' || firstArg === '-h') {
    return {
      command: 'help',
      args: [],
      flags: { help: true },
    };
  }

  // Handle --get-completions as special flag (for shell completion)
  if (firstArg === '--get-completions') {
    return {
      command: 'completion',
      args: args.slice(1),
      flags: { 'get-completions': true },
    };
  }

  const command = firstArg ?? 'help';
  const remaining = args.slice(1);

  // Check if second argument is a subcommand (not a flag)
  const hasSubcommand = remaining.length > 0 && !remaining[0]?.startsWith('-');
  const subcommand = hasSubcommand ? remaining[0] : undefined;
  const restArgs = hasSubcommand ? remaining.slice(1) : remaining;

  // Parse flags and arguments
  const parsedArgs: string[] = [];
  const flags: Record<string, string | boolean> = {};

  for (let i = 0; i < restArgs.length; i++) {
    const arg = restArgs[i];
    if (!arg) continue;

    if (arg.startsWith('--')) {
      // Long flag (--help, --output, etc.)
      const flagName = arg.slice(2);
      const nextArg = restArgs[i + 1];

      // Check if next arg is a value (not another flag, not a key=value pair)
      if (nextArg && !nextArg.startsWith('-') && !nextArg.includes('=')) {
        flags[flagName] = nextArg;
        i++; // Skip next arg
      } else {
        flags[flagName] = true;
      }
    } else if (arg.startsWith('-') && arg.length > 1) {
      // Short flag (-h, -v, etc.)
      const flagName = arg.slice(1);
      flags[flagName] = true;
    } else {
      // Positional argument
      parsedArgs.push(arg);
    }
  }

  return {
    command,
    subcommand,
    args: parsedArgs,
    flags,
  };
}

/**
 * Validate that required positional arguments are provided
 *
 * @param args - Parsed arguments
 * @param required - Number of required arguments
 * @returns Error message or null if valid
 */
export function validateRequiredArgs(args: string[], required: number): string | null {
  if (args.length < required) {
    return `Missing required arguments. Expected ${required}, got ${args.length}`;
  }
  return null;
}

/**
 * Get argument by index with type-safe access
 *
 * @param args - Arguments array
 * @param index - Index to access
 * @returns Argument value or undefined
 */
export function getArg(args: string[], index: number): string | undefined {
  return args[index];
}

/**
 * Get flag value with default
 *
 * @param flags - Flags object
 * @param name - Flag name
 * @param defaultValue - Default value if flag not present
 * @returns Flag value or default
 */
export function getFlag(
  flags: Record<string, string | boolean>,
  name: string,
  defaultValue = '',
): string {
  const value = flags[name];
  if (typeof value === 'string') {
    return value;
  }
  return defaultValue;
}

/**
 * Check if boolean flag is set
 *
 * @param flags - Flags object
 * @param name - Flag name
 * @returns True if flag is set
 */
export function hasFlag(flags: Record<string, string | boolean>, name: string): boolean {
  return flags[name] === true;
}
