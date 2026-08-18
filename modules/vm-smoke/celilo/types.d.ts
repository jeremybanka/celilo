// Generated from manifest.yml by `celilo module types generate`.
// Do not edit by hand. Run the command again after changing `variables.owns`.
// CI enforces this file stays in sync via `celilo module types check`.

/**
 * Configuration shape for the VM Smoke Test module.
 *
 * Throwaway module that proves celilo's generic `type: vm` deploy path end-to-end (ISS-0129 step 1 / FORGEJO_BUILDER_VM.md D1). A minimal qemu VM cloned from a cloud-init template, reached by Ansible, marked VERIFIED — no capabilities, no Docker, no registration. It isolates celilo's VM mechanics (template clone → cloud-init SSH key + network → Ansible reach) from any module-specific concern, so a later forgejo-builder VM failure is unambiguously module-specific. Deploy it, confirm VERIFIED, then `module remove` (destroys the VM). Also seeds a future type:vm-deploy regression fixture.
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
export type VmSmokeConfig = {
  // Module-owned variables (from variables.owns)
  /** Gateway IP address (auto-derived from zone configuration) */
  gateway?: string;
  /** VLAN tag for network (auto-derived from zone configuration) */
  vlan?: number;
  /** Proxmox node for VM deployment (auto-derived from container service) */
  target_node?: string;
  /** Cloud-init VM template to clone (auto-derived from the container service's vm_template). Built once per node — see reference/PROXMOX_VM_TEMPLATE.md. Required: deploying against a service with no VM template configured fails loudly. */
  vm_template: string;
  /** VM hostname */
  hostname: string;
};
