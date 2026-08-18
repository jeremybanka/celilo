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

  # Zone-aware: vlan/gateway are auto-derived from this module's
  # requires.system.zone (celilo#879 moved caddy-internal internal->dmz).
  # Hardcoding a literal zone's network keys breaks silently on a zone change
  # (#260) — and did: the manifest said dmz while these lines still said
  # `network.internal.*`, so the container came up at a dmz address carrying the
  # internal VLAN tag and a gateway in another subnet. It had no route to its
  # own gateway, SSH never answered, and the deploy died 180s later.
  network {
    name   = "eth0"
    bridge = "$system:network.bridge"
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
