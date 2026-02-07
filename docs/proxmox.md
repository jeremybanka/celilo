# Proxmox Setup for Terraform

This document describes the one-time setup required on your Proxmox server to enable Terraform provisioning.

## Prerequisites

- Proxmox VE 9.x installed
- Root access to the Proxmox server
- Storage configured that supports containers (e.g., NFS, local-lvm, ZFS)

## 1. Create API Token

Create an API token for Terraform to authenticate:

```bash
# Create the API token (save the secret that's displayed!)
pveum user token add root@pam tf --privsep 0
```

**Important:** The secret is only shown once. Save it immediately.

Setting `--privsep 0` disables privilege separation, allowing the token to inherit all permissions from the root@pam user.

## 2. Download LXC Template

Download the Ubuntu 24.04 LXC template:

```bash
# Download the template
pveam download local ubuntu-24.04-standard_24.04-2_amd64.tar.zst

# Verify it was downloaded
pvesm list local
```

You should see the template file listed.

## 3. Verify Storage Configuration

Check available storage and ensure you have storage that supports container rootfs:

```bash
pvesm status
```

Look for storage with type `nfs`, `dir`, `lvmthin`, or `zfs`. The storage named `local` (type: dir) only supports ISO images and templates, not container filesystems.

## 4. Configure Environment Variables

On your management machine (where you run Terraform), create `.proxmox-api.env`:

```bash
export TF_VAR_proxmox_endpoint="https://YOUR-PROXMOX-IP:8006"
export TF_VAR_proxmox_token_id="root@pam!tf"
export TF_VAR_proxmox_token_secret="YOUR-SECRET-FROM-STEP-1"
```

This file is gitignored for security.

## 5. Verify Connectivity

Test that you can reach the Proxmox API from your local machine:

```bash
source .proxmox-api.env
curl -k "${TF_VAR_proxmox_endpoint}/api2/json/version"
```

You should see a JSON response with Proxmox version information.

## Troubleshooting

### Permission Errors

If you see permission errors about missing privileges:

```bash
# Verify the token exists and has privsep disabled
pveum user token list root@pam

# The output should show privsep: 0
```

If `privsep` is 1, disable it:

```bash
pveum user token modify root@pam tf --privsep 0
```

### Template Not Found

If Terraform reports the template doesn't exist:

```bash
# List available templates
pveam available | grep ubuntu

# List downloaded templates
pvesm list local

# Download if missing
pveam download local ubuntu-24.04-standard_24.04-2_amd64.tar.zst
```

### Storage Errors

If you get "storage does not support container directories":

```bash
# Check storage capabilities
pvesm status

# Use storage that supports containers (not 'local' type:dir)
# Update rootfs.storage in your Terraform configuration
```

## Node Selection in Multi-Node Cluster

### Default Node

Set your default node in `terraform/dns/terraform.tfvars`:

```hcl
node_name = "node3"  # Your default node
```

### Override for Specific Deployment

To deploy to a different node without modifying the file, use an environment variable:

```bash
# Deploy to node1 instead of the default
TF_VAR_node_name=node1 just deploy-dns

# Or set it temporarily in your shell
export TF_VAR_node_name=node2
just deploy-dns
```

### List Available Nodes

On your Proxmox server:

```bash
# List all nodes in cluster
pvecm nodes

# Check which node you're on
hostname
```

## Security Notes

- The API token has full root privileges when `privsep=0`. Keep the secret secure.
- Never commit `.proxmox-api.env` to version control (it's in `.gitignore`).
- Consider using separate tokens with limited permissions for production environments.
- SSH public keys are safe to commit - only the private key must remain secret.

## Reference Commands

```bash
# List all nodes in cluster
pvecm nodes

# Check node status
pvecm status

# List all storage
pvesm status

# Check Proxmox version
pveversion

# View API token permissions
pveum user token permissions root@pam tf
```
