terraform {
  required_providers {
    proxmox = {
      source  = "telmate/proxmox"
      version = "3.0.2-rc07"
    }
  }
}

provider "proxmox" {
  pm_api_url          = "$system:proxmox.api_url"
  pm_api_token_id     = var.proxmox_token_id
  pm_api_token_secret = var.proxmox_token_secret
  pm_tls_insecure     = true
}

locals {
  homebridge_ip_address = split("/", proxmox_lxc.homebridge.network[0].ip)[0]
}

resource "proxmox_lxc" "homebridge" {
  target_node = "$self:target_node"
  vmid        = $self:vmid
  hostname    = "$self:hostname"
  ostemplate  = var.lxc_template_id

  cores  = $self:resources.machine.cpu
  memory = $self:resources.machine.memory

  network {
    name   = "eth0"
    bridge = "vmbr0"
    tag    = $self:vlan
    ip     = "$self:container_ip"
    gw     = "$self:gateway"
  }

  rootfs {
    storage = "$self:resources.machine.storage"
    size    = "${self:resources.machine.disk}G"
  }

  ssh_public_keys = var.ssh_public_key
  unprivileged    = true
  onboot          = true
  start           = true

  features {
    nesting = false
  }
}
