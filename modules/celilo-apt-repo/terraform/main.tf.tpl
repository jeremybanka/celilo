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

locals {
  celilo_apt_repo_ip_address = split("/", proxmox_lxc.celilo_apt_repo.network[0].ip)[0]
}

resource "proxmox_lxc" "celilo_apt_repo" {
  target_node = "$self:target_node"
  vmid        = $infra:main.vmid
  hostname    = "$self:container_hostname"
  ostemplate  = var.lxc_template_id

  cores  = $self:requires.machine.cpu
  memory = $self:requires.machine.memory

  network {
    name   = "eth0"
    bridge = "vmbr0"
    tag    = $self:vlan
    ip     = "$infra:main.cidr"
    gw     = "$self:gateway"
  }

  rootfs {
    storage = "$self:requires.machine.storage"
    size    = "${self:requires.machine.disk}G"
  }

  ssh_public_keys = var.ssh_public_key
  unprivileged    = true
  onboot          = true
  start           = true
  nameserver   = "$self:lxc_nameserver"

  features {
    nesting = false
  }
}
