terraform {
  required_providers {
    proxmox = {
      source  = "telmate/proxmox"
      version = "~> 2.9"
    }
  }
}

provider "proxmox" {
  pm_api_url      = "$system:proxmox.api_url"
  pm_tls_insecure = true
}

resource "proxmox_lxc" "caddy" {
  target_node  = "$system:proxmox.target_node"
  hostname     = "$self:hostname"
  ostemplate   = "$system:proxmox.lxc_template"
  password     = "$system_secret:proxmox.root_password"
  unprivileged = true
  onboot       = true
  start        = true

  vmid   = $self:vmid
  cores  = $self:resources.vm.cpu
  memory = $self:resources.vm.memory

  rootfs {
    storage = "$self:resources.vm.storage"
    size    = "${self:resources.vm.disk}G"
  }

  network {
    name   = "eth0"
    bridge = "$system:network.dmz.bridge"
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
