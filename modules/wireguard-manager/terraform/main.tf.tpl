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

resource "proxmox_lxc" "wireguard_manager" {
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
  # requires.system.zone (celilo#879 moved wireguard-manager internal->app).
  # Hardcoding a literal zone's network keys breaks silently on a zone change
  # (#260) — this module carried that defect undetected, because its e2e suite
  # deploys onto a machine and never renders this template at all.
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
