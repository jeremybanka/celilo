output "container_id" {
  description = "Proxmox LXC container ID"
  value       = proxmox_lxc.canary.vmid
}

output "target_ip" {
  description = "Container IP address"
  value       = "$infra:main.ipv4_address"
}

output "hostname" {
  description = "Container hostname"
  value       = proxmox_lxc.canary.hostname
}

output "zone" {
  description = "Network zone"
  value       = "$self:requires.system.zone"
}
