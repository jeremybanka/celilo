/**
 * Service Add Digital Ocean Command
 * Configure a Digital Ocean VPS service
 */

import * as p from '@clack/prompts';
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
 * Handle service add digitalocean command
 *
 * @param args - Command arguments (unused for interactive mode)
 * @param flags - Command flags
 */
export async function handleServiceAddDigitalOcean(
  _args: string[],
  _flags: Record<string, boolean | string> = {},
): Promise<CommandResult> {
  try {
    conductorIntro('Add Digital Ocean VPS Service');

    // Prompt for service configuration
    const name = await promptText({
      message: 'Human-readable name:',
      defaultValue: 'Digital Ocean VPS',
      placeholder: 'Digital Ocean VPS',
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
      initialValues: ['external' as NetworkZone], // Digital Ocean is typically for external-facing services
    });

    if (p.isCancel(zones)) {
      p.cancel('Operation cancelled');
      return { success: false, error: 'Cancelled by user' };
    }

    console.log('\nDigital Ocean Configuration');
    console.log('──────────────────────────');

    const apiToken = await promptPassword({
      message: 'API Token (Personal Access Token):',
      validate: validateRequired('API token'),
    });

    const defaultRegion = await promptText({
      message: 'Default region:',
      defaultValue: 'nyc3',
      placeholder: 'nyc3',
      validate: validateRequired('Region'),
    });

    const defaultSize = await promptText({
      message: 'Default droplet size:',
      defaultValue: 's-1vcpu-1gb',
      placeholder: 's-1vcpu-1gb',
      validate: validateRequired('Droplet size'),
    });

    const defaultImage = await promptText({
      message: 'Default image:',
      defaultValue: 'ubuntu-22-04-x64',
      placeholder: 'ubuntu-22-04-x64',
      validate: validateRequired('Image'),
    });

    // Store the service first so we can test it
    const service = await addContainerService({
      name,
      providerName: 'digitalocean',
      zones: zones as NetworkZone[],
      apiCredentials: {
        api_token: apiToken,
      },
      providerConfig: {
        default_region: defaultRegion,
        default_size: defaultSize,
        default_image: defaultImage,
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
        `Service '${service.serviceId}' (${name}) added and verified successfully!\n\nService ID: ${service.serviceId}\n\nNext steps:\n  - Generate module: conductor module generate <module-id>\n  - List services: conductor service list`,
      );
    }

    return {
      success: true,
      message: `Added Digital Ocean service: ${service.id}`,
    };
  } catch (error) {
    return {
      success: false,
      error: `Failed to add Digital Ocean service: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}
