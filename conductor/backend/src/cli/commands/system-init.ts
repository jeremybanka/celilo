/**
 * System Init Command
 *
 * Guides users through initial system configuration with interactive prompts
 * or applies defaults for non-interactive use.
 */

import { getDb } from '../../db/client';
import {
  autoDetectSSHKey,
  getDefaultConfiguration,
  initializeSystem,
  isSystemInitialized,
  loadExistingConfiguration,
} from '../../services/system-init';
import { conductorIntro, conductorOutro, promptConfirm, promptText } from '../prompts';
import type { CommandResult } from '../types';
import {
  validateDomain,
  validateEmail,
  validateIpAddress,
  validateIpAddressList,
  validateRequired,
  validateSubnet,
} from '../validators';

/**
 * Handle system init command
 *
 * @param args - Command arguments
 * @param flags - Command flags (accept-defaults)
 */
export async function handleSystemInit(
  _args: string[],
  flags: Record<string, boolean | string> = {},
): Promise<CommandResult> {
  const acceptDefaults = flags['accept-defaults'] === true;
  const db = getDb();

  // Check if already initialized
  const alreadyInitialized = isSystemInitialized(db);
  if (alreadyInitialized && !acceptDefaults) {
    console.log('✓ System already initialized.');
    console.log('  Existing configuration will be used as defaults.');
    console.log('  Press Enter to keep current values, or type new values to update.\n');
  }

  try {
    if (acceptDefaults) {
      return await initWithDefaults();
    }
    return await initInteractive();
  } catch (error) {
    return {
      success: false,
      error: `System initialization failed: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

/**
 * Initialize system with default values (non-interactive)
 */
function initWithDefaults(): CommandResult {
  const db = getDb();

  console.log('Initializing Conductor with default configuration...\n');

  // Apply defaults without any prompts
  const config = initializeSystem(db);

  const sshKeyDetected = config['ssh.public_key'] !== undefined;

  console.log('✓ Network zones (dmz, app, secure, internal)');
  console.log('  - Gateway IPs auto-computed from subnets');
  console.log('✓ System settings');
  console.log(`  - Admin email: ${config['admin.email']}`);

  if (sshKeyDetected) {
    console.log('✓ SSH key (auto-detected)');
  } else {
    console.log('⚠ SSH key not detected - you will need to set it manually');
  }

  console.log('\n📦 Next: Configure infrastructure');
  console.log('  Container services:');
  console.log('    - conductor service add proxmox');
  console.log('    - conductor service add digitalocean');
  console.log('  Existing hardware:');
  console.log('    - conductor machine add');

  if (!sshKeyDetected) {
    console.log('\n⚠ SSH key required:');
    console.log('  conductor system config set ssh.public_key "$(cat ~/.ssh/id_ed25519.pub)"');
  }

  console.log('\nSystem initialization complete!');

  return {
    success: true,
    message: 'System initialized with defaults',
  };
}

/**
 * Initialize system with interactive prompts
 */
async function initInteractive(): Promise<CommandResult> {
  const db = getDb();
  const schemaDefaults = getDefaultConfiguration();
  const existing = loadExistingConfiguration(db);

  // Use existing config as defaults, fall back to schema defaults
  // Order matters: schemaDefaults first, then existing overrides them
  const defaults: Record<string, string | number> = {};

  // Start with schema defaults
  for (const [key, value] of Object.entries(schemaDefaults)) {
    defaults[key] = value;
  }

  // Override with existing values (these take precedence)
  for (const [key, value] of Object.entries(existing)) {
    defaults[key] = value;
  }

  await conductorIntro('🎛️  Welcome to Conductor System Setup');

  const overrides: Record<string, string | number> = {};

  // Network Configuration
  overrides['network.dmz.subnet'] = await promptText({
    message: 'DMZ network (public services)',
    defaultValue: String(defaults['network.dmz.subnet']),
    placeholder: String(defaults['network.dmz.subnet']) || '10.0.10.0/24',
    validate: validateSubnet,
  });

  overrides['network.app.subnet'] = await promptText({
    message: 'App network (internal apps)',
    defaultValue: String(defaults['network.app.subnet']),
    placeholder: String(defaults['network.app.subnet']) || '10.0.20.0/24',
    validate: validateSubnet,
  });

  overrides['network.secure.subnet'] = await promptText({
    message: 'Secure network (databases, auth)',
    defaultValue: String(defaults['network.secure.subnet']),
    placeholder: String(defaults['network.secure.subnet']) || '10.0.30.0/24',
    validate: validateSubnet,
  });

  overrides['network.internal.subnet'] = await promptText({
    message: 'Internal network (home devices)',
    defaultValue: String(defaults['network.internal.subnet']),
    placeholder: String(defaults['network.internal.subnet']) || '192.168.1.0/24',
    validate: validateSubnet,
  });

  // System Settings
  overrides.primary_domain = await promptText({
    message: 'Primary domain',
    defaultValue: String(defaults.primary_domain),
    placeholder: String(defaults.primary_domain) || 'homelab.local',
    validate: validateDomain,
  });

  overrides['admin.email'] = await promptText({
    message: 'Admin email',
    defaultValue: String(defaults['admin.email']),
    placeholder:
      String(defaults['admin.email']) || `admin@${overrides.primary_domain || 'example.com'}`,
    validate: validateEmail,
  });

  overrides['dns.primary'] = await promptText({
    message: 'Primary DNS server',
    defaultValue: String(defaults['dns.primary']),
    placeholder: String(defaults['dns.primary']) || '1.1.1.1',
    validate: validateIpAddress,
  });

  overrides['dns.fallback'] = await promptText({
    message: 'Fallback DNS servers (space-separated)',
    defaultValue: String(defaults['dns.fallback']),
    placeholder: String(defaults['dns.fallback']) || '8.8.8.8 1.1.1.1',
    validate: validateIpAddressList,
  });

  // SSH Key
  const detectedKey = autoDetectSSHKey();
  const existingSshKey = defaults['ssh.public_key'];

  if (detectedKey) {
    const useDetected = await promptConfirm({
      message: '✓ Auto-detected SSH key from ~/.ssh/ - Use it?',
      initialValue: true,
    });

    if (useDetected) {
      overrides['ssh.public_key'] = detectedKey;
    } else {
      overrides['ssh.public_key'] = await promptText({
        message: existingSshKey
          ? 'SSH public key (press Enter to keep existing)'
          : 'SSH public key',
        defaultValue: String(existingSshKey || ''),
        placeholder: String(existingSshKey) || 'ssh-ed25519 AAAA...',
        validate: (value) => {
          if (existingSshKey && !value) {
            // Keep existing by using the existing key
            return;
          }
          if (!value) {
            return 'SSH public key is required';
          }
        },
      });
      // If user pressed Enter with existing key, use the existing one
      if (!overrides['ssh.public_key'] && existingSshKey) {
        overrides['ssh.public_key'] = existingSshKey;
      }
    }
  } else if (existingSshKey) {
    overrides['ssh.public_key'] = await promptText({
      message: 'SSH public key (press Enter to keep existing)',
      defaultValue: String(existingSshKey),
      placeholder: String(existingSshKey),
      validate: (value) => {
        if (!value) {
          // Allow empty to keep existing
          return undefined;
        }
        return undefined;
      },
    });
    // If user pressed Enter, use the existing one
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

  // Apply configuration
  const _config = initializeSystem(db, overrides);

  // Show completion
  await conductorOutro('✅ System initialization complete!');

  console.log('\nNext steps:');
  console.log('  1. Configure infrastructure:');
  console.log('     Container services:');
  console.log('       - conductor service add proxmox');
  console.log('       - conductor service add digitalocean');
  console.log('     Existing hardware:');
  console.log('       - conductor machine add');
  console.log('');
  console.log('  2. Import a plugin:    conductor plugin import <path>');
  console.log('  3. Configure plugin:   conductor plugin config set <plugin-id> <key> <value>');
  console.log('  4. Generate infra:     conductor plugin generate <plugin-id>');

  return {
    success: true,
    message: 'System initialized successfully',
  };
}
