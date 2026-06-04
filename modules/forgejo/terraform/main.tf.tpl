terraform {
  required_providers {
    proxmox = {
      source  = "telmate/proxmox"
      version = "3.0.2-rc07"
    }
  }
}

provider "proxmox" {
  pm_api_url          = var.proxmox_api_url
  pm_api_token_id     = var.proxmox_token_id
  pm_api_token_secret = var.proxmox_token_secret
  pm_tls_insecure     = true
}

# Forgejo LXC.
#
# Phase 1.1 of v2/CI_PIPELINE.md. Mirrors the authentik module's
# proxmox_lxc shape — same network model (app zone, eth0 bridged to
# the vlan-tagged bridge), same ssh_public_keys boilerplate, same
# unprivileged container. Only the size differs: 4G/2c/40G to fit
# Forgejo's binary + sqlite + git repositories.
#
# No additional mountpoint (unlike authentik which mounts
# /var/lib/authentik for Docker volumes) — Forgejo writes to
# /var/lib/forgejo on the rootfs and 40G is enough headroom for
# realistic homelab git history. If the operator outgrows it the
# fix is to expand rootfs (or migrate the data dir to a mountpoint
# in a manifest revision).
resource "proxmox_lxc" "forgejo" {
  target_node  = "$self:target_node"
  hostname     = "$self:hostname"
  ostemplate   = "$self:lxc_template"
  unprivileged = true
  onboot       = true
  start        = true
  nameserver   = "$self:lxc_nameserver"

  vmid   = $infra:main.vmid
  cores  = $self:requires.machine.cpu
  memory = $self:requires.machine.memory

  rootfs {
    storage = "$self:requires.machine.storage"
    size    = "${self:requires.machine.disk}G"
  }

  network {
    name   = "eth0"
    bridge = "$system:network.bridge"
    tag    = $system:network.app.vlan
    ip     = "$infra:main.cidr"
    gw     = "$system:network.app.gateway"
  }

  features {
    nesting = true
  }

  ssh_public_keys = <<-EOT
    $system:ssh.public_key
  EOT
}
