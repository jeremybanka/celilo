# Cloud-init VM template on Proxmox

celilo modules that declare `requires.system.type: vm` are provisioned by
**cloning a cloud-init Ubuntu template** on the Proxmox node (`proxmox_vm_qemu`'s
`clone` argument resolves from the service's `vm_template`). This is the VM
analogue of the LXC `ostemplate` — except an LXC template is a downloadable
tarball, while a cloud-init VM template must be **built once per node** (or once
on shared storage). See `apps/celilo/designs/VM_INFRA_TYPE.md` for the why.

> **You do not bake any credentials, IP, or SSH keys into the template.** celilo's
> terraform sets `ipconfig0` (IP + gateway), `sshkeys` (the fleet key), `ciuser`,
> and `nameserver` at *clone* time. The template is a blank cloud-init base.

## Building the template

`celilo service add proxmox` handles template creation automatically:

1. After you enter credentials and the target node, celilo queries the Proxmox API
   for existing VM templates on that node.
2. If templates are found, the interview presents them for selection (or offers to
   build a new one).
3. If no templates exist, celilo offers to build one now — Ubuntu 24.04 Noble,
   `ubuntu-2404-cloudinit`.

The build runs entirely via the Proxmox REST API (requires PVE 7.2+) — no SSH to
the Proxmox node is required:

1. Find ISO-capable storage on the node.
2. Find a free template VMID (≥ 9000, outside celilo's IPAM range).
3. Download the Ubuntu 24.04 cloud image to ISO storage (~600 MB, 2–5 min).
4. Create a VM with the cloud image imported as its boot disk plus a cloud-init
   CDROM drive (~30 s).
5. Convert the VM to a template (~5 s).

The finished template is a blank cloud-init base — no credentials, IP, or SSH
keys baked in. celilo's terraform sets those at clone time (`ipconfig0`, `sshkeys`,
`ciuser`, `nameserver`).

## qemu-guest-agent

qemu-guest-agent is strongly recommended — without it, Proxmox can't report the
VM's IP and celilo's SSH-wait falls back to the IPAM-allocated address only. The
agent is available as a cloud-init package (`qemu-guest-agent`) and can be
installed as a cloud-init runcmd in terraform at clone time.

## Notes

- **VMID hygiene:** template VMIDs stay ≥ 9000, outside celilo's IPAM range
  (200+), so a template can never collide with a deployed system. No IPAM
  expansion is needed — the ranges are disjoint by design.

- **Storage:** the import storage, the cloud-init drive, and the service's
  `storage` field should be the same pool (or one reachable from the target node).
  celilo clones `full_clone = true`, so a full copy is made per VM.

- **Arch:** the builder runner is amd64; the cloud image must match the node's
  architecture (use `arm64` images on an arm64 node).

- **Updates:** rebuild the template periodically for base-image security patches;
  bump the name (e.g. `ubuntu-2404-cloudinit-2026q3`) and repoint `vm_template`
  in the service config so in-flight clones aren't disrupted. See celilo#194 (periodic cloud-init template refresh) for
  automated template refresh.
