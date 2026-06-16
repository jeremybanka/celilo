# VM infrastructure type — Proxmox qemu VMs alongside LXC

> **Status:** Approved 2026-06-16 — ready to build. Prerequisite for the Forgejo
> CI `builder` (FORGEJO_CI_PUBLISH.md, D-C).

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

A VM is `resource "proxmox_vm_qemu"` that **clones a cloud-init template** and sets:
- `ipconfig0 = "ip=$infra:main.cidr,gw=<zone gateway>"` — the IPAM IP (same
  allocation path as LXC).
- `nameserver` (cloud-init) — the resolver, same source as `lxc_nameserver`.
- `sshkeys` — the fleet key, so SSH-wait + ansible work unchanged.
- `ciuser` — the deploy user.
- vmid / cores / memory / disk / target_node — same sources as LXC.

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

1. **Manifest** — `requires.system.type` discriminator (schema + types; default `lxc`).
2. **Generator** — `injectProxmoxLxcDns` → handle `proxmox_vm_qemu` (cloud-init DNS +
   VM `ignore_changes`).
3. **VM terraform template pattern** — the forgejo-runner `builder` `main.tf.tpl`
   VM variant (cloud-init), as the worked example.
4. **Variable resolution** — confirm `$infra:main.cidr` / gateway / fleet-key resolve
   into the VM cloud-init fields (mostly reused from the LXC path).
5. **Operator doc** — building the cloud-init Ubuntu template once on a node.
6. **First consumer** — forgejo-runner `builder` profile → VM + Docker (separate
   effort, FORGEJO_CI_PUBLISH Phase 2).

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
