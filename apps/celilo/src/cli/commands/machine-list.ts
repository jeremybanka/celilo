/**
 * Machine List Command
 * List all machines in the machine pool
 */

import type { NetworkZone } from '../../db/schema';
import {
  type MachineFilters,
  getModulesOnMachine,
  listMachines,
} from '../../services/machine-pool';
import { celiloIntro } from '../prompts';
import type { CommandResult } from '../types';

/**
 * Handle machine list command
 *
 * @param args - Command arguments (unused)
 * @param flags - Command flags (--zone filter)
 */
export async function handleMachineList(
  _args: string[],
  flags: Record<string, boolean | string> = {},
): Promise<CommandResult> {
  try {
    celiloIntro('Machine Pool');

    // Apply zone filter if provided
    const filters: MachineFilters = {};
    if (flags.zone && typeof flags.zone === 'string') {
      filters.zone = flags.zone as NetworkZone;
    }

    const machines = await listMachines(filters);

    if (machines.length === 0) {
      console.log('No machines in pool.\n');
      console.log('Add a machine:');
      console.log('  celilo machine add');
      return { success: true, message: 'No machines found' };
    }

    console.log('');
    for (const machine of machines) {
      // Derived, not a stored snapshot (celilo#773): this line reported
      // "None (available)" for a machine that was in fact hosting a VERIFIED
      // module, which is the one place an operator would look to check.
      const occupants = getModulesOnMachine(machine.id);
      const assignedText = occupants.length === 0 ? 'None (available)' : occupants.join(', ');

      const roleLabel = machine.role === 'router' ? ' [router]' : '';
      console.log(`${machine.hostname} (${machine.zone})${roleLabel}`);
      console.log(`  IP:       ${machine.ipAddress}`);
      console.log(`  SSH:      ${machine.sshUser}@${machine.ipAddress}`);
      if (machine.role === 'router' && machine.interfaces.length > 1) {
        console.log('  Interfaces:');
        for (const iface of machine.interfaces) {
          console.log(`    ${iface.name}: ${iface.ipAddress} (${iface.zone})`);
        }
      }
      console.log(
        `  Hardware: ${machine.hardware.cpu_cores} cores, ${machine.hardware.memory_mb} MB RAM, ${machine.hardware.disk_gb} GB disk`,
      );
      console.log(`  Assigned: ${assignedText}`);
      if (machine.earmarkedModule) {
        console.log(`  Earmarked: ${machine.earmarkedModule}`);
      }
      console.log('');
    }

    console.log(`Total: ${machines.length} machine${machines.length === 1 ? '' : 's'}\n`);

    return {
      success: true,
      message: `Found ${machines.length} machine(s)`,
    };
  } catch (error) {
    return {
      success: false,
      error: `Failed to list machines: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}
