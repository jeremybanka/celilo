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

resource "proxmox_lxc" "caddy_internal" {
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

  # The `internal` zone, where the devices this serves already are. A dmz
  # placement would need the firewall's DNAT ingress to be reachable from the
  # LAN at all, and installing one of those is what this module must never do.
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
