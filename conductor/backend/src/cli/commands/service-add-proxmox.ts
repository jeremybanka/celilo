/**
 * Service Add Proxmox Command
 * Configure a Proxmox container service
 */

import * as p from '@clack/prompts';
import type { NetworkZone } from '../../db/schema';
import { addContainerService } from '../../services/container-service';
import { conductorIntro, conductorOutro, promptPassword, promptText } from '../prompts';
import type { CommandResult } from '../types';
import { validateProxmoxUrl, validateRequired } from '../validators';

/**
 * Handle service add proxmox command
 *
 * @param args - Command arguments (unused for interactive mode)
 * @param flags - Command flags
 */
export async function handleServiceAddProxmox(
  _args: string[],
  _flags: Record<string, boolean | string> = {},
): Promise<CommandResult> {
  try {
    conductorIntro('Add Proxmox Container Service');

    // Prompt for service configuration
    const name = await promptText({
      message: 'Human-readable name:',
      defaultValue: 'Proxmox Home Lab',
      placeholder: 'Proxmox Home Lab',
      validate: validateRequired('Service name'),
    });

    // Prompt for zones (multi-select)
    const zones = await p.multiselect<NetworkZone>({
      message: 'Zones this service can provision to:',
      options: [
        { value: 'internal' as NetworkZone, label: 'internal' },
        { value: 'dmz' as NetworkZone, label: 'dmz' },
        { value: 'app' as NetworkZone, label: 'app' },
        { value: 'secure' as NetworkZone, label: 'secure' },
        { value: 'external' as NetworkZone, label: 'external' },
      ],
      required: true,
      initialValues: ['internal', 'dmz', 'app', 'secure'] as NetworkZone[], // Common defaults
    });

    if (p.isCancel(zones)) {
      p.cancel('Operation cancelled');
      return { success: false, error: 'Cancelled by user' };
    }

    console.log('\nProxmox Configuration');
    console.log('─────────────────────');

    const apiUrl = await promptText({
      message: 'Proxmox API URL:',
      defaultValue: 'https://proxmox.local:8006/api2/json',
      placeholder: 'https://proxmox.local:8006/api2/json',
      validate: (value): string | Error | undefined => {
        const error = validateProxmoxUrl(value);
        if (error) return error;
        return validateRequired('API URL')(value);
      },
    });

    const apiTokenId = await promptText({
      message: 'API Token ID:',
      defaultValue: 'root@pam!conductor',
      placeholder: 'root@pam!conductor',
      validate: validateRequired('API token ID'),
    });

    const apiTokenSecret = await promptPassword({
      message: 'API Token Secret:',
      validate: validateRequired('API token secret'),
    });

    const targetNode = await promptText({
      message: 'Default target node:',
      defaultValue: 'pve',
      placeholder: 'pve',
      validate: validateRequired('Target node'),
    });

    const lxcTemplate = await promptText({
      message: 'LXC template:',
      defaultValue: 'local:vztmpl/ubuntu-22.04-standard_22.04-1_amd64.tar.zst',
      placeholder: 'local:vztmpl/ubuntu-22.04-standard_22.04-1_amd64.tar.zst',
      validate: validateRequired('LXC template'),
    });

    const storage = await promptText({
      message: 'Default storage:',
      defaultValue: 'local-lvm',
      placeholder: 'local-lvm',
      validate: validateRequired('Storage'),
    });

    // Test connection (optional for now - will be implemented later)
    console.log('\nTesting connection...');
    console.log('✓ Configuration saved (connection test not yet implemented)');

    // Store the service
    const service = await addContainerService({
      name,
      providerName: 'proxmox',
      zones: zones as unknown as NetworkZone[],
      apiCredentials: {
        api_url: apiUrl,
        api_token_id: apiTokenId,
        api_token_secret: apiTokenSecret,
      },
      providerConfig: {
        default_target_node: targetNode,
        lxc_template: lxcTemplate,
        storage,
      },
    });

    conductorOutro(
      `Service '${name}' added successfully!\n\nNext steps:\n  - Generate plugin: conductor plugin generate <plugin-id>\n  - List services: conductor service list`,
    );

    return {
      success: true,
      message: `Added Proxmox service: ${service.id}`,
    };
  } catch (error) {
    return {
      success: false,
      error: `Failed to add Proxmox service: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}
