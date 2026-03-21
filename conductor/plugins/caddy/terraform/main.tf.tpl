terraform {
  required_providers {
    proxmox = {
      source  = "telmate/proxmox"
      version = "~> 2.9"
    }
  }
}

provider "proxmox" {
  pm_api_url          = var.proxmox_api_url
  pm_api_token_id     = var.proxmox_token_id
  pm_api_token_secret = var.proxmox_token_secret
  pm_tls_insecure     = true
}

resource "proxmox_lxc" "caddy" {
  target_node  = "$self:target_node"
  hostname     = "$self:hostname"
  ostemplate   = "$system:proxmox.lxc_template"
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

  network {
    name   = "eth0"
    bridge = "$system:network.bridge"
    tag    = $system:network.dmz.vlan
    ip     = "$self:container_ip"
    gw     = "$system:network.dmz.gateway"
  }

  features {
    nesting = true
  }

  ssh_public_keys = <<-EOT
    $system:ssh.public_key
  EOT
}
