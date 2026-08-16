variable "proxmox_api_url" {
  description = "Proxmox API URL"
  type        = string
}

variable "proxmox_token_id" {
  description = "Proxmox API token ID"
  type        = string
  sensitive   = true
}

variable "proxmox_token_secret" {
  description = "Proxmox API token secret"
  type        = string
  sensitive   = true
}

variable "lxc_template_id" {
  description = "LXC template to use for containers"
  type        = string
}

variable "ssh_public_key" {
  description = "SSH public key for container access"
  type        = string
}
