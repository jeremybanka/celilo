---
'@celilo/terraform-fake': minor
---

Serve the appliance catalog and an (empty) QEMU listing.

`service add proxmox` offers a template CHOICE from `/nodes/{n}/aplinfo`, and
probes `/nodes/{n}/qemu` for VM templates. Without those routes the command still
completes — it falls back to asking for a filename, and treats a failed probe as
"no templates" — but the fallback is the degraded path, so a rig that only ever
exercises the fallback never tests the one operators actually see.

`aplinfo` returns the canonical filename including its revision, because that is
the string `pveam download` accepts and constructing it by hand is a known
foot-gun. The QEMU listing is deliberately empty: `proxmox_vm_qemu` is out of
scope, but a MISSING route reads as a failed probe rather than as "there are
none", and those are different things to the caller.
