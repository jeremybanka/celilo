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

resource "proxmox_lxc" "authentik" {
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

  # Additional storage for Docker volumes (PostgreSQL, Redis)
  mountpoint {
    key     = "0"
    slot    = 0
    storage = "$self:requires.system.storage"
    mp      = "/var/lib/authentik"
    size    = "10G"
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
