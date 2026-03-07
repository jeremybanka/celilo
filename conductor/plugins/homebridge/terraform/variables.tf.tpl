variable "node_name" {
  description = "Proxmox node name"
  type        = string
}

variable "lxc_template_id" {
  description = "LXC template to use for containers"
  type        = string
}

variable "ssh_public_key" {
  description = "SSH public key for container access"
  type        = string
}
