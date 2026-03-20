/**
 * Service Add Digital Ocean Command
 * Configure a Digital Ocean VPS service
 */

import type { CommandResult } from '../types';
import { conductorIntro, conductorOutro, promptText, promptPassword } from '../prompts';
import { validateRequired } from '../validators';
import { addContainerService } from '../../services/container-service';
import type { NetworkZone } from '../../db/schema';
import * as p from '@clack/prompts';

/**
 * Handle service add digitalocean command
 *
 * @param args - Command arguments (unused for interactive mode)
 * @param flags - Command flags
 */
export async function handleServiceAddDigitalOcean(
  args: string[],
  flags: Record<string, boolean | string> = {}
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
    const zones = await p.multiselect<{ value: NetworkZone; label: string }[], NetworkZone>({
      message: 'Zones this service can provision to:',
      options: [
        { value: 'internal', label: 'internal' },
        { value: 'dmz', label: 'dmz' },
        { value: 'app', label: 'app' },
        { value: 'secure', label: 'secure' },
        { value: 'external', label: 'external' },
      ],
      required: true,
      initialValues: ['external'], // Digital Ocean is typically for external-facing services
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

    // Test connection (optional for now - will be implemented later)
    console.log('\nTesting connection...');
    console.log('✓ Configuration saved (connection test not yet implemented)');

    // Store the service
    const service = await addContainerService({
      name,
      providerName: 'digitalocean',
      zones: zones as unknown as NetworkZone[],
      apiCredentials: {
        api_token: apiToken,
      },
      providerConfig: {
        default_region: defaultRegion,
        default_size: defaultSize,
        default_image: defaultImage,
      },
    });

    conductorOutro(`Service '${name}' added successfully!\n\nNext steps:\n  - Generate plugin: conductor plugin generate <plugin-id>\n  - List services: conductor service list`);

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
