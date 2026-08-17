output "container_id" {
  description = "Proxmox LXC container ID"
  value       = proxmox_lxc.wireguard_manager.vmid
}

output "target_ip" {
  description = "Target IP address"
  value       = "$infra:main.ipv4_address"
}

output "hostname" {
  description = "Container hostname"
  value       = proxmox_lxc.wireguard_manager.hostname
}

output "zone" {
  description = "Network zone"
  value       = "$self:requires.system.zone"
}
