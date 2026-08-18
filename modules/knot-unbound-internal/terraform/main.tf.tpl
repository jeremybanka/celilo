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

resource "proxmox_lxc" "dns_internal" {
  target_node  = "$self:target_node"
  hostname     = "$self:hostname"
  ostemplate   = "$self:lxc_template"
  unprivileged = true
  onboot       = true
  start        = true

  vmid   = $infra:main.vmid
  cores  = $self:cores
  memory = $self:memory

  rootfs {
    storage = "$self:storage"
    size    = "${self:requires.system.disk}G"
  }

  # Zone-aware: vlan/gateway are auto-derived from this module's
  # requires.system.zone. These lines said `network.internal.*` while the
  # manifest declared `dmz` — a live mismatch that would have put the resolver
  # on the internal VLAN with a dmz address and no route to its gateway. It
  # never fired because the fleet runs technitium and no gate deploys this
  # module through a container service (celilo#879, #260).
  network {
    name   = "eth0"
    bridge = "$system:network.bridge"
    tag    = $self:vlan
    ip     = "$infra:main.cidr"
    gw     = "$self:gateway"
  }

  features {
    nesting = true
  }

  ssh_public_keys = <<-EOT
    $system:ssh.public_key
  EOT
}
