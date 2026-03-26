/**
 * Rich Zsh Completion Generator
 *
 * Generates a full zsh completion file from the command registry.
 * Produces native zsh completions with descriptions, flags, dynamic
 * database-backed argument completions, and nested command hierarchies.
 *
 * This is the ONLY source for zsh completions. The generated file
 * should never be hand-edited.
 */

import type { ArgDef, CommandDef, FlagDef } from './command-registry';

/**
 * Escape a string for use in zsh completion descriptions.
 * Colons and backslashes need escaping in _describe arrays.
 */
function escapeZshDescription(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/:/g, '\\:');
}

/**
 * Convert a command path to a zsh function name.
 * e.g., ["plugin", "config"] → "_conductor_plugin_config"
 */
function functionName(path: string[]): string {
  return `_conductor${path.length > 0 ? `_${path.join('_')}` : ''}`;
}

/**
 * Generate the _arguments line for flags
 */
function generateFlagArgs(flags: FlagDef[]): string[] {
  return flags.map((flag) => {
    const desc = escapeZshDescription(flag.description);
    if (flag.takesValue) {
      const hint = flag.valueHint ?? '';
      // If valueHint is a zsh completer function (starts with _), use directly
      // Otherwise treat as space-separated literal values
      if (hint.startsWith('_')) {
        return `'--${flag.name}[${desc}]:${flag.name}:${hint}'`;
      }
      if (hint) {
        return `'--${flag.name}[${desc}]:${flag.name}:(${hint})'`;
      }
      return `'--${flag.name}[${desc}]:${flag.name}:'`;
    }
    return `'--${flag.name}[${desc}]'`;
  });
}

/**
 * Get the zsh completion action for a dynamic completion source
 */
function completionAction(completion: string): string {
  switch (completion) {
    case 'plugin_ids':
      return '_conductor_plugin_ids';
    case 'service_ids':
      return '_conductor_service_ids';
    case 'machine_hostnames':
      return '_conductor_machine_hostnames';
    case 'capability_names':
      return '_conductor_capability_names';
    case 'config_keys':
      return '_conductor_config_keys';
    case 'system_config_keys':
      return '_conductor_system_config_keys';
    case 'system_secret_keys':
      return '_conductor_system_secret_keys';
    case 'files':
      return '_files';
    case 'directories':
      return '_files -/';
    default:
      return '';
  }
}

/**
 * Generate positional argument specs for _arguments
 */
function generatePositionalArgs(args: ArgDef[]): string[] {
  return args.map((arg, i) => {
    const pos = arg.variadic ? '*' : String(i + 1);
    const desc = escapeZshDescription(arg.description);
    if (arg.completion) {
      const action = completionAction(arg.completion);
      return `'${pos}:${desc}:${action}'`;
    }
    return `'${pos}:${desc}:'`;
  });
}

/**
 * Generate a leaf command's completion (args + flags, no subcommands)
 */
function generateLeafArgs(cmd: CommandDef): string {
  const parts: string[] = [];

  if (cmd.flags && cmd.flags.length > 0) {
    parts.push(...generateFlagArgs(cmd.flags));
  }

  if (cmd.args && cmd.args.length > 0) {
    parts.push(...generatePositionalArgs(cmd.args));
  }

  if (parts.length === 0) {
    return '          # No additional arguments';
  }

  if (parts.length === 1) {
    return `          _arguments ${parts[0]}`;
  }

  return `          _arguments \\\n            ${parts.join(' \\\n            ')}`;
}

/**
 * Generate a command function that has subcommands
 */
function generateCommandFunction(cmd: CommandDef, path: string[], lines: string[]): void {
  const fnName = functionName(path);
  const subcommands = cmd.subcommands ?? [];

  lines.push(`${fnName}() {`);
  lines.push('  local curcontext="$curcontext" state line');
  lines.push('  typeset -A opt_args');
  lines.push('');
  lines.push('  _arguments -C \\');
  lines.push(`    '1: :${fnName}_commands' \\`);
  lines.push("    '*::arg:->args'");
  lines.push('');
  lines.push('  case $state in');
  lines.push('    args)');
  lines.push('      case $line[1] in');

  for (const sub of subcommands) {
    if (sub.subcommands && sub.subcommands.length > 0) {
      // Sub has its own subcommands — dispatch to its function
      lines.push(`        ${sub.name})`);
      lines.push(`          ${functionName([...path, sub.name])}`);
      lines.push('          ;;');
    } else {
      // Leaf subcommand
      lines.push(`        ${sub.name})`);
      lines.push(generateLeafArgs(sub));
      lines.push('          ;;');
    }
  }

  lines.push('      esac');
  lines.push('      ;;');
  lines.push('  esac');
  lines.push('}');
  lines.push('');

  // Generate the _commands list function
  lines.push(`${fnName}_commands() {`);
  lines.push('  local commands=(');
  for (const sub of subcommands) {
    lines.push(`    '${sub.name}:${escapeZshDescription(sub.description)}'`);
  }
  lines.push('  )');
  lines.push("  _describe 'command' commands");
  lines.push('}');
  lines.push('');

  // Recurse into subcommands that have their own subcommands
  for (const sub of subcommands) {
    if (sub.subcommands && sub.subcommands.length > 0) {
      generateCommandFunction(sub, [...path, sub.name], lines);
    }
  }
}

/**
 * Collect all dynamic completion sources used across the command tree
 */
function collectCompletionSources(commands: CommandDef[]): Set<string> {
  const sources = new Set<string>();

  function walk(cmd: CommandDef): void {
    if (cmd.args) {
      for (const arg of cmd.args) {
        if (arg.completion && !['files', 'directories'].includes(arg.completion)) {
          sources.add(arg.completion);
        }
      }
    }
    if (cmd.subcommands) {
      for (const sub of cmd.subcommands) {
        walk(sub);
      }
    }
  }

  for (const cmd of commands) {
    walk(cmd);
  }

  return sources;
}

/**
 * Generate the dynamic completion helper functions
 */
function generateDynamicCompletions(sources: Set<string>): string[] {
  const lines: string[] = [];

  if (sources.has('plugin_ids')) {
    lines.push(`# Dynamic completions - plugin IDs
_conductor_plugin_ids() {
  local -a plugin_ids
  local db_path="\${CONDUCTOR_DB_PATH:-$HOME/Library/Application Support/conductor/conductor.db}"

  if [[ -f "$db_path" ]] && command -v sqlite3 >/dev/null 2>&1; then
    plugin_ids=(\${(f)"$(sqlite3 "$db_path" "SELECT id FROM plugins;" 2>/dev/null)"})
    if [[ \${#plugin_ids[@]} -gt 0 ]]; then
      _describe 'plugin id' plugin_ids
      return
    fi
  fi

  _message 'plugin-id'
}
`);
  }

  if (sources.has('service_ids')) {
    lines.push(`# Dynamic completions - service IDs
_conductor_service_ids() {
  local -a service_ids
  local db_path="\${CONDUCTOR_DB_PATH:-$HOME/Library/Application Support/conductor/conductor.db}"

  if [[ -f "$db_path" ]] && command -v sqlite3 >/dev/null 2>&1; then
    while IFS='|' read -r id name; do
      service_ids+=("$id:$name")
    done < <(sqlite3 "$db_path" "SELECT service_id, name FROM container_services;" 2>/dev/null)
    if [[ \${#service_ids[@]} -gt 0 ]]; then
      _describe 'service id' service_ids
      return
    fi
  fi

  _message 'service-id'
}
`);
  }

  if (sources.has('machine_hostnames')) {
    lines.push(`# Dynamic completions - machine hostnames
_conductor_machine_hostnames() {
  local -a hostnames
  local db_path="\${CONDUCTOR_DB_PATH:-$HOME/Library/Application Support/conductor/conductor.db}"

  if [[ -f "$db_path" ]] && command -v sqlite3 >/dev/null 2>&1; then
    hostnames=(\${(f)"$(sqlite3 "$db_path" "SELECT hostname FROM machines;" 2>/dev/null)"})
    if [[ \${#hostnames[@]} -gt 0 ]]; then
      _describe 'hostname' hostnames
      return
    fi
  fi

  _message 'hostname'
}
`);
  }

  if (sources.has('capability_names')) {
    lines.push(`# Dynamic completions - capability names
_conductor_capability_names() {
  local -a capability_names
  local db_path="\${CONDUCTOR_DB_PATH:-$HOME/Library/Application Support/conductor/conductor.db}"

  if [[ -f "$db_path" ]] && command -v sqlite3 >/dev/null 2>&1; then
    while IFS='|' read -r name plugin_id; do
      capability_names+=("$name:provided by $plugin_id")
    done < <(sqlite3 "$db_path" "SELECT capability_name, plugin_id FROM capabilities;" 2>/dev/null)
    if [[ \${#capability_names[@]} -gt 0 ]]; then
      _describe 'capability name' capability_names
      return
    fi
  fi

  _message 'capability-name'
}
`);
  }

  if (sources.has('config_keys')) {
    lines.push(`# Dynamic completions - plugin config keys (from manifest)
_conductor_config_keys() {
  local plugin_id=$line[1]
  local db_path="\${CONDUCTOR_DB_PATH:-$HOME/Library/Application Support/conductor/conductor.db}"

  if [[ -n "$plugin_id" ]] && [[ -f "$db_path" ]] && command -v sqlite3 >/dev/null 2>&1 && command -v jq >/dev/null 2>&1; then
    local manifest_json=$(sqlite3 "$db_path" "SELECT manifest_data FROM plugins WHERE id = '$plugin_id';" 2>/dev/null)
    if [[ -n "$manifest_json" ]]; then
      local -a config_keys
      while IFS='|' read -r key desc required; do
        local desc_text="$desc"
        if [[ "$required" == "true" ]]; then
          desc_text="$desc (required)"
        fi
        config_keys+=("$key:$desc_text")
      done < <(echo "$manifest_json" | jq -r '.variables.declares[]? | "\\(.name)|\\(.description // "No description")|\\(.required // false)"' 2>/dev/null)
      if [[ \${#config_keys[@]} -gt 0 ]]; then
        _describe 'config key' config_keys
        return 0
      fi
    fi
  fi

  _message 'config-key'
}
`);
  }

  if (sources.has('system_config_keys')) {
    lines.push(`# Dynamic completions - system config keys
_conductor_system_config_keys() {
  local config_keys=(
    'proxmox.api_url:Proxmox API URL'
    'proxmox.default_target_node:Default Proxmox node'
    'proxmox.lxc_template:LXC container template'
    'network.bridge:Network bridge name'
    'network.dmz.subnet:DMZ subnet'
    'network.dmz.vlan:DMZ VLAN ID'
    'network.dmz.gateway:DMZ gateway IP'
    'network.app.subnet:App subnet'
    'network.app.vlan:App VLAN ID'
    'network.app.gateway:App gateway IP'
    'network.secure.subnet:Secure subnet'
    'network.secure.vlan:Secure VLAN ID'
    'network.secure.gateway:Secure gateway IP'
    'network.internal.subnet:Internal subnet'
    'network.internal.gateway:Internal gateway IP'
    'dns.primary:Primary DNS server'
    'dns.fallback:Fallback DNS servers'
    'routing.internal_gateway:Internal gateway IP'
    'ssh.public_key:SSH public key'
    'primary_domain:Primary domain name'
    'admin.email:Administrator email'
  )
  _describe 'config key' config_keys
}
`);
  }

  if (sources.has('system_secret_keys')) {
    lines.push(`# Dynamic completions - system secret keys
_conductor_system_secret_keys() {
  local secret_keys=(
    'proxmox.root_password:Proxmox root password'
  )
  _describe 'secret key' secret_keys
}
`);
  }

  return lines;
}

/**
 * Generate the complete rich zsh completion script
 *
 * @param commands - Command tree from the registry
 * @returns Complete zsh completion script as a string
 */
export function generateRichZshCompletion(commands: CommandDef[]): string {
  const lines: string[] = [];

  // Header
  lines.push('#compdef conductor');
  lines.push('');
  lines.push('# Auto-generated by: conductor completion zsh');
  lines.push('# Do not edit manually. Regenerate with:');
  lines.push('#   conductor completion zsh > ~/.zsh/completions/_conductor');
  lines.push('');

  // Main _conductor function
  lines.push('_conductor() {');
  lines.push('  local curcontext="$curcontext" state line');
  lines.push('  typeset -A opt_args');
  lines.push('');
  lines.push('  _arguments -C \\');
  lines.push("    '1: :_conductor_commands' \\");
  lines.push("    '*::arg:->args'");
  lines.push('');
  lines.push('  case $state in');
  lines.push('    args)');
  lines.push('      case $line[1] in');

  for (const cmd of commands) {
    if (cmd.subcommands && cmd.subcommands.length > 0) {
      lines.push(`        ${cmd.name})`);
      lines.push(`          _conductor_${cmd.name}`);
      lines.push('          ;;');
    } else if (cmd.args || cmd.flags) {
      lines.push(`        ${cmd.name})`);
      lines.push(generateLeafArgs(cmd));
      lines.push('          ;;');
    } else {
      lines.push(`        ${cmd.name})`);
      lines.push('          # No additional arguments');
      lines.push('          ;;');
    }
  }

  lines.push('      esac');
  lines.push('      ;;');
  lines.push('  esac');
  lines.push('}');
  lines.push('');

  // Top-level commands list
  lines.push('_conductor_commands() {');
  lines.push('  local commands=(');
  for (const cmd of commands) {
    lines.push(`    '${cmd.name}:${escapeZshDescription(cmd.description)}'`);
  }
  lines.push('  )');
  lines.push("  _describe 'command' commands");
  lines.push('}');
  lines.push('');

  // Generate functions for each command with subcommands
  for (const cmd of commands) {
    if (cmd.subcommands && cmd.subcommands.length > 0) {
      generateCommandFunction(cmd, [cmd.name], lines);
    }
  }

  // Generate dynamic completion helpers
  const sources = collectCompletionSources(commands);
  const dynamicLines = generateDynamicCompletions(sources);
  lines.push(...dynamicLines);

  // Footer
  lines.push('_conductor "$@"');
  lines.push('');

  return lines.join('\n');
}
