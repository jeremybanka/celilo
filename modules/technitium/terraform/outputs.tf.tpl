output "container_id" {
  description = "Proxmox LXC container ID"
  value       = proxmox_lxc.technitium.vmid
}

output "container_ip" {
  description = "Container IP address"
  value       = "$self:container_ip"
}

output "hostname" {
  description = "Container hostname"
  value       = proxmox_lxc.technitium.hostname
}

output "zone" {
  description = "Network zone"
  value       = "$self:requires.machine.zone"
}
