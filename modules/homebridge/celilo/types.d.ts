// Generated from manifest.yml by `celilo module types generate`.
// Do not edit by hand. Run the command again after changing `variables.owns`.
// CI enforces this file stays in sync via `celilo module types check`.

/**
 * Configuration shape for the Homebridge module.
 *
 * HomeKit bridge for smart home devices (VeSync, Leviton, Lutron, TP-Link, Tuya)
 *
 * Fields are derived from `variables.owns` and `variables.imports` in the
 * module manifest. Optional fields (marked with `?`) correspond to variables
 * that are neither `required: true` nor have a `default:` value.
 *
 * Emitted as a `type` alias rather than an `interface` so it satisfies the
 * `Record<string, unknown>` constraint on `defineHook<Config>`: TypeScript
 * gives type aliases an implicit index signature but withholds one from
 * interfaces (which can be declaration-merged). See v2/issues.
 */
export type HomebridgeConfig = {
  // Module-owned variables (from variables.owns)
  /** Proxmox VM ID (auto-allocated by IPAM; not needed for machine deployments) */
  vmid?: number;
  /** Proxmox node for VM/LXC deployment (auto-derived from container service, not needed for machine deployments) */
  target_node?: string;
  /** LXC template path (auto-derived from container service, not needed for machine deployments) */
  lxc_template?: string;
  /** IP address for container in CIDR format (auto-allocated by IPAM) */
  target_ip?: string;
  /** Gateway IP address (auto-derived from zone configuration) */
  gateway?: string;
  /** VLAN tag for network (auto-derived from zone configuration) */
  vlan?: number;
  /** Container hostname (used for DNS and Ansible inventory) */
  hostname: string;
  /** Homebridge bridge name */
  bridge_name: string;
  /** Homebridge bridge MAC address (format XX:XX:XX:XX:XX:XX) */
  bridge_username: string;
  /** Homebridge bridge port */
  bridge_port: number;
  /** HomeKit PIN code (format XXX-XX-XXX) */
  bridge_pin: string;
};
