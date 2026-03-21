/**
 * Service Add Proxmox Command
 * Configure a Proxmox container service
 */

import * as p from '@clack/prompts';
import { buildProxmoxApiUrl } from '../../api-clients/proxmox';
import type { NetworkZone } from '../../db/schema';
import {
  addContainerService,
  testConnection as testServiceConnection,
  updateVerificationStatus,
} from '../../services/container-service';
import { conductorIntro, conductorOutro, promptPassword, promptText } from '../prompts';
import type { CommandResult } from '../types';
import { validateRequired } from '../validators';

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

    const ipAddress = await promptText({
      message: 'Proxmox IP address:',
      placeholder: 'e.g., 192.168.1.100 or proxmox.local',
      validate: validateRequired('IP address'),
    });

    const port = await promptText({
      message: 'Proxmox API port:',
      defaultValue: '8006',
      placeholder: '8006',
      validate: (value): string | Error | undefined => {
        // validateRequired returns undefined for valid inputs (including undefined with defaults)
        const requiredError = validateRequired('Port')(value);
        if (requiredError !== undefined) return requiredError;

        // If value is undefined, default will be used - that's valid
        if (value === undefined) return undefined;

        const portNum = Number(value);
        if (Number.isNaN(portNum) || portNum < 1 || portNum > 65535) {
          return 'Port must be a number between 1 and 65535';
        }
        return undefined;
      },
    });

    // Build the full API URL
    const apiUrl = buildProxmoxApiUrl(ipAddress, Number(port));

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

    // Store the service first so we can test it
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

    // Test connection
    console.log('\nTesting connection...');
    const testResult = await testServiceConnection(service);
    await updateVerificationStatus(service.id, testResult);

    if (!testResult.success) {
      console.log(`✗ Connection test failed: ${testResult.message}`);
      console.log(
        '\nService saved but not verified. The service will not be used until verification succeeds.',
      );

      conductorOutro(
        `Service '${service.serviceId}' (${name}) added but not verified.\n\nNext steps:\n  - Fix the connection issue\n  - Re-verify: conductor service verify ${service.serviceId}\n  - Check status: conductor service list`,
      );
    } else {
      console.log(`✓ ${testResult.message}`);

      conductorOutro(
        `Service '${service.serviceId}' (${name}) added and verified successfully!\n\nService ID: ${service.serviceId}\n\nNext steps:\n  - Generate plugin: conductor plugin generate <plugin-id>\n  - List services: conductor service list`,
      );
    }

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
