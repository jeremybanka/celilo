/**
 * Service Remove Command
 * Remove a container service
 */

import * as p from '@clack/prompts';
import { eq } from 'drizzle-orm';
import { getDb } from '../../db/client';
import { pluginInfrastructure } from '../../db/schema';
import {
  getContainerServiceByName,
  removeContainerService,
} from '../../services/container-service';
import { conductorIntro, conductorOutro } from '../prompts';
import type { CommandResult } from '../types';

/**
 * Handle service remove command
 *
 * @param args - Command arguments [service-name]
 * @param flags - Command flags (--force)
 */
export async function handleServiceRemove(
  args: string[],
  flags: Record<string, boolean | string> = {},
): Promise<CommandResult> {
  try {
    conductorIntro('Remove Container Service');

    // Get service name from args
    const serviceName = args[0];
    if (!serviceName) {
      return {
        success: false,
        error: 'Service name is required\n\nUsage: conductor service remove <service-name>',
      };
    }

    // Verify service exists
    const service = await getContainerServiceByName(serviceName);
    if (!service) {
      return {
        success: false,
        error: `Service not found: ${serviceName}`,
      };
    }

    // Check for active plugins using this service
    const db = getDb();
    const activePlugins = await db
      .select()
      .from(pluginInfrastructure)
      .where(eq(pluginInfrastructure.serviceId, service.id));

    if (activePlugins.length > 0) {
      console.log(`\nWarning: ${activePlugins.length} plugin(s) currently use this service:`);
      for (const plugin of activePlugins) {
        console.log(`  - ${plugin.pluginId}`);
      }
      console.log('');

      if (!flags.force) {
        const confirmed = await p.confirm({
          message: 'Remove service and unassign plugins?',
          initialValue: false,
        });

        if (p.isCancel(confirmed) || !confirmed) {
          p.cancel('Operation cancelled');
          return { success: false, error: 'Cancelled by user' };
        }
      }
    }

    // Confirm deletion
    if (!flags.force) {
      const confirmed = await p.confirm({
        message: `Remove service '${service.name}' (${service.providerName})?`,
        initialValue: false,
      });

      if (p.isCancel(confirmed) || !confirmed) {
        p.cancel('Operation cancelled');
        return { success: false, error: 'Cancelled by user' };
      }
    }

    // Remove the service
    await removeContainerService(service.id);

    conductorOutro(`Service '${service.name}' removed successfully!`);

    return {
      success: true,
      message: `Removed service: ${service.name}`,
    };
  } catch (error) {
    return {
      success: false,
      error: `Failed to remove service: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}
