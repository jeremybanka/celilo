# @celilo/terraform-fake

## 0.3.1

### Patch Changes

- 85a44f7: The Proxmox fake reads an LXC's disks back as VOLUME REFERENCES, the way real
  Proxmox does, instead of echoing the allocation request.

  A create sends `mp0=local-lvm:10` meaning "give me 10GB"; a read returns
  `local-lvm:vm-201-disk-1,size=10G`. Echoing the request handed the Terraform
  provider a volume whose file component was the size, and it does not report that
  as a bad value — it fails a type assertion:

      Error: mountpoint.0.file: '' expected type 'string', got unconvertible
             type 'int', value: '10'

  raised at PLAN time, after the guest has been created. So the container is
  running and `terraform state list` shows the resource while the deploy reports
  failure with no error text attached to the apply, which reads as an
  infrastructure timeout and is not one.

  Nothing had exercised it: `rootfs` alone happens to survive the echo, and
  authentik is the first module in the tree to declare a `mountpoint`. Any
  module with one was undeployable through a container service.

  `rootfs` now materializes too (as `disk-0`), matching production.

## 0.3.0

### Minor Changes

- 0c30ec5: Serve the appliance catalog and an (empty) QEMU listing.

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

- d756b1c: Support `proxmox_vm_qemu` (clone-from-template), with its own type map.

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

## 0.2.0

### Minor Changes

- 391f5bd: New package: a fake Proxmox API you can point a real Terraform provider at.

  Not a mock that returns 200. It holds state, so an `apply` creates, a second
  `apply` reports no changes, and a `destroy` removes — the part that catches
  bugs, because a fake that always says yes lets a broken plan look like a working
  one. Verified end to end against `telmate/proxmox@3.0.2-rc07` and Terraform
  1.7.1.

  The endpoint list is not a reading of the API docs; it is what the provider and
  one production consumer were observed to call across a full lifecycle, captured
  by pointing the real provider at a logging server. That found four things no
  amount of reading would have:

  - the LXC config read-back must be re-typed, because the provider type-asserts
    without the comma-ok form and a verbatim echo panics the plugin;
  - `cpulimit` is semantically a number but read as a string, so "coerce anything
    numeric-looking" panics the other way;
  - `/cluster/resources` must honour `?type=`, since the provider reads `vmid` as
    a float on every row and a node row has none;
  - the provider's first call is `/access/users`, not `/version`, and it looks up
    its own token's user there.

  Provisioning is a caller-supplied callback, so the package stays free of
  environment-specific machinery — Docker, networks, SSH keys and naming
  conventions belong to the consumer.
