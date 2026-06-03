output "container_id" {
  description = "Proxmox LXC container ID"
  value       = proxmox_lxc.celilo_registry.vmid
}

output "target_ip" {
  description = "Target IP address"
  value       = "$infra:main.ipv4_address"
}

output "hostname" {
  description = "Container hostname"
  value       = proxmox_lxc.celilo_registry.hostname
}

output "zone" {
  description = "Network zone"
  value       = "$self:requires.machine.zone"
}
