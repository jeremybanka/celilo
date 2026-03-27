import type { Plugin } from '../db/schema';
import type { PluginManifest } from '../manifest/schema';
import type {
  InfrastructureSelection,
  Machine,
  ResourceRequirements,
} from '../types/infrastructure';
import { listContainerServices } from './container-service';
import { getPluginResourcesOnMachine, listMachines } from './machine-pool';

/**
 * Infrastructure selection error
 */
export class InfrastructureError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InfrastructureError';
  }
}

/**
 * Extract resource requirements from plugin manifest
 */
function getResourceRequirements(plugin: Plugin): ResourceRequirements {
  const manifest = plugin.manifestData as PluginManifest;

  // Check for resources.machine
  const resources = manifest.resources?.machine;

  if (!resources) {
    throw new InfrastructureError(
      `Plugin ${plugin.id} manifest missing resources.machine configuration`,
    );
  }

  if (!resources.zone) {
    throw new InfrastructureError(
      `Plugin ${plugin.id} manifest missing resources.machine.zone field`,
    );
  }

  return {
    cpu: resources.cpu ?? 1,
    memory: resources.memory ?? 1024,
    disk: resources.disk ?? 10,
    storage: resources.storage,
    zone: resources.zone,
  };
}

/**
 * Check if a machine has capacity for the given requirements
 */
async function machineHasCapacity(
  machine: Machine,
  requirements: ResourceRequirements,
): Promise<boolean> {
  // Get already-allocated resources
  const allocated = await getPluginResourcesOnMachine(machine.id);

  // Calculate remaining capacity
  const remainingCpu = machine.hardware.cpu_cores - allocated.cpu;
  const remainingMemory = machine.hardware.memory_mb - allocated.memory;
  const remainingDisk = machine.hardware.disk_gb - allocated.disk;

  // Check if machine has enough remaining resources
  return (
    remainingCpu >= requirements.cpu &&
    remainingMemory >= requirements.memory &&
    remainingDisk >= requirements.disk
  );
}

/**
 * Select infrastructure for a plugin
 * Priority: Container services first, then machine pool
 */
export async function selectInfrastructure(plugin: Plugin): Promise<InfrastructureSelection> {
  const requirements = getResourceRequirements(plugin);
  const zone = requirements.zone;
  const pluginId = plugin.id;

  // 0. Check for earmarked machines first (highest priority)
  const earmarkedMachines = await listMachines({ zone });
  const earmarked = earmarkedMachines.find((m) => m.earmarkedPlugin === pluginId);
  if (earmarked) {
    return {
      type: 'machine',
      machineId: earmarked.id,
    };
  }

  // 1. Check container services (preferred over generic machines)
  const allServices = await listContainerServices({ zones: [zone] });

  // Filter to only verified services
  const verifiedServices = allServices.filter((service) => service.verified);

  if (verifiedServices.length > 0) {
    // Use first available verified service
    // TODO: Add load balancing, cost optimization, service preference
    const service = verifiedServices[0];
    return {
      type: 'container_service',
      serviceId: service.id,
    };
  }

  // 2. Fall back to machine pool
  const allMachines = await listMachines({ zone });

  // Filter to machines with sufficient capacity, excluding earmarked machines for other plugins
  const availableMachines: Machine[] = [];
  for (const machine of allMachines) {
    // Skip machines earmarked for a different plugin
    if (machine.earmarkedPlugin && machine.earmarkedPlugin !== pluginId) {
      continue;
    }
    if (await machineHasCapacity(machine, requirements)) {
      availableMachines.push(machine);
    }
  }

  if (availableMachines.length > 0) {
    // Use first available machine
    // TODO: Add load balancing, resource optimization
    const machine = availableMachines[0];
    return {
      type: 'machine',
      machineId: machine.id,
    };
  }

  // 3. No infrastructure available
  throw new InfrastructureError(
    `No infrastructure available for zone '${zone}'. Configure a container service with 'conductor service add' or add a machine with 'conductor machine add'.`,
  );
}
