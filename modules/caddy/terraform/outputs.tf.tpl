output "container_id" {
  description = "Proxmox LXC container ID"
  value       = proxmox_lxc.caddy.vmid
}

output "target_ip" {
  description = "Container IP address"
  value       = "$infra:main.ipv4_address"
}

output "hostname" {
  description = "Container hostname"
  value       = proxmox_lxc.caddy.hostname
}

output "zone" {
  description = "Network zone"
  value       = "$self:requires.machine.zone"
}
