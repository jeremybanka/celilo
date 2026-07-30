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

resource "proxmox_lxc" "signal" {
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

  network {
    name   = "eth0"
    bridge = "$system:network.bridge"
    # Zone-aware: vlan and gateway are auto-derived from this module's
    # requires.system.zone (secure-mgmt). Do NOT write $system:network.<zone>.*
    # with a literal zone here — that breaks silently the moment the module
    # moves zones, which is exactly how #260 happened.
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
