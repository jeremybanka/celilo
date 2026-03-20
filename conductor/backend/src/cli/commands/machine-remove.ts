/**
 * Machine Remove Command
 * Remove a machine from the machine pool
 */

import * as p from '@clack/prompts';
import { getMachineByHostname, removeMachine } from '../../services/machine-pool';
import { conductorIntro, conductorOutro } from '../prompts';
import type { CommandResult } from '../types';

/**
 * Handle machine remove command
 *
 * @param args - Command arguments [hostname]
 * @param flags - Command flags (--force)
 */
export async function handleMachineRemove(
  args: string[],
  flags: Record<string, boolean | string> = {},
): Promise<CommandResult> {
  try {
    conductorIntro('Remove Machine');

    // Get hostname from args
    const hostname = args[0];
    if (!hostname) {
      return {
        success: false,
        error: 'Hostname is required\n\nUsage: conductor machine remove <hostname>',
      };
    }

    // Verify machine exists
    const machine = await getMachineByHostname(hostname);
    if (!machine) {
      return {
        success: false,
        error: `Machine not found: ${hostname}`,
      };
    }

    // Check for assigned plugins
    if (machine.assignedPluginIds.length > 0) {
      console.log(
        `\nError: Machine '${hostname}' has ${machine.assignedPluginIds.length} assigned plugin(s):`,
      );
      for (const pluginId of machine.assignedPluginIds) {
        console.log(`  - ${pluginId}`);
      }
      console.log('\nPlugins must be unassigned or shut down before removing the machine.\n');

      return {
        success: false,
        error: 'Cannot remove machine with assigned plugins',
      };
    }

    // Confirm deletion
    if (!flags.force) {
      const confirmed = await p.confirm({
        message: `Remove machine '${hostname}' (${machine.ipAddress})?`,
        initialValue: false,
      });

      if (p.isCancel(confirmed) || !confirmed) {
        p.cancel('Operation cancelled');
        return { success: false, error: 'Cancelled by user' };
      }
    }

    // Remove the machine
    await removeMachine(machine.id);

    conductorOutro(`Machine '${hostname}' removed successfully!`);

    return {
      success: true,
      message: `Removed machine: ${hostname}`,
    };
  } catch (error) {
    return {
      success: false,
      error: `Failed to remove machine: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}
