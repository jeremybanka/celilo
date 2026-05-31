output "celilo_apt_repo_ip" {
  value       = local.celilo_apt_repo_ip_address
  description = "IP address of the celilo apt repository container"
}

output "celilo_apt_repo_vmid" {
  value       = proxmox_lxc.celilo_apt_repo.vmid
  description = "Proxmox VM ID of the celilo apt repository container"
}
