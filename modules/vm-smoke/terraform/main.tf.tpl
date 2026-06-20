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

# Minimal qemu VM cloned from the operator's cloud-init template
# (v2/PROXMOX_VM_TEMPLATE.md). Mirrors forgejo-builder's proxmox_vm_qemu shape
# exactly — celilo injects `nameserver` + the lifecycle `ignore_changes` for
# proxmox_vm_qemu at generate time (injectProxmoxDns); do NOT hand-write them
# here, same as the LXC templates. This is the throwaway that proves the generic
# type:vm path (ISS-0129 D1) before forgejo-builder rides on it.
resource "proxmox_vm_qemu" "vm_smoke" {
  target_node = "$self:target_node"
  name        = "$self:hostname"
  clone       = "$self:vm_template"
  full_clone  = true
  onboot      = true
  agent       = 1

  # Cloud images boot only off virtio-scsi (their initramfs/UEFI lack an LSI
  # driver). Without this the clone defaults to scsihw=lsi and never boots —
  # firmware skips the disk and falls through to PXE (ISS-0129 bug #5).
  scsihw = "virtio-scsi-pci"

  vmid   = $infra:main.vmid
  memory = $self:requires.system.memory

  cpu {
    cores = $self:requires.system.cpu
  }

  disk {
    slot    = "scsi0"
    type    = "disk"
    storage = "$self:requires.system.storage"
    size    = "${self:requires.system.disk}G"
  }

  disk {
    slot    = "ide2"
    type    = "cloudinit"
    storage = "$self:requires.system.storage"
  }

  network {
    id     = 0
    model  = "virtio"
    bridge = "$system:network.bridge"
    tag    = $system:network.dmz.vlan
  }

  # cloud-init: static IP + gateway, fleet SSH key.
  ipconfig0 = "ip=$infra:main.cidr,gw=$system:network.dmz.gateway"
  ciuser    = "root"
  sshkeys   = <<-EOT
    $system:ssh.public_key
  EOT
}
