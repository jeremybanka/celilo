---
'@celilo/terraform-fake': minor
---

Support `proxmox_vm_qemu` (clone-from-template), with its own type map.

Measured against the real provider rather than guessed, the same way the LXC
surface was: clone, config read-back and PUT, pending-changes polling, guest
power, disk resize, the guest agent's interface list, and delete. Create and
destroy are clean; a re-apply has two known residual diffs (`disk.format` and a
synthesized `startup_shutdown` block) that are provider-schema artifacts rather
than read-back errors.

QEMU has its own type map and its own `cpulimit`-shaped trap, exactly as the
README predicted: `agent` reads as a STRING though its value is `1`, because
Proxmox packs options into it. Coercing it panics in
`config__qemu__guestagent.go` just as failing to coerce `cores` panics in
`config__qemu__cpu.go` — the two errors are mirror images and the fix for one is
the cause of the other.

Two VM-only behaviours the LXC path has no equivalent for: a VM's address is
discovered through the guest agent rather than read from `net0`, and Proxmox
reads disks back in a different form than they are written (`local-lvm:20` in,
`local-lvm:vm-9200-disk-0,size=20G` out — echo the input and the provider reads
a 20GB disk as `0T` and proposes a change on every plan).
