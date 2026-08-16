/**
 * `@celilo/terraform-fake` — fake infrastructure backends you can point a real
 * Terraform provider at.
 *
 * Proxmox is the first. The handlers are not a reading of the API docs; they are
 * what `telmate/proxmox` and one production consumer were observed to call
 * across a full create / no-op re-apply / destroy lifecycle, including the two
 * response shapes that panic the provider if you get them wrong.
 */
export { createProxmoxFake } from './proxmox/server';
export type { ProxmoxFake, ProxmoxFakeOptions } from './proxmox/server';
export { createProxmoxHandlers, userFromAuth } from './proxmox/handlers';
export type { HandlerOptions, Provisioner } from './proxmox/handlers';
export {
  DuplicateGuestError,
  FakeState,
  type GuestKind,
  type GuestRecord,
  type GuestStatus,
  type NodeSpec,
  type StorageSpec,
} from './proxmox/state';
export {
  NUMERIC_LXC_CONFIG_KEYS,
  NUMERIC_QEMU_CONFIG_KEYS,
  qemuReadBackConfig,
  typeLxcConfig,
  typeQemuConfig,
} from './proxmox/config-types';
