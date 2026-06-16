# Building the cloud-init VM template (operator runbook)

celilo modules that declare `requires.system.type: vm` are provisioned by
**cloning a cloud-init Ubuntu template** on the Proxmox node (`proxmox_vm_qemu`'s
`clone` argument resolves from the service's `vm_template`). This is the VM
analogue of the LXC `ostemplate` — except an LXC template is a downloadable
tarball, while a cloud-init VM template must be **built once per node** (or once
on shared storage). This runbook is that one-time build. See
`apps/celilo/designs/VM_INFRA_TYPE.md` for the why.

> **You do not bake any credentials, IP, or SSH keys into the template.** celilo's
> terraform sets `ipconfig0` (IP + gateway), `sshkeys` (the fleet key), `ciuser`,
> and `nameserver` at *clone* time. The template is a blank cloud-init base.

## Build it (`qm`, on the Proxmox node as root)

```bash
# 1. Download the Ubuntu 22.04 cloud image.
cd /var/lib/vz/template/iso
wget https://cloud-images.ubuntu.com/jammy/current/jammy-server-cloudimg-amd64.img

# 2. (Recommended) bake in qemu-guest-agent so celilo can read the VM's IP and
#    know when it is up. Needs libguestfs-tools (`apt install libguestfs-tools`).
virt-customize -a jammy-server-cloudimg-amd64.img --install qemu-guest-agent

# 3. Create the VM shell. Use a VMID OUTSIDE celilo's IPAM range — celilo
#    allocates container/VM IDs from 200 up, so reserve e.g. 9000 for templates.
qm create 9000 --name ubuntu-2204-cloudinit --memory 2048 --cores 2 \
  --net0 virtio,bridge=vmbr0 --scsihw virtio-scsi-pci

# 4. Import the cloud image as the boot disk (match your service's `storage`).
qm importdisk 9000 jammy-server-cloudimg-amd64.img local-lvm
qm set 9000 --scsi0 local-lvm:vm-9000-disk-0

# 5. Add a cloud-init drive + boot / serial-console / agent settings.
qm set 9000 --ide2 local-lvm:cloudinit
qm set 9000 --boot c --bootdisk scsi0
qm set 9000 --serial0 socket --vga serial0
qm set 9000 --agent enabled=1

# 6. Convert it to a template.
qm template 9000
```

The **template name** (`ubuntu-2204-cloudinit` above) is what celilo clones.

## Point celilo at it

The Proxmox container-service config carries a `vm_template` field (the VM
analogue of `lxc_template`). Set it to the template name — the Proxmox service-add
interview prompts for the VM template once you have one built (FORGEJO_CI_PUBLISH
Phase 2 / VM_INFRA_TYPE step 6). A VM module declares `vm_template` as a
**required** infrastructure variable, so deploying one against a service that has
no VM template configured fails loudly with a clear message — never a silent
empty clone.

## Notes

- **VMID hygiene:** keep template VMIDs out of the 200+ range celilo's IPAM
  allocates from, so a template can never collide with a deployed system.
- **Storage:** the import storage, the `--ide2` cloud-init drive, and the
  service's `storage` field should be the same pool (or one reachable from the
  target node). celilo clones `full_clone = true`, so a full copy is made per VM.
- **qemu-guest-agent** is strongly recommended — without it, Proxmox can't report
  the VM's IP and celilo's SSH-wait falls back to the IPAM-allocated address only.
- **Arch:** the builder runner is amd64; the cloud image must match the node's
  architecture (use `arm64` images on an arm64 node).
- **Updates:** rebuild the template periodically for base-image security patches;
  bump the name (e.g. `ubuntu-2204-cloudinit-2026q3`) and repoint `vm_template` so
  in-flight clones aren't disrupted.
