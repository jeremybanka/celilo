/**
 * System Init Command
 *
 * Guides users through initial system configuration with interactive prompts
 * or applies defaults for non-interactive use.
 */

import type { CommandResult } from '../types';
import { getDb } from '../../db/client';
import {
	getDefaultConfiguration,
	autoDetectSSHKey,
	initializeSystem,
	isSystemInitialized,
} from '../../services/system-init';
import {
	conductorIntro,
	conductorOutro,
	promptText,
	promptPassword,
	promptConfirm,
} from '../prompts';
import {
	validateProxmoxUrl,
	validateSubnet,
	validateDomain,
	validateEmail,
	validateIpAddress,
	validateIpAddressList,
	validateRequired,
	validateRequiredNoDefault,
} from '../validators';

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
			: await promptConfirm({
					message:
						'System appears to be already initialized. Reinitialize and overwrite existing configuration?',
					initialValue: false,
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
function initWithDefaults(): CommandResult {
	const db = getDb();

	console.log('Initializing Conductor with default configuration...\n');

	// Apply defaults without any prompts
	const config = initializeSystem(db);

	const sshKeyDetected = config['ssh.public_key'] !== undefined;

	console.log('✓ Proxmox configuration (defaults)');
	console.log('✓ Network zones (dmz, app, secure, internal)');
	console.log('  - Gateway IPs auto-computed from subnets');
	console.log('✓ System settings');
	console.log(`  - Admin email: ${config['admin.email']}`);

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
		console.log(
			'  - conductor system config set ssh.public_key "$(cat ~/.ssh/id_ed25519.pub)"',
		);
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
	const defaults = getDefaultConfiguration();

	await conductorIntro('🎛️  Welcome to Conductor System Setup');

	const overrides: Record<string, string | number> = {};

	// Proxmox Configuration
	overrides['proxmox.api_url'] = await promptText({
		message: 'Proxmox API URL',
		defaultValue: defaults['proxmox.api_url'],
		placeholder: 'https://proxmox.example.com:8006',
		validate: validateProxmoxUrl,
	});

	overrides['proxmox.default_target_node'] = await promptText({
		message: 'Default target node',
		defaultValue: defaults['proxmox.default_target_node'],
		placeholder: 'pve',
		validate: validateRequired('Target node'),
	});

	overrides['proxmox.lxc_template'] = await promptText({
		message: 'LXC template',
		defaultValue: defaults['proxmox.lxc_template'],
		placeholder: 'local:vztmpl/debian-12-standard_12.7-1_amd64.tar.zst',
		validate: validateRequired('LXC template'),
	});

	const proxmoxPassword = await promptPassword({
		message: 'Proxmox root password',
		validate: validateRequiredNoDefault('Proxmox root password'),
	});

	if (proxmoxPassword) {
		// Store system secret with encryption
		const { storeSystemSecret } = await import('../../secrets/storage');
		try {
			await storeSystemSecret('proxmox.root_password', proxmoxPassword, db);
			console.log('  ✓ Password encrypted and stored securely');
		} catch (error) {
			console.error('  ✗ Failed to store password:', error);
			throw new Error('Failed to encrypt and store Proxmox password');
		}
	}

	// Network Configuration
	overrides['network.dmz.subnet'] = await promptText({
		message: 'DMZ network (public services)',
		defaultValue: defaults['network.dmz.subnet'],
		placeholder: '10.0.10.0/24',
		validate: validateSubnet,
	});

	overrides['network.app.subnet'] = await promptText({
		message: 'App network (internal apps)',
		defaultValue: defaults['network.app.subnet'],
		placeholder: '10.0.20.0/24',
		validate: validateSubnet,
	});

	overrides['network.secure.subnet'] = await promptText({
		message: 'Secure network (databases, auth)',
		defaultValue: defaults['network.secure.subnet'],
		placeholder: '10.0.30.0/24',
		validate: validateSubnet,
	});

	overrides['network.internal.subnet'] = await promptText({
		message: 'Internal network (home devices)',
		defaultValue: defaults['network.internal.subnet'],
		placeholder: '192.168.1.0/24',
		validate: validateSubnet,
	});

	// System Settings
	overrides.primary_domain = await promptText({
		message: 'Primary domain',
		defaultValue: defaults.primary_domain,
		placeholder: 'homelab.local',
		validate: validateDomain,
	});

	overrides['admin.email'] = await promptText({
		message: 'Admin email',
		defaultValue: defaults['admin.email'],
		placeholder: `admin@${overrides.primary_domain || 'example.com'}`,
		validate: validateEmail,
	});

	overrides['dns.primary'] = await promptText({
		message: 'Primary DNS server',
		defaultValue: defaults['dns.primary'],
		placeholder: '1.1.1.1',
		validate: validateIpAddress,
	});

	overrides['dns.fallback'] = await promptText({
		message: 'Fallback DNS servers (space-separated)',
		defaultValue: defaults['dns.fallback'],
		placeholder: '8.8.8.8 1.1.1.1',
		validate: validateIpAddressList,
	});

	// SSH Key
	const detectedKey = autoDetectSSHKey();
	if (detectedKey) {
		const useDetected = await promptConfirm({
			message: '✓ Auto-detected SSH key from ~/.ssh/ - Use it?',
			initialValue: true,
		});

		if (useDetected) {
			overrides['ssh.public_key'] = detectedKey;
		} else {
			overrides['ssh.public_key'] = await promptText({
				message: 'SSH public key',
				placeholder: 'ssh-ed25519 AAAA...',
				validate: validateRequired('SSH public key'),
			});
		}
	} else {
		overrides['ssh.public_key'] = await promptText({
			message: 'SSH public key',
			placeholder: 'ssh-ed25519 AAAA...',
			validate: validateRequired('SSH public key'),
		});
	}

	// Apply configuration
	const config = initializeSystem(db, overrides);

	// Show completion
	await conductorOutro('✅ System initialization complete!');

	console.log('\nNext steps:');
	console.log('  1. Import a plugin:  conductor plugin import <path>');
	console.log('  2. Configure plugin:  conductor plugin config set <plugin-id> <key> <value>');
	console.log('  3. Generate infra:    conductor plugin generate <plugin-id>');

	return {
		success: true,
		message: 'System initialized successfully',
	};
}
