import type { Machine } from '@/types/infrastructure';

/**
 * Extract infrastructure properties from a machine.
 * Translates from TypeScript camelCase to dot notation user-facing format.
 *
 * @param machine - Machine record from database
 * @returns Infrastructure properties with dot notation keys
 */
export function extractMachineProperties(machine: Machine): Record<string, string> {
  return {
    'ip.primary': machine.ipAddress,
    hostname: machine.hostname,
    id: machine.id,
  };
}

/**
 * Extract infrastructure properties from IPAM allocation (Proxmox).
 * Used when container service allocates IP via IPAM before Terraform runs.
 *
 * @param vmid - Proxmox VMID allocated by IPAM
 * @param containerIp - Container IP allocated by IPAM
 * @param hostname - Container hostname
 * @returns Infrastructure properties with dot notation keys
 */
export function extractProxmoxProperties(
  vmid: number,
  containerIp: string,
  hostname: string,
): Record<string, string> {
  return {
    'ip.primary': containerIp,
    hostname: hostname,
    id: vmid.toString(),
  };
}

/**
 * Extract infrastructure properties from Terraform outputs (Digital Ocean).
 * Parses Terraform's JSON output format which can wrap values in objects.
 *
 * @param outputs - Terraform output JSON (from `terraform output -json`)
 * @param hostname - Container hostname
 * @returns Infrastructure properties with dot notation keys
 */
export function extractTerraformProperties(
  outputs: Record<string, unknown>,
  hostname: string,
): Record<string, string> {
  // Terraform output format can be:
  // { "droplet_ip": "203.0.113.42" } OR
  // { "droplet_ip": { "value": "203.0.113.42", "type": "string", "sensitive": false } }

  const unwrapOutput = (value: unknown): string => {
    if (typeof value === 'string') {
      return value;
    }
    if (typeof value === 'object' && value !== null && 'value' in value) {
      const wrapped = value as { value: unknown };
      if (typeof wrapped.value === 'string') {
        return wrapped.value;
      }
      if (typeof wrapped.value === 'number') {
        return wrapped.value.toString();
      }
    }
    throw new Error(`Invalid Terraform output format: ${JSON.stringify(value)}`);
  };

  const dropletIp = outputs.droplet_ip ? unwrapOutput(outputs.droplet_ip) : '';
  const dropletId = outputs.droplet_id ? unwrapOutput(outputs.droplet_id) : '';

  if (!dropletIp || !dropletId) {
    throw new Error(
      'Missing required Terraform outputs: droplet_ip and droplet_id must be defined',
    );
  }

  return {
    'ip.primary': dropletIp,
    hostname: hostname,
    id: dropletId,
  };
}
