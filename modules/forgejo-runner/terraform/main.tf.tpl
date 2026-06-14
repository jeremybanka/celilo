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

# Forgejo Actions runner LXC. Phase B of v2/FORGEJO_RUNNER.md.
#
# Mirrors the forgejo server's proxmox_lxc shape, but lives in the DMZ
# (Decision 6): the runner needs zero inbound (it polls the forge for jobs)
# and outbound-only egress, so it belongs in the lowest-trust zone whose
# egress can be allow-listed — not next to trusted clients in `internal`.
#
# `nesting = true` is harmless for the v1 `light` profile (host-mode, no
# Docker); it's a prerequisite for the future `builder` profile that runs
# cele2e via the host Docker daemon.
resource "proxmox_lxc" "forgejo_runner" {
  target_node  = "$self:target_node"
  hostname     = "$self:hostname"
  ostemplate   = "$self:lxc_template"
  unprivileged = true
  onboot       = true
  start        = true

  vmid   = $infra:main.vmid
  cores  = $self:requires.system.cpu
  memory = $self:requires.system.memory

  rootfs {
    storage = "$self:requires.system.storage"
    size    = "${self:requires.system.disk}G"
  }

  network {
    name   = "eth0"
    bridge = "$system:network.bridge"
    tag    = $system:network.dmz.vlan
    ip     = "$infra:main.cidr"
    gw     = "$system:network.dmz.gateway"
  }

  features {
    nesting = true
  }

  ssh_public_keys = <<-EOT
    $system:ssh.public_key
  EOT
}
