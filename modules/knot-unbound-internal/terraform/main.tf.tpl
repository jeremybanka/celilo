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
    tag    = $system:network.internal.vlan
    ip     = "$infra:main.cidr"
    gw     = "$system:network.internal.gateway"
  }

  features {
    nesting = true
  }

  ssh_public_keys = <<-EOT
    $system:ssh.public_key
  EOT
}
