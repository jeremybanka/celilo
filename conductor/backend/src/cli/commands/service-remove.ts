/**
 * Service Remove Command
 * Remove a container service
 */

import * as p from '@clack/prompts';
import { eq } from 'drizzle-orm';
import { getDb } from '../../db/client';
import { pluginInfrastructure } from '../../db/schema';
import {
  getContainerServiceByServiceId,
  removeContainerService,
} from '../../services/container-service';
import { conductorIntro, conductorOutro } from '../prompts';
import type { CommandResult } from '../types';

/**
 * Handle service remove command
 *
 * @param args - Command arguments [service-id]
 * @param flags - Command flags (--force)
 */
export async function handleServiceRemove(
  args: string[],
  flags: Record<string, boolean | string> = {},
): Promise<CommandResult> {
  try {
    conductorIntro('Remove Container Service');

    // Get service ID from args
    const serviceId = args[0];
    if (!serviceId) {
      return {
        success: false,
        error: 'Service ID is required\n\nUsage: conductor service remove <service-id>',
      };
    }

    // Verify service exists
    const service = await getContainerServiceByServiceId(serviceId);
    if (!service) {
      return {
        success: false,
        error: `Service not found: ${serviceId}`,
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
        message: `Remove service '${service.serviceId}' (${service.name})?`,
        initialValue: false,
      });

      if (p.isCancel(confirmed) || !confirmed) {
        p.cancel('Operation cancelled');
        return { success: false, error: 'Cancelled by user' };
      }
    }

    // Remove the service
    await removeContainerService(service.id);

    conductorOutro(`Service '${service.serviceId}' (${service.name}) removed successfully!`);

    return {
      success: true,
      message: `Removed service: ${service.serviceId}`,
    };
  } catch (error) {
    return {
      success: false,
      error: `Failed to remove service: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}
