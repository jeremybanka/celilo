variable "digitalocean_token" {
  description = "Digital Ocean API token"
  type        = string
  sensitive   = true
}

variable "hostname" {
  description = "Droplet hostname"
  type        = string
  default     = "dns-ext"
}

variable "region" {
  description = "Digital Ocean region"
  type        = string
  default     = "lon1"
}

variable "droplet_size" {
  description = "Droplet size/plan"
  type        = string
  default     = "s-1vcpu-512mb-10gb"
}

variable "image" {
  description = "Droplet image"
  type        = string
  default     = "ubuntu-24-04-x64"
}

variable "ssh_key_name" {
  description = "Name of SSH key in Digital Ocean account (optional - uses all keys if not specified)"
  type        = string
  default     = ""
}
