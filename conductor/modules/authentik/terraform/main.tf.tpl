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

  vmid   = $self:vmid
  cores  = $self:resources.machine.cpu
  memory = $self:resources.machine.memory

  rootfs {
    storage = "$self:resources.machine.storage"
    size    = "${self:resources.machine.disk}G"
  }

  # Additional storage for Docker volumes (PostgreSQL, Redis)
  mountpoint {
    key     = "0"
    slot    = 0
    storage = "$self:resources.machine.storage"
    mp      = "/var/lib/authentik"
    size    = "10G"
  }

  network {
    name   = "eth0"
    bridge = "$system:network.bridge"
    tag    = $system:network.app.vlan
    ip     = "$self:container_ip"
    gw     = "$system:network.app.gateway"
  }

  features {
    nesting = true
    keyctl  = true
  }

  ssh_public_keys = <<-EOT
    $system:ssh.public_key
  EOT
}
