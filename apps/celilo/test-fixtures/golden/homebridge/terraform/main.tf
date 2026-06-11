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

locals {
  homebridge_ip_address = split("/", proxmox_lxc.homebridge.network[0].ip)[0]
}

resource "proxmox_lxc" "homebridge" {
  nameserver = "192.168.0.1 8.8.8.8 1.1.1.1"
  lifecycle {
    ignore_changes = [nameserver, network[0].hwaddr, rootfs[0].volume, ssh_public_keys]
  }
  target_node = "pve"
  vmid        = 2100
  hostname    = "iot"
  ostemplate  = var.lxc_template_id

  cores  = 1
  memory = 1024

  network {
    name   = "eth0"
    bridge = "vmbr0"
    tag    = 20
    ip     = "10.0.20.10/24"
    gw     = "10.0.20.1"
  }

  rootfs {
    storage = "datacenter"
    size    = "20G"
  }

  ssh_public_keys = var.ssh_public_key
  unprivileged    = true
  onboot          = true
  start           = true

  features {
    nesting = false
  }
}
