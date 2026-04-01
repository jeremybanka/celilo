terraform {
  required_version = ">= 1.0"

  required_providers {
    digitalocean = {
      source  = "digitalocean/digitalocean"
      version = "~> 2.0"
    }
  }
}

provider "digitalocean" {
  token = var.digitalocean_token
}

# Get all SSH keys from Digital Ocean account
data "digitalocean_ssh_keys" "all" {}

resource "digitalocean_droplet" "dns_external" {
  name   = var.hostname
  region = var.region
  size   = var.droplet_size
  image  = var.image

  # Use all SSH keys from account
  ssh_keys = [for key in data.digitalocean_ssh_keys.all.ssh_keys : key.id]

  # Enable monitoring
  monitoring = true

  # Enable backups (optional, can be disabled to save cost)
  backups = false

  # IPv6 support
  ipv6 = true

  # Tags for organization
  tags = ["conductor", "dns-external", "external-zone"]

  # User data for initial setup (minimal - Ansible will handle configuration)
  user_data = <<-EOF
    #!/bin/bash
    # Ensure SSH is ready
    systemctl enable ssh
    systemctl start ssh
  EOF
}
