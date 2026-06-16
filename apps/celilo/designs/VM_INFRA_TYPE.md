# VM infrastructure type — Proxmox qemu VMs alongside LXC

> **Status:** In progress 2026-06-16. Steps 1 (discriminator), 2 (generator), 4
> (vm_template resolution) **committed**; step 3 (template) documented below; steps
> 5–6 (operator doc + the VM-typed builder module) remain. Prerequisite for the
> Forgejo CI `builder` (FORGEJO_CI_PUBLISH.md, D-C).

## Context

celilo provisions Proxmox **LXCs** only — 36 `proxmox_lxc` blocks, zero real VMs
(the one `proxmox_vm` in the tree is a test fixture). The Forgejo CI **builder**
needs a real-kernel **Docker host**: hermetic per-build clean rooms (so we never
ask "which `celilo-cli` am I building *with*?") plus nightly cele2e's 15-container
topology. Docker-in-LXC is fiddly; a VM is clean. So celilo needs to provision
Proxmox **qemu VMs**. The builder is the first consumer; the capability is reusable
(any Docker / kernel-module workload).

## The good news: celilo's core is already type-agnostic

A full trace of the LXC path (service → terraform → IP → DNS → ansible) shows the
infra type is baked in at only a few seams:

- **Agnostic — reused unchanged:** infrastructure-selection (provider-based — it
  doesn't know LXC vs VM), IPAM (vmid + IP allocation — a VM reuses the same
  table), variable resolution (Proxmox detection is by `providerName`, not resource
  type), SSH-wait + ansible (a VM is just an SSH-able box), deployed-systems
  recording. `terraform-safety.ts` already whitelists `proxmox_vm`.
- **LXC-specific — the actual work:**
  1. Module terraform templates hardcode `resource "proxmox_lxc"`.
  2. `injectProxmoxLxcDns()` matches `proxmox_lxc` + injects the LXC-only
     `nameserver` attribute (and the ISS-0055/0089 `ignore_changes`).
  3. A VM gets IP / DNS / SSH-key via **cloud-init**, not the LXC network +
     nameserver block — the one genuinely new mechanism.

This is a contained feature, not a core rework.

## Design decisions

### 1. How a module declares it wants a VM

**Settled:** a discriminator on `requires.system` — `type: lxc | vm` (default
`lxc`, so every existing module is unchanged). A module that wants a VM **declares
it explicitly** in its manifest; celilo never infers the type.

### 2. The VM terraform block (cloud-init)

A VM is `resource "proxmox_vm_qemu"` that **clones a cloud-init template**. Every
value it needs already resolves on the LXC path **except the clone source** — the
one new infrastructure variable, `$self:vm_template` (the VM analogue of
`$self:lxc_template`; added in step 4). `nameserver` is *injected* by celilo
(`injectProxmoxDns`), not author-written — same as for an LXC.

Worked example. The celilo-variable → cloud-init-field mapping is the load-bearing
part (all verified to resolve); confirm the exact telmate 3.x block nesting
(`cpu {}`, disk slots) with `terraform validate` when the first builder deploys:

```hcl
resource "proxmox_vm_qemu" "builder" {
  target_node = "$self:target_node"
  name        = "$self:hostname"
  clone       = "$self:vm_template"     # NEW infra var — the cloud-init template
  full_clone  = true
  onboot      = true

  vmid   = $infra:main.vmid
  memory = $self:requires.system.memory
  cpu { cores = $self:requires.system.cpu }

  disk {
    slot    = "scsi0"
    type    = "disk"
    storage = "$self:requires.system.storage"
    size    = "${self:requires.system.disk}G"
  }
  disk {
    slot    = "ide2"
    type    = "cloudinit"
    storage = "$self:requires.system.storage"
  }

  network {
    id     = 0
    model  = "virtio"
    bridge = "$system:network.bridge"
    tag    = $system:network.dmz.vlan
  }

  # cloud-init: static IP+gw, deploy user, fleet key. `nameserver` is injected.
  ipconfig0 = "ip=$infra:main.cidr,gw=$system:network.dmz.gateway"
  ciuser    = "root"
  sshkeys   = <<-EOT
    $system:ssh.public_key
  EOT
}
```

### 3. DNS injection

**Settled:** generalize `injectProxmoxLxcDns` into one `injectProxmoxDns` that
branches by the resource type it matched. For a VM the DNS goes in the cloud-init
`nameserver`, and the `ignore_changes` covers the VM's ForceNew fields (clone,
disk) rather than the LXC's (`network[0].hwaddr`, `rootfs[0].volume`).

### Prerequisite: a cloud-init VM template on the node

`proxmox_vm_qemu` clones a template. A **cloud-init-ready Ubuntu template** must
pre-exist on the Proxmox node — exactly analogous to the LXC `ostemplate` that must
exist today. **Settled:** the operator builds it once (documented helper),
mirroring how LXC templates already work — celilo doesn't grow into a VM-template
builder.

## Implementation plan

1. **Manifest** — `requires.system.type` discriminator. ✅ committed.
2. **Generator** — `injectProxmoxLxcDns` → `injectProxmoxDns`; handles
   `proxmox_vm_qemu` with the VM ForceNew `ignore_changes`. ✅ committed.
3. **VM terraform template pattern** — the worked example above. Lands as a real
   `main.tf.tpl` in the first consumer (step 6).
4. **Variable resolution** — done: everything a VM cloud-init needs already
   resolved (cidr, zone gateway, fleet key) except the clone source; added
   `vm_template` to the Proxmox provider config + `extractProxmoxProperties`. ✅ committed.
5. **Operator doc** — `v2/PROXMOX_VM_TEMPLATE.md`, the one-time `qm` recipe for
   the cloud-init template + pointing celilo's `vm_template` at it. ✅ committed.
6. **First consumer** — a **separate** VM-typed builder module
   (`requires.system.type: vm`), *not* the light runner — one type per module, per
   decision 1. VM + Docker + the release / nightly-cele2e jobs (FORGEJO_CI_PUBLISH
   Phase 2).

## What's reused (no change)

infrastructure-selection, IPAM, SSH-wait, ansible, deployed-systems recording, and
`terraform-safety.ts` (already allows `proxmox_vm`).

## Testing

- **Unit:** discriminator parsing; `injectProxmoxDns` against a `proxmox_vm_qemu`
  block (golden file).
- **e2e:** the builder VM is the real test — covered by the FORGEJO_CI_PUBLISH
  builder work / nightly cele2e, not a separate harness.

## Critical files

- `apps/celilo/src/manifest/schema.ts` — `requires.system.type`
- `apps/celilo/src/templates/generator.ts` — generalize `injectProxmoxLxcDns`
- `apps/celilo/src/variables/context.ts` — VM cloud-init field resolution (mostly reused)
- `modules/forgejo-runner/terraform/` — the VM template variant (first consumer)
- `apps/celilo/src/services/terraform-safety.ts` — already allows `proxmox_vm` (no change)
