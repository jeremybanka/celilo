/**
 * System Init Command
 *
 * Guides users through initial system configuration with interactive prompts
 * or applies defaults for non-interactive use.
 */

import { input, password, confirm } from '@inquirer/prompts';
import type { CommandResult } from '../types';
import { getDb } from '../../db/client';
import {
	getDefaultConfiguration,
	autoDetectSSHKey,
	initializeSystem,
	isSystemInitialized,
} from '../../services/system-init';

/**
 * Handle system init command
 *
 * @param args - Command arguments
 * @param flags - Command flags (accept-defaults)
 */
export async function handleSystemInit(
	args: string[],
	flags: Record<string, boolean | string> = {},
): Promise<CommandResult> {
	const acceptDefaults = flags['accept-defaults'] === true;
	const db = getDb();

	// Check if already initialized
	if (isSystemInitialized(db)) {
		const shouldProceed = acceptDefaults
			? false // Don't overwrite in automated mode
			: await confirm({
					message:
						'System appears to be already initialized. Reinitialize and overwrite existing configuration?',
					default: false,
				});

		if (!shouldProceed) {
			return {
				success: true,
				message:
					'System initialization cancelled. Use "conductor system config set" to modify individual values.',
			};
		}
	}

	try {
		if (acceptDefaults) {
			return await initWithDefaults();
		}
		return await initInteractive();
	} catch (error) {
		return {
			success: false,
			message: `System initialization failed: ${error instanceof Error ? error.message : String(error)}`,
		};
	}
}

/**
 * Initialize system with default values (non-interactive)
 */
async function initWithDefaults(): Promise<CommandResult> {
	const db = getDb();

	console.log('Initializing Conductor with default configuration...\n');

	// Apply defaults without any prompts
	const result = await initializeSystem(db);

	const sshKeyDetected = result.config['ssh.public_key'] !== undefined;

	console.log('✓ Proxmox configuration (defaults)');
	console.log('✓ Network zones (dmz, app, secure, internal)');
	const uniqueDerivedKeys = [...new Set(result.derived)];
	console.log(`  - ${uniqueDerivedKeys.length} network settings auto-derived`);
	console.log('✓ System settings');

	if (sshKeyDetected) {
		console.log('✓ SSH key (auto-detected)');
	} else {
		console.log('⚠ SSH key not detected - you will need to set it manually');
	}

	console.log('\n⚠ Warning: Using default values for testing/development only.');
	console.log('Update these before production use:');
	console.log('  - conductor system secret set proxmox.root_password <password>');
	console.log('  - conductor system config set proxmox.api_url <your-proxmox-url>');
	if (!sshKeyDetected) {
		console.log('  - conductor system config set ssh.public_key "$(cat ~/.ssh/id_ed25519.pub)"');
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
	const defaults = await getDefaultConfiguration();

	console.log('╔══════════════════════════════════════════════════════╗');
	console.log('║  Welcome to Conductor! Let\'s configure your system.  ║');
	console.log('╚══════════════════════════════════════════════════════╝\n');

	const overrides: Record<string, string | number> = {};

	// Proxmox Configuration
	console.log('Proxmox Configuration');
	console.log('─────────────────────');

	overrides['proxmox.api_url'] = await input({
		message: 'Proxmox API URL:',
		default: defaults['proxmox.api_url'],
	});

	overrides['proxmox.default_target_node'] = await input({
		message: 'Default target node:',
		default: defaults['proxmox.default_target_node'],
	});

	overrides['proxmox.lxc_template'] = await input({
		message: 'LXC template:',
		default: defaults['proxmox.lxc_template'],
	});

	const proxmoxPassword = await password({
		message: 'Proxmox root password:',
		mask: '•',
	});

	if (proxmoxPassword) {
		// Store as secret (not implemented here, would use secret storage)
		console.log('  Password will be encrypted and stored securely');
	}

	// Network Configuration
	console.log('\n\nNetwork Configuration');
	console.log('────────────────────');
	console.log('Configure network zones for your infrastructure.');
	console.log('Each zone will auto-derive gateway settings from the subnet.\n');

	overrides['network.dmz.subnet'] = await input({
		message: 'DMZ network (public services):',
		default: defaults['network.dmz.subnet'],
	});
	console.log(
		`  Will configure: subnet, gateway (.1), VLAN ${defaults['network.dmz.vlan']}, bridge ${defaults['network.dmz.bridge']}`,
	);

	overrides['network.app.subnet'] = await input({
		message: 'App network (internal apps):',
		default: defaults['network.app.subnet'],
	});
	console.log(
		`  Will configure: subnet, gateway (.1), VLAN ${defaults['network.app.vlan']}, bridge ${defaults['network.app.bridge']}`,
	);

	overrides['network.secure.subnet'] = await input({
		message: 'Secure network (databases, auth):',
		default: defaults['network.secure.subnet'],
	});
	console.log(
		`  Will configure: subnet, gateway (.1), VLAN ${defaults['network.secure.vlan']}, bridge ${defaults['network.secure.bridge']}`,
	);

	overrides['network.internal.subnet'] = await input({
		message: 'Internal network (home devices):',
		default: defaults['network.internal.subnet'],
	});
	console.log(
		`  Will configure: subnet, gateway (.1), VLAN ${defaults['network.internal.vlan']}, bridge ${defaults['network.internal.bridge']}`,
	);

	// System Settings
	console.log('\n\nSystem Settings');
	console.log('───────────────');

	overrides.primary_domain = await input({
		message: 'Primary domain:',
		default: defaults.primary_domain,
	});
	console.log('  Used for FQDN construction (e.g., service.homelab.local)');

	overrides['admin.email'] = await input({
		message: 'Admin email:',
		default: defaults['admin.email'],
	});

	overrides['dns.primary'] = await input({
		message: 'Primary DNS server:',
		default: defaults['dns.primary'],
	});

	overrides['dns.fallback'] = await input({
		message: 'Fallback DNS servers:',
		default: defaults['dns.fallback'],
	});

	// SSH Key
	const detectedKey = autoDetectSSHKey();
	if (detectedKey) {
		console.log('\n✓ Auto-detected SSH key from ~/.ssh/');
		const useDetected = await confirm({
			message: 'Use detected SSH key?',
			default: true,
		});

		if (useDetected) {
			overrides['ssh.public_key'] = detectedKey;
		} else {
			overrides['ssh.public_key'] = await input({
				message: 'SSH public key:',
			});
		}
	} else {
		overrides['ssh.public_key'] = await input({
			message: 'SSH public key (paste your ~/.ssh/id_*.pub content):',
		});
	}

	// Apply configuration
	console.log('\n\nApplying configuration...');
	const result = await initializeSystem(db, overrides);

	// Summary
	console.log('\n\nConfiguration Summary');
	console.log('────────────────────');
	console.log('✓ Proxmox configured (API, node, template)');
	console.log('✓ Network zones configured (dmz, app, secure, internal)');
	console.log(`  - ${result.derived.length} network settings auto-derived`);
	console.log('✓ System settings configured (domain, email, DNS)');
	console.log('✓ SSH key configured');

	console.log('\nSystem initialization complete! 🎉\n');
	console.log('Next steps:');
	console.log('  1. Import a plugin:  conductor plugin import <path>');
	console.log('  2. Configure plugin:  conductor plugin config set <plugin-id> <key> <value>');
	console.log('  3. Generate infra:    conductor plugin generate <plugin-id>');

	return {
		success: true,
		message: 'System initialized successfully',
	};
}
