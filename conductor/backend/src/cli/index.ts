/**
 * CLI Entry Point
 *
 * Orchestration function (Rule 10.1) - routes commands to handlers
 */

import { handlePluginConfigGet, handlePluginConfigSet } from './commands/plugin-config';
import { handlePluginGenerate } from './commands/plugin-generate';
import { handlePluginImport } from './commands/plugin-import';
import { handlePluginList } from './commands/plugin-list';
import { handleSecretSet } from './commands/secret-set';
import { parseArguments } from './parser';
import type { CommandResult } from './types';

/**
 * Display help message
 */
function displayHelp(): CommandResult {
  const helpText = `
Conductor - Home Lab Orchestration System
Phase 0: CLI Interface

Usage:
  conductor <command> [subcommand] [args...] [options]

Commands:
  plugin import <path>                 Import a plugin from directory
    Options:
      --target <path>                  Target base directory (default: /tmp/conductor/plugins)

  plugin list                          List all installed plugins

  plugin config set <id> <key> <value> Set plugin configuration value
  plugin config get <id> [key]         Get plugin configuration value(s)

  plugin generate <id>                 Generate templates for plugin
    Options:
      --output <path>                  Output directory (default: <plugin>/generated)

  secret set <id> <name> <value>       Set encrypted secret for plugin

  help                                 Show this help message

Examples:
  conductor plugin import ./plugins/homebridge
  conductor plugin list
  conductor plugin config set homebridge hostname myhost
  conductor plugin config get homebridge
  conductor plugin generate homebridge --output ./output
  conductor secret set homebridge api_key mykey123
`;

  return {
    success: true,
    message: helpText.trim(),
  };
}

/**
 * Route command to appropriate handler
 *
 * @param argv - Command-line arguments
 * @returns Command result
 */
export async function runCli(argv: string[]): Promise<CommandResult> {
  const parsed = parseArguments(argv);

  // Handle help
  if (parsed.command === 'help') {
    return displayHelp();
  }

  // Route commands
  if (parsed.command === 'plugin') {
    if (!parsed.subcommand) {
      return {
        success: false,
        error: 'Plugin subcommand required\n\nRun "conductor help" for usage',
      };
    }

    switch (parsed.subcommand) {
      case 'import':
        return handlePluginImport(parsed.args, parsed.flags);
      case 'list':
        return handlePluginList();
      case 'config': {
        // Config requires additional subcommand (set/get)
        const configSubcommand = parsed.args[0];
        if (!configSubcommand) {
          return {
            success: false,
            error: 'Config action required (set or get)\n\nRun "conductor help" for usage',
          };
        }
        const configArgs = parsed.args.slice(1);
        if (configSubcommand === 'set') {
          return handlePluginConfigSet(configArgs);
        }
        if (configSubcommand === 'get') {
          return handlePluginConfigGet(configArgs);
        }
        return {
          success: false,
          error: `Unknown config action: ${configSubcommand}`,
        };
      }
      case 'generate':
        return handlePluginGenerate(parsed.args, parsed.flags);
      default:
        return {
          success: false,
          error: `Unknown plugin subcommand: ${parsed.subcommand}\n\nRun "conductor help" for usage`,
        };
    }
  }

  if (parsed.command === 'secret') {
    if (!parsed.subcommand) {
      return {
        success: false,
        error: 'Secret subcommand required\n\nRun "conductor help" for usage',
      };
    }

    if (parsed.subcommand === 'set') {
      return handleSecretSet(parsed.args);
    }

    return {
      success: false,
      error: `Unknown secret subcommand: ${parsed.subcommand}\n\nRun "conductor help" for usage`,
    };
  }

  return {
    success: false,
    error: `Unknown command: ${parsed.command}\n\nRun "conductor help" for usage`,
  };
}

/**
 * Main CLI entry point
 *
 * Executes CLI and handles output/exit codes
 */
export async function main(): Promise<void> {
  try {
    const result = await runCli(process.argv);

    if (result.success) {
      console.log(result.message);
      process.exit(0);
    }

    console.error(`Error: ${result.error}`);
    if (result.details) {
      console.error('Details:', result.details);
    }
    process.exit(1);
  } catch (error) {
    console.error('Fatal error:', error);
    process.exit(1);
  }
}
