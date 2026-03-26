/**
 * CLI Entry Point
 *
 * Orchestration function (Rule 10.1) - routes commands to handlers
 */

import * as p from '@clack/prompts';
import { CLIServerRequestSchema, parseJsonWithValidation } from '../validation/schemas';
import { handleCapabilityInfo } from './commands/capability-info';
import { handleCapabilityList } from './commands/capability-list';
import { handleCompletion } from './commands/completion';
import { handleHookRun } from './commands/hook-run';
import {
  handleIpamIpListReservations,
  handleIpamIpReserve,
  handleIpamIpUnreserve,
  handleIpamListAllocations,
  handleIpamShow,
  handleIpamVmidListReservations,
  handleIpamVmidReserve,
  handleIpamVmidUnreserve,
} from './commands/ipam';
import { handleMachineAdd } from './commands/machine-add';
import { handleMachineList } from './commands/machine-list';
import { handleMachineRemove } from './commands/machine-remove';
import { handleMachineStatus } from './commands/machine-status';
import { handlePackage } from './commands/package';
import { pluginAudit } from './commands/plugin-audit';
import { handlePluginBuild } from './commands/plugin-build';
import { handlePluginConfigGet, handlePluginConfigSet } from './commands/plugin-config';
import { handlePluginDeploy } from './commands/plugin-deploy';
import { handlePluginGenerate } from './commands/plugin-generate';
import { handlePluginHealth } from './commands/plugin-health';
import { handlePluginImport } from './commands/plugin-import';
import { handlePluginList } from './commands/plugin-list';
import { handlePluginRemove } from './commands/plugin-remove';
import { handlePluginShowConfig, handlePluginShowZone } from './commands/plugin-show';
import { handlePluginStatus } from './commands/plugin-status';
import { handlePluginUpgrade } from './commands/plugin-upgrade';
import { handleSecretList } from './commands/secret-list';
import { handleSecretSet } from './commands/secret-set';
import { handleServiceAddDigitalOcean } from './commands/service-add-digitalocean';
import { handleServiceAddProxmox } from './commands/service-add-proxmox';
import { handleServiceConfigGet } from './commands/service-config-get';
import { handleServiceConfigSet } from './commands/service-config-set';
import { handleServiceList } from './commands/service-list';
import { handleServiceRemove } from './commands/service-remove';
import { handleServiceVerify } from './commands/service-verify';
import { handleStatus } from './commands/status';
import { handleSystemConfigGet, handleSystemConfigSet } from './commands/system-config';
import { handleSystemInit } from './commands/system-init';
import { handleSystemSecretGet } from './commands/system-secret-get';
import { handleSystemSecretSet } from './commands/system-secret-set';
import { handleSystemVaultPassword } from './commands/system-vault-password';
import { getCompletions } from './completion';
import { parseArguments } from './parser';
import type { CommandResult } from './types';

/**
 * Display general help message
 */
function displayHelp(): CommandResult {
  const helpText = `
Conductor - Home Lab Orchestration System

Usage:
  conductor <command> [subcommand] [args...] [options]

Commands:
  capability               View registered plugin capabilities
  package                  Create distributable .netapp packages from plugin source
  plugin                   Manage plugins (import, list, configure, build, generate)
  secret                   Manage encrypted secrets
  service                  Manage container services (Proxmox, Digital Ocean)
  machine                  Manage machine pool (bring-your-own-hardware)
  system                   Manage system configuration
  ipam                     Manage IP address and VMID allocations and reservations
  completion               Generate shell completion scripts (bash/zsh)

  help, --help, -h         Show this help message

For command-specific help:
  conductor package --help
  conductor plugin --help
  conductor secret --help
  conductor service --help
  conductor machine --help
  conductor system --help
  conductor ipam --help

Enable tab completion:
  # Bash
  conductor completion bash >> ~/.bashrc && source ~/.bashrc
  # Zsh
  conductor completion zsh >> ~/.zshrc && source ~/.zshrc

Examples:
  conductor package ./plugins/homebridge
  conductor plugin import ./plugins/homebridge
  conductor plugin list
  conductor plugin build caddy
  conductor secret set homebridge api_key mykey123
  conductor system config set dns.primary 192.168.0.1
  conductor system vault-password
`;

  return {
    success: true,
    message: helpText.trim(),
  };
}

/**
 * Display package command help
 */
function displayPackageHelp(): CommandResult {
  const helpText = `
Conductor - Plugin Packaging

Usage:
  conductor package <source-directory> [options]

Description:
  Creates a distributable .netapp package from a plugin source directory.
  The package includes checksums and a signature for integrity verification.

Options:
  --output <path>    Output path for the package (default: <source-dir>/<plugin-id>.netapp)

Examples:
  conductor package ./plugins/homebridge
  conductor package ./my-plugin --output /tmp/test.netapp
  conductor package ../custom-plugin

Related Commands:
  conductor plugin import <package.netapp>    Import a packaged plugin
  conductor plugin audit <plugin-id>          Verify package integrity
`;

  return {
    success: true,
    message: helpText.trim(),
  };
}

/**
 * Display capability command help
 */
function displayCapabilityHelp(): CommandResult {
  const helpText = `
Conductor - Capability Management

Usage:
  conductor capability <subcommand> [args...]

Subcommands:
  list                    List all registered capabilities
  info <name>             Show detailed capability information

Description:
  Capabilities are cross-plugin data contracts. A plugin can "provide" a capability
  (e.g., dns_registrar) and other plugins can "require" it to access shared data
  and secrets.

  Capabilities are automatically registered when importing plugins that declare
  "provides.capabilities" in their manifest.

Examples:
  conductor capability list
  conductor capability info dns_registrar
  conductor capability info dns_external
`;

  return {
    success: true,
    message: helpText.trim(),
  };
}

/**
 * Display plugin command help
 */
function displayPluginHelp(): CommandResult {
  const helpText = `
Conductor - Plugin Management

Usage:
  conductor plugin <subcommand> [args...] [options]

Subcommands:
  import <path>                        Import a plugin from directory or .netapp file
    Options:
      --target <path>                  Target base directory (default: platform-specific)
      --auto-generate-secrets          Auto-generate all secrets without prompting

  list                                 List all installed plugins

  remove <id>                          Remove a plugin and all its data

  audit <id>                           Verify plugin integrity (checksums)

  config set <id> <key> <value>        Set plugin configuration value
  config get <id> [key]                Get plugin configuration value(s)

  show-config <id>                     Show all config including auto-derived values
  show-zone <id>                       Show plugin's network zone and config

  build <plugin-id>                    Execute build scripts (Nix + Ansible)

  generate <id>                        Generate infrastructure code for plugin
    Options:
      --output <path>                  Output directory (default: <plugin>/generated)

  deploy <plugin-id>                   Deploy plugin to infrastructure (auto-generates/builds if needed)
    Options:
      --debug                            Run hooks with visible browser (Playwright)
      --no-interactive                   Fail instead of prompting for missing config

  health [plugin-id]                    Run health checks (transitions to VERIFIED on success)
    Options:
      --json                             Machine-readable JSON output
      --debug                            Show detailed check output

  upgrade <path> [path...]              Update plugin code while preserving state (configs, secrets, infra)

Examples:
  conductor plugin import ./plugins/homebridge
  conductor plugin import homebridge.netapp
  conductor plugin import /abs/path/to/plugin --target /custom/location
  conductor plugin list
  conductor plugin remove homebridge
  conductor plugin audit homebridge
  conductor plugin config set homebridge hostname myhost
  conductor plugin config set homebridge container_ip "192.168.0.110/24"
  conductor plugin config get homebridge
  conductor plugin config get homebridge hostname
  conductor plugin show-config homebridge
  conductor plugin show-zone homebridge
  conductor plugin build caddy
  conductor plugin generate homebridge
  conductor plugin generate homebridge --output /custom/output
  conductor plugin deploy homebridge
  conductor plugin deploy caddy
`;

  return {
    success: true,
    message: helpText.trim(),
  };
}

/**
 * Display secret command help
 */
function displaySecretHelp(): CommandResult {
  const helpText = `
Conductor - Secret Management

Usage:
  conductor secret <subcommand> [args...]

Subcommands:
  list <plugin-id>                     List all secrets for a plugin (shows which are configured)
  set <plugin-id> <name> <value>       Set an encrypted secret for a plugin

Description:
  Secrets are encrypted with AES-256-GCM and stored securely in the database.
  When generating Ansible configurations, secrets are written to an Ansible Vault
  encrypted file (secrets.yml) and referenced in templates via Jinja2 variables.

  Secrets are never written as plaintext to generated files.

Examples:
  conductor secret list homebridge
  conductor secret set homebridge api_key "your_api_key_here"
  conductor secret set homebridge db_password "secure_password"
  conductor secret set dns cloudflare_token "cf_token_12345"

Security:
  - Secrets are encrypted in the database (AES-256-GCM)
  - Master key stored in platform-specific location (override with $CONDUCTOR_MASTER_KEY_PATH)
  - Ansible secrets encrypted with ansible-vault
  - Vault password derived from master key

Related Commands:
  conductor system vault-password      Get Ansible Vault password
`;

  return {
    success: true,
    message: helpText.trim(),
  };
}

/**
 * Display service command help
 */
function displayServiceHelp(): CommandResult {
  const helpText = `
Conductor - Container Service Management

Usage:
  conductor service <subcommand> [args...] [options]

Subcommands:
  add proxmox           Configure a Proxmox container service
  add digitalocean      Configure a Digital Ocean VPS service
  list                  List all configured container services
    Options:
      --zone <zone>     Filter by network zone
  verify <service-id>   Re-verify a container service connection
  remove <id>           Remove a container service
    Options:
      --force           Skip confirmation prompts
  config get <service-id> [key]       Get service configuration
  config set <service-id> <key> <value>  Set service configuration

Description:
  Container services are API-driven infrastructure providers that can automatically
  provision containers/VMs for plugins. Conductor prefers container services over
  manually-added machines when selecting infrastructure during plugin generation.

  Supported providers:
    - Proxmox: LXC containers on home lab hardware
    - Digital Ocean: Cloud VPS instances

Examples:
  # Add container services
  conductor service add proxmox
  conductor service add digitalocean

  # List all services
  conductor service list

  # List services for specific zone
  conductor service list --zone dmz

  # Verify a service connection
  conductor service verify proxmox-home-lab

  # Get service configuration
  conductor service config get proxmox-home-lab
  conductor service config get proxmox-home-lab name
  conductor service config get proxmox-home-lab zones

  # Set service configuration
  conductor service config set proxmox-home-lab name "New Service Name"
  conductor service config set proxmox-home-lab zones '["dmz", "app"]'
  conductor service config set proxmox-home-lab providerConfig '{"storage": "local-lvm"}'

  # Remove service
  conductor service remove <service-id>
  conductor service remove <service-id> --force

Related Commands:
  conductor plugin generate <plugin-id>    Generate infrastructure code (uses services)
  conductor plugin deploy <plugin-id>      Deploy plugin to infrastructure
`;

  return {
    success: true,
    message: helpText.trim(),
  };
}

/**
 * Display machine command help
 */
function displayMachineHelp(): CommandResult {
  const helpText = `
Conductor - Machine Pool Management

Usage:
  conductor machine <subcommand> [args...] [options]

Subcommands:
  add                   Add a machine to the pool with auto-detection
    Interactive mode (prompts for input):
      conductor machine add

    Non-interactive mode:
      conductor machine add --ip <ip> --ssh-user <user> --ssh-key-file <path>
    Options:
      --ip <ip>              Machine IP address
      --ssh-user <user>      SSH username (default: root)
      --ssh-key-file <path>  Path to SSH private key

  list                  List all machines in the pool
    Options:
      --zone <zone>        Filter by network zone

  status <hostname>     Show detailed machine status with live connectivity

  remove <hostname>     Remove a machine from the pool
    Options:
      --force              Skip confirmation prompts

Description:
  The machine pool contains bring-your-own-hardware: existing machines like
  Raspberry Pis, VPS instances, or bare metal servers that you manually add
  to Conductor.

  When adding a machine, Conductor automatically:
    - Tests SSH connectivity
    - Detects hostname, CPU, memory, disk
    - Detects network zone from IP address
    - Encrypts and stores SSH key for Ansible deployments

  Conductor prefers container services over machine pool when selecting
  infrastructure during plugin generation.

Examples:
  # Add machine interactively
  conductor machine add

  # Add machine non-interactively
  conductor machine add --ip 192.168.1.100 --ssh-user ubuntu --ssh-key-file ~/.ssh/id_ed25519

  # List all machines
  conductor machine list

  # List machines in specific zone
  conductor machine list --zone dmz

  # Show machine status
  conductor machine status pi-01

  # Remove machine
  conductor machine remove pi-01
  conductor machine remove pi-01 --force

Related Commands:
  conductor service list              List container services
  conductor plugin generate <id>      Generate infrastructure code (selects infrastructure)
`;

  return {
    success: true,
    message: helpText.trim(),
  };
}

/**
 * Display IPAM command help
 */
function displayIpamHelp(): CommandResult {
  const helpText = `
Conductor - IPAM (IP Address Management)

Usage:
  conductor ipam <resource> <action> [args...] [options]

Resources:
  vmid          Manage VMID reservations and allocations
  ip            Manage IP address reservations
  list-allocations    List all IPAM allocations (VMIDs and IPs)

VMID Commands:
  conductor ipam vmid reserve <vmid-or-range> --reason <reason>
  conductor ipam vmid unreserve <vmid-or-range>
  conductor ipam vmid list-reservations

IP Commands:
  conductor ipam ip reserve <ip-range> --zone <zone> --reason <reason>
  conductor ipam ip unreserve <ip-or-range> --zone <zone>
  conductor ipam ip list-reservations

Description:
  IPAM automatically allocates VMIDs and IP addresses during plugin generation.
  Reservations prevent automatic allocation of specific VMIDs or IPs.

  VMIDs start at 2100 and increment sequentially.
  IPs are allocated from zone subnets (network.{zone}.subnet).

Examples:
  # Reserve VMID for existing VM
  conductor ipam vmid reserve 2100 --reason "Existing Proxmox VM"
  conductor ipam vmid reserve 2100-2110 --reason "Reserved range"

  # Reserve infrastructure IPs
  conductor ipam ip reserve 10.0.10.1-10.0.10.9 --zone dmz --reason "Infrastructure"
  conductor ipam ip reserve 192.168.0.1 --zone home --reason "Gateway"

  # List allocations and reservations
  conductor ipam list-allocations
  conductor ipam vmid list-reservations
  conductor ipam ip list-reservations

  # Remove reservations
  conductor ipam vmid unreserve 2100
  conductor ipam ip unreserve 10.0.10.1 --zone dmz
`;

  return {
    success: true,
    message: helpText.trim(),
  };
}

/**
 * Display system command help
 */
function displaySystemHelp(): CommandResult {
  const helpText = `
Conductor - System Configuration

Usage:
  conductor system <subcommand> [args...]

Subcommands:
  init [--accept-defaults]             Initialize system with guided setup or defaults

  config set <key> <value>             Set system-wide configuration value
  config get [key]                     Get system configuration value(s)

  secret set <key> <value>             Set encrypted system-level secret
  secret get [key]                     Get decrypted system secret value(s)

  vault-password                       Get Ansible Vault password for decrypting secrets.yml

Description:
  System initialization (init) guides you through first-time setup with interactive
  prompts or applies sensible defaults for testing.

  System configuration stores values that are shared across all plugins, such as
  DNS servers, network settings, and domain information. These values can be
  referenced in plugin templates using $system:key.path syntax.

  System secrets store encrypted sensitive values like passwords and tokens.
  Note: Provider-specific credentials (Proxmox, DigitalOcean, etc.) are managed
  via 'conductor service' commands, not system secrets.

Examples:
  # Initialize system (first-time setup)
  conductor system init
  conductor system init --accept-defaults

  # Set DNS configuration
  conductor system config set dns.primary 192.168.0.1
  conductor system config set dns.fallback "8.8.8.8 1.1.1.1"

  # Set network configuration
  conductor system config set network.bridge vmbr0
  conductor system config set network.dmz.subnet 10.0.10.0/24

  # Get specific value
  conductor system config get dns.primary

  # Get all system config
  conductor system config get
  conductor system secret get

  # Get vault password for Ansible
  conductor system vault-password

Using Vault Password:
  # View encrypted Ansible secrets
  ansible-vault view secrets.yml \\
    --vault-password-file=<(conductor system vault-password)

  # Run Ansible playbook with encrypted secrets
  ansible-playbook playbook.yml \\
    --vault-password-file=<(conductor system vault-password)

  # Edit encrypted secrets
  ansible-vault edit secrets.yml \\
    --vault-password-file=<(conductor system vault-password)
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

  // Handle --get-completions for shell completion (must be before other processing)
  if (parsed.flags['get-completions']) {
    try {
      // Arguments: conductor --get-completions word1 word2 ... currentIndex
      // The words array and current index are passed as remaining args
      const words = parsed.args.slice(0, -1); // All args except last
      const currentStr = parsed.args[parsed.args.length - 1]; // Last arg is the index
      const current = Number.parseInt(currentStr || '0', 10);

      const suggestions = await getCompletions(words, current);

      // Return suggestions as newline-separated list (for zsh array splitting)
      return {
        success: true,
        message: suggestions.join('\n'),
      };
    } catch (_error) {
      // Silent failure for completion errors
      return { success: true, message: '' };
    }
  }

  // Handle general help (only if no specific command, or command is 'help')
  if (parsed.command === 'help') {
    return displayHelp();
  }

  // Handle completion command
  if (parsed.command === 'completion') {
    // Completion is a simple command without subcommands
    // If parser treated first arg as subcommand, prepend it to args
    const completionArgs = parsed.subcommand ? [parsed.subcommand, ...parsed.args] : parsed.args;
    return handleCompletion(completionArgs, parsed.flags);
  }

  // Handle status command
  if (parsed.command === 'status') {
    return handleStatus();
  }

  // Route commands
  if (parsed.command === 'package') {
    // Handle package --help
    if (parsed.flags.help || parsed.flags.h) {
      return displayPackageHelp();
    }

    // Package is a simple command without subcommands
    // If parser treated first arg as subcommand, prepend it to args
    const packageArgs = parsed.subcommand ? [parsed.subcommand, ...parsed.args] : parsed.args;
    return handlePackage(packageArgs, parsed.flags);
  }

  if (parsed.command === 'hook') {
    if (parsed.flags.help || parsed.flags.h) {
      return {
        success: true,
        message: [
          'Hook commands:',
          '',
          '  conductor hook run <plugin-id> <hook-name> [--debug] [key=value...]',
          '',
          'Options:',
          '  --debug    Run with visible browser (Playwright hooks)',
          '',
          'Examples:',
          '  conductor hook run namecheap validate_config --debug',
          '  conductor hook run namecheap container_created vps_ip=192.0.2.30',
        ].join('\n'),
      };
    }

    if (parsed.subcommand === 'run') {
      return handleHookRun(parsed.args, parsed.flags);
    }

    return {
      success: false,
      error: 'Hook subcommand required\n\nRun "conductor hook --help" for usage',
    };
  }

  if (parsed.command === 'capability') {
    if (parsed.flags.help || parsed.flags.h) {
      return displayCapabilityHelp();
    }

    if (!parsed.subcommand) {
      return {
        success: false,
        error: 'Capability subcommand required\n\nRun "conductor capability --help" for usage',
      };
    }

    if (parsed.subcommand === 'list') {
      return handleCapabilityList();
    }

    if (parsed.subcommand === 'info') {
      return handleCapabilityInfo(parsed.args);
    }

    return {
      success: false,
      error: `Unknown capability subcommand: ${parsed.subcommand}\n\nRun "conductor capability --help" for usage`,
    };
  }

  if (parsed.command === 'plugin') {
    // Handle plugin --help
    if (parsed.flags.help || parsed.flags.h) {
      return displayPluginHelp();
    }

    if (!parsed.subcommand) {
      return {
        success: false,
        error: 'Plugin subcommand required\n\nRun "conductor plugin --help" for usage',
      };
    }

    switch (parsed.subcommand) {
      case 'import':
        return handlePluginImport(parsed.args, parsed.flags);
      case 'list':
        return handlePluginList();
      case 'status':
        return handlePluginStatus(parsed.args);
      case 'health':
        return handlePluginHealth(parsed.args, parsed.flags);
      case 'remove':
        return handlePluginRemove(parsed.args, parsed.flags);
      case 'upgrade':
        return handlePluginUpgrade(parsed.args);
      case 'audit':
        await pluginAudit(parsed.args);
        return { success: true, message: '' };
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
      case 'build':
        return handlePluginBuild(parsed.args, parsed.flags);
      case 'deploy':
        return handlePluginDeploy(parsed.args, parsed.flags);
      case 'show-config':
        return handlePluginShowConfig(parsed.args);
      case 'show-zone':
        return handlePluginShowZone(parsed.args);
      default:
        return {
          success: false,
          error: `Unknown plugin subcommand: ${parsed.subcommand}\n\nRun "conductor help" for usage`,
        };
    }
  }

  if (parsed.command === 'secret') {
    // Handle secret --help
    if (parsed.flags.help || parsed.flags.h) {
      return displaySecretHelp();
    }

    if (!parsed.subcommand) {
      return {
        success: false,
        error: 'Secret subcommand required\n\nRun "conductor secret --help" for usage',
      };
    }

    if (parsed.subcommand === 'list') {
      return handleSecretList(parsed.args);
    }

    if (parsed.subcommand === 'set') {
      return handleSecretSet(parsed.args);
    }

    return {
      success: false,
      error: `Unknown secret subcommand: ${parsed.subcommand}\n\nRun "conductor secret --help" for usage`,
    };
  }

  if (parsed.command === 'service') {
    // Handle service --help
    if (parsed.flags.help || parsed.flags.h) {
      return displayServiceHelp();
    }

    if (!parsed.subcommand) {
      return {
        success: false,
        error: 'Service subcommand required\n\nRun "conductor service --help" for usage',
      };
    }

    if (parsed.subcommand === 'add') {
      // Add requires provider type
      const provider = parsed.args[0];
      if (!provider) {
        return {
          success: false,
          error:
            'Provider type required (proxmox or digitalocean)\n\nRun "conductor service --help" for usage',
        };
      }
      const addArgs = parsed.args.slice(1);
      if (provider === 'proxmox') {
        return handleServiceAddProxmox(addArgs, parsed.flags);
      }
      if (provider === 'digitalocean') {
        return handleServiceAddDigitalOcean(addArgs, parsed.flags);
      }
      return {
        success: false,
        error: `Unknown provider: ${provider}\n\nSupported providers: proxmox, digitalocean`,
      };
    }

    if (parsed.subcommand === 'list') {
      return handleServiceList(parsed.args, parsed.flags);
    }

    if (parsed.subcommand === 'remove') {
      return handleServiceRemove(parsed.args, parsed.flags);
    }

    if (parsed.subcommand === 'verify') {
      return handleServiceVerify(parsed.args, parsed.flags);
    }

    if (parsed.subcommand === 'config') {
      const configSubcommand = parsed.args[0];
      if (!configSubcommand) {
        return {
          success: false,
          error: 'Config action required (set or get)\n\nRun "conductor help" for usage',
        };
      }
      const configArgs = parsed.args.slice(1);
      if (configSubcommand === 'set') {
        return handleServiceConfigSet(configArgs);
      }
      if (configSubcommand === 'get') {
        return handleServiceConfigGet(configArgs);
      }
      return {
        success: false,
        error: `Unknown config action: ${configSubcommand}`,
      };
    }

    return {
      success: false,
      error: `Unknown service subcommand: ${parsed.subcommand}\n\nRun "conductor service --help" for usage`,
    };
  }

  if (parsed.command === 'machine') {
    // Handle machine --help
    if (parsed.flags.help || parsed.flags.h) {
      return displayMachineHelp();
    }

    if (!parsed.subcommand) {
      return {
        success: false,
        error: 'Machine subcommand required\n\nRun "conductor machine --help" for usage',
      };
    }

    if (parsed.subcommand === 'add') {
      return handleMachineAdd(parsed.args, parsed.flags);
    }

    if (parsed.subcommand === 'list') {
      return handleMachineList(parsed.args, parsed.flags);
    }

    if (parsed.subcommand === 'status') {
      return handleMachineStatus(parsed.args, parsed.flags);
    }

    if (parsed.subcommand === 'remove') {
      return handleMachineRemove(parsed.args, parsed.flags);
    }

    return {
      success: false,
      error: `Unknown machine subcommand: ${parsed.subcommand}\n\nRun "conductor machine --help" for usage`,
    };
  }

  if (parsed.command === 'system') {
    // Handle system --help
    if (parsed.flags.help || parsed.flags.h) {
      return displaySystemHelp();
    }

    if (!parsed.subcommand) {
      return {
        success: false,
        error: 'System subcommand required\n\nRun "conductor system --help" for usage',
      };
    }

    if (parsed.subcommand === 'init') {
      return handleSystemInit(parsed.args, parsed.flags);
    }

    if (parsed.subcommand === 'config') {
      const configSubcommand = parsed.args[0];
      if (!configSubcommand) {
        return {
          success: false,
          error: 'Config action required (set or get)\n\nRun "conductor system --help" for usage',
        };
      }
      const configArgs = parsed.args.slice(1);
      if (configSubcommand === 'set') {
        return handleSystemConfigSet(configArgs);
      }
      if (configSubcommand === 'get') {
        return handleSystemConfigGet(configArgs);
      }
      return {
        success: false,
        error: `Unknown config action: ${configSubcommand}`,
      };
    }

    if (parsed.subcommand === 'secret') {
      const secretSubcommand = parsed.args[0];
      if (!secretSubcommand) {
        return {
          success: false,
          error: 'Secret action required (set or get)\n\nRun "conductor system --help" for usage',
        };
      }
      const secretArgs = parsed.args.slice(1);
      if (secretSubcommand === 'set') {
        return handleSystemSecretSet(secretArgs);
      }
      if (secretSubcommand === 'get') {
        return handleSystemSecretGet(secretArgs);
      }
      return {
        success: false,
        error: `Unknown secret action: ${secretSubcommand}`,
      };
    }

    if (parsed.subcommand === 'vault-password') {
      return handleSystemVaultPassword();
    }

    return {
      success: false,
      error: `Unknown system subcommand: ${parsed.subcommand}\n\nRun "conductor system --help" for usage`,
    };
  }

  if (parsed.command === 'ipam') {
    // Handle ipam --help
    if (parsed.flags.help || parsed.flags.h) {
      return displayIpamHelp();
    }

    if (!parsed.subcommand) {
      return {
        success: false,
        error: 'IPAM subcommand required\n\nRun "conductor ipam --help" for usage',
      };
    }

    // Handle show command (comprehensive summary)
    if (parsed.subcommand === 'show') {
      return handleIpamShow(parsed.args, parsed.flags);
    }

    // Handle list-allocations (no additional subcommand)
    if (parsed.subcommand === 'list-allocations') {
      return handleIpamListAllocations(parsed.args, parsed.flags);
    }

    // VMID commands
    if (parsed.subcommand === 'vmid') {
      const vmidSubcommand = parsed.args[0];
      if (!vmidSubcommand) {
        return {
          success: false,
          error:
            'VMID action required (reserve, unreserve, list-reservations)\n\nRun "conductor ipam --help" for usage',
        };
      }
      const vmidArgs = parsed.args.slice(1);
      if (vmidSubcommand === 'reserve') {
        return handleIpamVmidReserve(vmidArgs, parsed.flags);
      }
      if (vmidSubcommand === 'unreserve') {
        return handleIpamVmidUnreserve(vmidArgs, parsed.flags);
      }
      if (vmidSubcommand === 'list-reservations') {
        return handleIpamVmidListReservations(vmidArgs, parsed.flags);
      }
      return {
        success: false,
        error: `Unknown VMID action: ${vmidSubcommand}`,
      };
    }

    // IP commands
    if (parsed.subcommand === 'ip') {
      const ipSubcommand = parsed.args[0];
      if (!ipSubcommand) {
        return {
          success: false,
          error:
            'IP action required (reserve, unreserve, list-reservations)\n\nRun "conductor ipam --help" for usage',
        };
      }
      const ipArgs = parsed.args.slice(1);
      if (ipSubcommand === 'reserve') {
        return handleIpamIpReserve(ipArgs, parsed.flags);
      }
      if (ipSubcommand === 'unreserve') {
        return handleIpamIpUnreserve(ipArgs, parsed.flags);
      }
      if (ipSubcommand === 'list-reservations') {
        return handleIpamIpListReservations(ipArgs, parsed.flags);
      }
      return {
        success: false,
        error: `Unknown IP action: ${ipSubcommand}`,
      };
    }

    return {
      success: false,
      error: `Unknown IPAM subcommand: ${parsed.subcommand}\n\nRun "conductor ipam --help" for usage`,
    };
  }

  return {
    success: false,
    error: `Unknown command: ${parsed.command}\n\nRun "conductor help" for usage`,
  };
}

/**
 * Server Mode - Persistent CLI Process
 *
 * Accepts commands via stdin, executes them, and returns results via stdout.
 * Used by test infrastructure for efficient command execution without spawning
 * fresh processes.
 *
 * Protocol:
 * - Input (stdin): JSON lines with `{ command: string, id: number }`
 * - Output (stdout): JSON lines with `{ id: number, success: boolean, message?: string, error?: string, exitCode: number, duration: number }`
 * - Special command "__exit__" terminates server
 * - Special command "__ping__" returns pong (health check)
 */
/**
 * Parse command string respecting quotes
 * Handles: system config set dns.fallback "8.8.8.8 1.1.1.1"
 * Returns: ['system', 'config', 'set', 'dns.fallback', '8.8.8.8 1.1.1.1']
 */
function parseCommand(command: string): string[] {
  const args: string[] = [];
  let current = '';
  let inQuotes = false;
  let quoteChar = '';

  for (let i = 0; i < command.length; i++) {
    const char = command[i];

    if ((char === '"' || char === "'") && !inQuotes) {
      // Start of quoted string
      inQuotes = true;
      quoteChar = char;
    } else if (char === quoteChar && inQuotes) {
      // End of quoted string
      inQuotes = false;
      quoteChar = '';
    } else if (char === ' ' && !inQuotes) {
      // Space outside quotes - word boundary
      if (current) {
        args.push(current);
        current = '';
      }
    } else {
      // Regular character
      current += char;
    }
  }

  // Add final argument
  if (current) {
    args.push(current);
  }

  return args;
}

async function serverMode(): Promise<void> {
  const readline = await import('node:readline');

  // Signal ready
  console.log(JSON.stringify({ type: 'ready', pid: process.pid }));

  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
    terminal: false,
  });

  // Keep process alive - don't exit when stdin ends
  rl.on('close', () => {
    // Stdin closed - exit gracefully
    process.exit(0);
  });

  for await (const line of rl) {
    try {
      const request = parseJsonWithValidation(line, CLIServerRequestSchema, 'CLI server request');

      // Health check
      if (request.command === '__ping__') {
        console.log(
          JSON.stringify({
            id: request.id,
            success: true,
            message: 'pong',
            exitCode: 0,
            duration: 0,
          }),
        );
        continue;
      }

      // Exit command
      if (request.command === '__exit__') {
        console.log(
          JSON.stringify({
            id: request.id,
            success: true,
            message: 'exiting',
            exitCode: 0,
            duration: 0,
          }),
        );
        process.exit(0);
      }

      // Execute command
      const startTime = Date.now();
      const argv = ['bun', 'conductor', ...parseCommand(request.command)];
      const result = await runCli(argv);
      const duration = Date.now() - startTime;

      // Send response
      console.log(
        JSON.stringify({
          id: request.id,
          success: result.success,
          message: result.success ? result.message : undefined,
          error: !result.success ? result.error : undefined,
          details: !result.success ? result.details : undefined,
          exitCode: result.success ? 0 : 1,
          duration,
        }),
      );
    } catch (error) {
      // Parse or execution error
      console.error(
        JSON.stringify({
          id: -1,
          success: false,
          error: `Server error: ${error}`,
          exitCode: 1,
          duration: 0,
        }),
      );
    }
  }
}

/**
 * Main CLI entry point
 *
 * Executes CLI and handles output/exit codes.
 * If CLI_SERVER_MODE=true, runs in persistent server mode for testing.
 */
export async function main(): Promise<void> {
  // Check for server mode
  if (process.env.CLI_SERVER_MODE === 'true') {
    await serverMode();
    return;
  }

  // Normal single-command execution
  try {
    const result = await runCli(process.argv);

    if (result.success) {
      // For completion mode, output raw text without formatting
      if (process.argv.includes('--get-completions') || process.argv.includes('completion')) {
        console.log(result.message);
        process.exit(0);
      }

      // Handle multi-line messages: split on section boundaries (\n\n) so
      // lines within a section are logged together (avoiding clack's per-call spacing).
      const sections = result.message.split('\n\n');
      p.log.success(sections[0]);
      for (let i = 1; i < sections.length; i++) {
        if (sections[i].trim()) {
          p.log.message(sections[i]);
        }
      }
      process.exit(0);
    }

    p.log.error(`Error: ${result.error}`);
    if (result.details) {
      console.error('Details:', result.details);
    }
    process.exit(1);
  } catch (error) {
    console.error('Fatal error:', error);
    process.exit(1);
  }
}

// Execute main only when run directly (not when imported by tests)
if (import.meta.main) {
  await main();
}
