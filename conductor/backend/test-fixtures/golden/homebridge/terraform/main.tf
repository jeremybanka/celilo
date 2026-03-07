locals {
  homebridge_ip_address = split("/", proxmox_lxc.homebridge.network[0].ip)[0]
}

resource "proxmox_lxc" "homebridge" {
  target_node = var.node_name
  vmid        = 2110
  hostname    = "iot"
  ostemplate  = var.lxc_template_id

  cores  = 1
  memory = 1024

  network {
    name   = "eth0"
    bridge = "vmbr0"
    tag    = 192
    ip     = "192.168.0.110/24"
    gw     = "192.168.0.254"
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
