output "homebridge_ip" {
  value       = local.homebridge_ip_address
  description = "IP address of Homebridge IoT hub"
}

output "homebridge_vmid" {
  value       = proxmox_lxc.homebridge.vmid
  description = "Proxmox VM ID of Homebridge container"
}
