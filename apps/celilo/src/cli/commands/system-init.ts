/**
 * System Init Command
 *
 * Guides users through initial system configuration with interactive prompts
 * or applies defaults for non-interactive use.
 */

import * as p from '@clack/prompts';
import { getDb } from '../../db/client';
import {
  autoDetectSSHKeys,
  getDefaultConfiguration,
  initializeSystem,
  isSystemInitialized,
  loadExistingConfiguration,
} from '../../services/system-init';
import { celiloIntro, celiloOutro, promptConfirm, promptText } from '../prompts';
import type { CommandResult } from '../types';
import {
  validateIpAddress,
  validateIpAddressList,
  validateRequired,
  validateSubnet,
} from '../validators';

/**
 * Parse key=value pairs from positional arguments
 */
function parseOverrides(args: string[]): Record<string, string> {
  const overrides: Record<string, string> = {};
  for (const arg of args) {
    const eqIndex = arg.indexOf('=');
    if (eqIndex > 0) {
      overrides[arg.slice(0, eqIndex)] = arg.slice(eqIndex + 1);
    }
  }
  return overrides;
}

/**
 * Handle system init command
 *
 * @param args - Command arguments (key=value overrides)
 * @param flags - Command flags (accept-defaults)
 */
export async function handleSystemInit(
  args: string[],
  flags: Record<string, boolean | string> = {},
): Promise<CommandResult> {
  const acceptDefaults = flags['accept-defaults'] === true;
  const cliOverrides = parseOverrides(args);
  const db = getDb();

  // Phase 5 of v2/MANAGEMENT_AS_NETAPP.md — surface that this command
  // is on its way out so operators have time to migrate to the new
  // paths. Keeps working unchanged; the banner just points at the
  // replacements. CELILO_SUPPRESS_DEPRECATION=1 silences for callers
  // that already know (e.g. the celilo-mgmt module's on_install hook
  // — wait, that one shells to apply-config now, but other tooling
  // that legitimately wants the interactive interview can still opt
  // out of the banner).
  if (process.env.CELILO_SUPPRESS_DEPRECATION !== '1') {
    console.warn('⚠ celilo system init is deprecated.');
    console.warn('  Recommended paths:');
    console.warn(
      '    • Fresh management server:  curl -fsSL https://celilo.computer/bootstrap.sh | bash',
    );
    console.warn(
      '    • Headless config write (CI / hooks):  celilo system apply-config key=value ...',
    );
    console.warn(
      '  This command still works; suppress this banner with CELILO_SUPPRESS_DEPRECATION=1.\n',
    );
  }

  // Check if already initialized
  const alreadyInitialized = isSystemInitialized(db);
  if (alreadyInitialized && !acceptDefaults && Object.keys(cliOverrides).length === 0) {
    console.log('✓ System already initialized.');
    console.log('  Existing configuration will be used as defaults.');
    console.log('  Press Enter to keep current values, or type new values to update.\n');
  }

  try {
    if (acceptDefaults) {
      return await initWithDefaults(cliOverrides);
    }
    return await initInteractive(cliOverrides);
  } catch (error) {
    return {
      success: false,
      error: `System initialization failed: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

/**
 * Initialize system with default values (non-interactive)
 * Accepts key=value overrides from command-line arguments.
 */
function initWithDefaults(overrides: Record<string, string> = {}): CommandResult {
  const db = getDb();

  const hasOverrides = Object.keys(overrides).length > 0;
  if (hasOverrides) {
    console.log('Initializing Celilo with custom configuration...\n');
  } else {
    console.log('Initializing Celilo with default configuration...\n');
  }

  // Apply defaults + any command-line overrides
  const config = initializeSystem(db, overrides);

  const sshKeyDetected = config['ssh.public_key'] !== undefined;

  console.log('✓ Network zones (dmz, app, secure, internal)');
  console.log('  - Gateway IPs auto-computed from subnets');

  if (sshKeyDetected) {
    console.log('✓ SSH key (auto-detected)');
  } else {
    console.log('⚠ SSH key not detected - you will need to set it manually');
  }

  console.log('\n📦 Next: Configure infrastructure');
  console.log('  Container services:');
  console.log('    - celilo service add proxmox');
  console.log('    - celilo service add digitalocean');
  console.log('  Existing hardware:');
  console.log('    - celilo machine add');

  if (!sshKeyDetected) {
    console.log('\n⚠ SSH key required:');
    console.log('  celilo system config set ssh.public_key "$(cat ~/.ssh/id_ed25519.pub)"');
  }

  console.log('\nSystem initialization complete!');

  return {
    success: true,
    message: 'System initialized with defaults',
  };
}

/**
 * Initialize system with interactive prompts, skipping any keys already
 * provided as command-line key=value overrides.
 */
async function initInteractive(cliOverrides: Record<string, string> = {}): Promise<CommandResult> {
  const db = getDb();
  const schemaDefaults = getDefaultConfiguration();
  const existing = loadExistingConfiguration(db);

  // Use existing config as defaults, fall back to schema defaults
  const defaults: Record<string, string | number> = {};
  for (const [key, value] of Object.entries(schemaDefaults)) {
    defaults[key] = value;
  }
  for (const [key, value] of Object.entries(existing)) {
    defaults[key] = value;
  }

  // Start with CLI overrides already applied
  const overrides: Record<string, string | number> = { ...cliOverrides };

  // Helper: skip prompt if value already provided via CLI
  const has = (key: string) => key in cliOverrides;

  await celiloIntro('🎛️  Welcome to Celilo System Setup');

  // Network Configuration
  if (!has('network.dmz.subnet')) {
    overrides['network.dmz.subnet'] = await promptText({
      message: 'DMZ network (public services)',
      defaultValue: String(defaults['network.dmz.subnet']),
      placeholder: String(defaults['network.dmz.subnet']) || '10.0.10.0/24',
      validate: validateSubnet,
    });
  }

  if (!has('network.app.subnet')) {
    overrides['network.app.subnet'] = await promptText({
      message: 'App network (internal apps)',
      defaultValue: String(defaults['network.app.subnet']),
      placeholder: String(defaults['network.app.subnet']) || '10.0.20.0/24',
      validate: validateSubnet,
    });
  }

  if (!has('network.secure.subnet')) {
    overrides['network.secure.subnet'] = await promptText({
      message: 'Secure network (databases, auth)',
      defaultValue: String(defaults['network.secure.subnet']),
      placeholder: String(defaults['network.secure.subnet']) || '10.0.30.0/24',
      validate: validateSubnet,
    });
  }

  if (!has('network.internal.subnet')) {
    overrides['network.internal.subnet'] = await promptText({
      message: 'Internal network (home devices)',
      defaultValue: String(defaults['network.internal.subnet']),
      placeholder: String(defaults['network.internal.subnet']) || '192.168.1.0/24',
      validate: validateSubnet,
    });
  }

  // System Settings
  // primary_domain and admin.email are no longer system config — modules
  // (dns_registrar, authentik, caddy) own those values directly. See
  // design/TECHNICAL_DESIGN_MANIFEST_V2.md D9.

  if (!has('dns.primary')) {
    overrides['dns.primary'] = await promptText({
      message: 'Primary DNS server',
      defaultValue: String(defaults['dns.primary']),
      placeholder: String(defaults['dns.primary']) || '1.1.1.1',
      validate: validateIpAddress,
    });
  }

  if (!has('dns.fallback')) {
    overrides['dns.fallback'] = await promptText({
      message: 'Fallback DNS servers (space-separated)',
      defaultValue: String(defaults['dns.fallback']),
      placeholder: String(defaults['dns.fallback']) || '8.8.8.8 1.1.1.1',
      validate: validateIpAddressList,
    });
  }

  // SSH Key — skip if provided via CLI
  if (!has('ssh.public_key')) {
    const detectedKeys = autoDetectSSHKeys();
    const existingSshKey = defaults['ssh.public_key'];

    // Fresh box, no key in ~/.ssh and no previously-saved key — point the
    // user at ssh-keygen rather than making them paste at a blank prompt.
    // They can also skip this branch by passing ssh.public_key=... on the CLI.
    if (detectedKeys.length === 0 && !existingSshKey) {
      p.cancel('No SSH key found in ~/.ssh/');
      console.log();
      console.log('Celilo uses an SSH key to reach managed machines');
      console.log('(Proxmox hosts, VPS, Raspberry Pi, etc.). Generate one:');
      console.log();
      console.log('    ssh-keygen -t ed25519 -C "<your-email>"');
      console.log();
      console.log('Then re-run:  celilo system init');
      console.log();
      console.log('Or, to paste a key from elsewhere without generating one:');
      console.log('    celilo system init ssh.public_key="ssh-ed25519 AAAA..."');
      return { success: false, error: 'No SSH key available — run ssh-keygen first' };
    }

    let keySelected = false;

    if (detectedKeys.length === 1) {
      // Single key: confirm
      const key = detectedKeys[0];
      const keyPreview = `${key.keyType} ...${key.content.slice(-20)}`;
      const useDetected = await promptConfirm({
        message: `Auto-detected SSH key (${key.filename}: ${keyPreview}) - Use it?`,
        initialValue: true,
      });

      if (useDetected) {
        overrides['ssh.public_key'] = key.content;
        keySelected = true;
      }
    } else if (detectedKeys.length > 1) {
      // Multiple keys: selection menu
      const PASTE_OPTION = '__paste__';
      const selected = await p.select({
        message: `Found ${detectedKeys.length} SSH keys in ~/.ssh/`,
        options: [
          ...detectedKeys.map((key) => ({
            value: key.content,
            label: key.filename,
            hint: `${key.keyType} ...${key.content.slice(-20)}`,
          })),
          { value: PASTE_OPTION, label: 'Paste a different key' },
        ],
      });

      if (p.isCancel(selected)) {
        p.cancel('Operation cancelled');
        return { success: false, error: 'Cancelled by user' };
      }

      if (selected !== PASTE_OPTION) {
        overrides['ssh.public_key'] = selected as string;
        keySelected = true;
      }
    }

    // Manual prompt if no key selected from detection
    if (!keySelected) {
      overrides['ssh.public_key'] = await promptText({
        message: existingSshKey
          ? 'SSH public key (press Enter to keep existing)'
          : 'SSH public key',
        defaultValue: String(existingSshKey || ''),
        // String(undefined) === 'undefined' (truthy), so guard explicitly —
        // otherwise the prompt shows "undefined" as the placeholder text.
        placeholder: existingSshKey ? String(existingSshKey) : 'ssh-ed25519 AAAA...',
        validate: (value) => {
          if (existingSshKey && !value) {
            return;
          }
          if (!value) {
            return 'SSH public key is required';
          }
        },
      });
      if (!overrides['ssh.public_key'] && existingSshKey) {
        overrides['ssh.public_key'] = existingSshKey;
      }
    } else if (existingSshKey) {
      overrides['ssh.public_key'] = await promptText({
        message: 'SSH public key (press Enter to keep existing)',
        defaultValue: String(existingSshKey),
        placeholder: String(existingSshKey),
        validate: () => undefined,
      });
      if (!overrides['ssh.public_key']) {
        overrides['ssh.public_key'] = existingSshKey;
      }
    } else {
      overrides['ssh.public_key'] = await promptText({
        message: 'SSH public key',
        placeholder: 'ssh-ed25519 AAAA...',
        validate: validateRequired('SSH public key'),
      });
    }
  }

  // Apply configuration
  const _config = initializeSystem(db, overrides);

  await celiloOutro('✅ System initialization complete!');

  console.log('\nNext steps:');
  console.log('  1. Configure infrastructure:');
  console.log('     Container services:');
  console.log('       - celilo service add proxmox');
  console.log('       - celilo service add digitalocean');
  console.log('     Existing hardware:');
  console.log('       - celilo machine add');
  console.log('');
  console.log('  2. Import a module:    celilo module import <path>');
  console.log('  3. Configure module:   celilo module config set <module-id> <key> <value>');
  console.log('  4. Generate infra:     celilo module generate <module-id>');

  return {
    success: true,
    message: 'System initialized successfully',
  };
}
