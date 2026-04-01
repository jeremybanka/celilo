output "droplet_ip" {
  description = "Public IPv4 address of the droplet"
  value       = digitalocean_droplet.dns_external.ipv4_address
}

output "droplet_id" {
  description = "Droplet ID"
  value       = digitalocean_droplet.dns_external.id
}

output "droplet_ipv6" {
  description = "IPv6 address of the droplet"
  value       = digitalocean_droplet.dns_external.ipv6_address
}

output "droplet_urn" {
  description = "Uniform Resource Name (URN) of the droplet"
  value       = digitalocean_droplet.dns_external.urn
}
