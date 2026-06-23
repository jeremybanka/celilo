// Generated from manifest.yml by `celilo module types generate`.
// Do not edit by hand. Run the command again after changing `variables.owns`.
// CI enforces this file stays in sync via `celilo module types check`.

/**
 * Configuration shape for the Test Ansible Output module.
 *
 * E2E fixture module. Deploys an Ansible role that runs 25 one-second sleep tasks so the harness can assert ansible task output streams in real time (packages/e2e/tests-integration/ansible-output.test.ts). Not a real application.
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
export type TestAnsibleOutputConfig = {
  // Module-owned variables (from variables.owns)
  /** Proxmox VM ID (auto-allocated by IPAM; not needed for machine deployments) */
  vmid?: number;
  /** Proxmox node (auto-derived from container service; not needed for machine deployments) */
  target_node?: string;
  /** LXC template path (auto-derived from container service) */
  lxc_template?: string;
  /** Container IP in CIDR format (auto-allocated by IPAM) */
  target_ip?: string;
  /** Gateway IP (auto-derived from zone configuration) */
  gateway?: string;
  /** VLAN tag (auto-derived from zone configuration) */
  vlan?: number;
  /** Hostname (used for DNS and Ansible inventory) */
  hostname: string;
};
