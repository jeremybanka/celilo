# DNS Infrastructure Setup

This document describes the DNS infrastructure deployment using Terraform and Ansible.

## Overview

The DNS setup consists of:
- **dns-ext** (192.0.2.20) - External DNS server hosted on Digital Ocean (manually managed)
- **dns-int** (10.0.30.53) - Internal DNS server on Proxmox VLAN 30 (Terraform managed)
- Both run Knot DNS with dynamic DNS update capabilities

## Ansible Structure

The Ansible configuration uses a simplified structure:

```
ansible/
├── dns.yml                  # Main playbook (run this!)
├── inventory/
│   ├── hosts.ini            # Server list
│   ├── secrets.yml          # Encrypted secrets (TSIG key, mgmt IP)
│   └── host_vars/           # DNS records per server
│       ├── dns-ext.yml      # External DNS records
│       └── dns-int.yml      # Internal DNS records
└── roles/dns_authoritative/ # Single consolidated role
    ├── tasks/main.yml       # All setup tasks
    ├── handlers/main.yml    # Restart/reload handlers
    └── templates/           # Config templates
```

**Key Points:**
- Most values (port 53, paths, zone name, management IP) are hard-coded in templates
- Only the TSIG secret and per-host DNS records are configurable
- Serial numbers are auto-generated from timestamp (no manual tracking needed)
- Single consolidated `dns_authoritative` role instead of multiple separate roles

### How Ansible Works

For those new to Ansible, here's how the components work together:

- **Playbook** (`dns.yml`): The file you run with `ansible-playbook`. Says "apply dns_authoritative role to both DNS hosts"
- **Role** (`roles/dns_authoritative/`): Collection of related tasks that configure DNS as a unit
- **Tasks** (`tasks/main.yml`): Individual actions (install package, copy file, etc.) that run in order from top to bottom
- **Handlers** (`handlers/main.yml`): Special tasks that only run when "notified" by other tasks (e.g., restart service only if config changed)
- **Templates** (`templates/*.j2`): Configuration file templates with variables that get filled in per host
- **Inventory** (`inventory/hosts.ini`): Defines which servers exist and how to connect to them
- **Host Variables** (`host_vars/`): Variables specific to each server (like DNS records)
- **Secrets** (`secrets.yml`): Vault-encrypted secrets shared across all hosts

### What the dns_authoritative Role Does

When you run the playbook, it performs these tasks in order:

1. **System setup**: Updates apt cache, installs packages (knot, dnsutils, vim, git, htop, etc.), sets timezone to UTC
2. **Knot DNS**: Creates zone directory, renders Knot configuration, validates config, starts Knot service
3. **Zone files**: Generates example.net zone file with auto-generated serial number and host-specific DNS records
4. **Dynamic DNS** (external only): Configures TSIG-authenticated updates on external DNS (accepts from any IP with valid key). Internal DNS does not support dynamic updates since it only serves static internal IPs.

The role uses only 2 variables:
- `zone_records` (in host_vars) - DNS records specific to each server
- `knot_ddns_tsig_secret` (in secrets.yml) - TSIG key for dynamic DNS updates

Everything else (port 53, paths, zone name, management IP 10.0.30.10) is hard-coded in the templates.

## Prerequisites

1. Proxmox setup complete (see [proxmox.md](proxmox.md))
2. SSH access from your management machine to both VLANs
3. SSH key added to ssh-agent (if your key has a passphrase)

## Initial Setup

### 1. Configure Terraform Variables

Edit `terraform/dns/terraform.tfvars`:

```hcl
node_name       = "node3"
lxc_template_id = "local:vztmpl/ubuntu-24.04-standard_24.04-2_amd64.tar.zst"
ssh_public_key  = "ssh-rsa AAAA..."

# Only dns-int is managed by Terraform (dns-ext is on Digital Ocean)
dns_int_ipv4 = "10.0.30.53/24"
gw_vlan30    = "10.0.30.1"
```

### 2. Generate TSIG Secret for Dynamic DNS (External DNS Only)

The TSIG secret is used to authenticate dynamic DNS updates to the external DNS server. The internal DNS doesn't need dynamic DNS since it only serves static internal IPs.

Generate a TSIG secret:

```bash
openssl rand -base64 32
```

Save this output - you'll need it in the next step.

### 3. Configure Ansible Variables

Edit `ansible/inventory/secrets.yml`:

```yaml
# TSIG secret for DDNS authentication
knot_ddns_tsig_secret: "YOUR_GENERATED_SECRET_FROM_STEP_2"
```

**Note**: Most configuration values (port 53, paths, zone name) are now hard-coded in the templates for simplicity. Only the TSIG secret and host-specific DNS records need to be configured. The TSIG secret is only used by the external DNS server for dynamic updates.

### 4. Encrypt Sensitive Variables with Ansible Vault

To keep the TSIG secret secure in version control:

```bash
cd ansible

# Encrypt the file
ansible-vault encrypt inventory/secrets.yml

# You'll be prompted to create a vault password - save this securely!
```

**Save your vault password** - you'll need it to run Ansible playbooks.

To edit the encrypted file later:

```bash
ansible-vault edit inventory/secrets.yml
```

To decrypt (if needed):

```bash
ansible-vault decrypt inventory/secrets.yml
```

### 5. Store Vault Password Securely

You have three options for providing the vault password:

**Option 1: Environment Variable (Recommended)**

Set the `ANSIBLE_VAULT_PASSWORD` environment variable:

```bash
export ANSIBLE_VAULT_PASSWORD="your-vault-password"

# Add to your shell profile (~/.bashrc, ~/.zshrc, etc.)
echo 'export ANSIBLE_VAULT_PASSWORD="your-vault-password"' >> ~/.zshrc
```

Now you can run playbooks without any password prompts:

```bash
ansible-playbook dns.yml
ansible-vault edit inventory/secrets.yml
```

**Option 2: Vault Password File**

Create a vault password file (gitignored) in the repo root:

```bash
echo "your-vault-password" > .vault_pass
chmod 600 .vault_pass
```

Then configure `ansible/ansible.cfg`:

```ini
[defaults]
vault_password_file = ../.vault_pass
```

**Option 3: Prompt Each Time**

Use the `--ask-vault-pass` flag when running playbooks:

```bash
ansible-playbook dns.yml --ask-vault-pass
```

## Quick Reference

### Running Ansible Directly

If you want to run Ansible commands directly without using the justfile:

```bash
cd ansible

# Apply configuration to both DNS servers
ansible-playbook dns.yml

# Test connectivity first
ansible all -m ping

# Preview changes (dry run - shows what would change without making changes)
ansible-playbook dns.yml --check --diff

# Apply to one host only
ansible-playbook dns.yml --limit dns-int
ansible-playbook dns.yml --limit dns-ext

# Edit secrets
ansible-vault edit inventory/secrets.yml

# Edit DNS records
# Edit inventory/host_vars/dns-ext.yml or dns-int.yml, then re-run playbook
```

**Note**: These commands assume you've set the `ANSIBLE_VAULT_PASSWORD` environment variable. If not, add `--ask-vault-pass` to the playbook commands.

## Deployment

### Full Deployment

Deploy everything with one command:

```bash
# Make sure you have your Proxmox API credentials sourced
source .proxmox-api.env

# If your SSH key has a passphrase, add it to ssh-agent
eval $(ssh-agent)
ssh-add ~/.ssh/id_rsa

# Deploy
just deploy-dns
```

This will:
1. Initialize Terraform
2. Apply Terraform configuration (create dns-int LXC container)
3. Run Ansible playbooks (configure both DNS servers - internal on Proxmox, external on Digital Ocean)

### Step-by-Step Deployment

If you prefer to run each step separately:

```bash
# 1. Plan Terraform changes
just tf-plan

# 2. Apply Terraform (create containers)
just tf-apply

# 3. Run Ansible (configure DNS)
just ansible-dns
```

### Deploy to Different Node

To deploy to a different Proxmox node:

```bash
TF_VAR_node_name=node1 just deploy-dns
```

## Verification

### Check Container Status

```bash
# From Proxmox host (only dns-int is on Proxmox)
pct list
pct status 2102  # dns-int
```

### Test DNS Connectivity

```bash
# Ping tests
ping -c 2 192.0.2.20  # dns-ext on Digital Ocean
ping -c 2 10.0.30.53     # dns-int on Proxmox

# SSH tests
ssh root@192.0.2.20
ssh root@10.0.30.53
```

### Test DNS Resolution

```bash
# Query DNS servers directly
dig @192.0.2.20 example.net SOA  # dns-ext
dig @10.0.30.53 example.net SOA     # dns-int

# Check if Knot is running
ssh root@192.0.2.20 'systemctl status knot'
ssh root@10.0.30.53 'systemctl status knot'
```

### Verify Dynamic DNS Updates

Test that your management machine can send updates:

```bash
# Update a DNS record using nsupdate
nsupdate <<EOF
server 10.0.30.53
zone example.net.
key ddns_lunacycle YOUR_TSIG_SECRET
update add test.example.net. 300 A 192.0.2.100
send
EOF

# Query to verify
dig @10.0.30.53 test.example.net A +short
```

## Maintenance

### Automatic Dynamic DNS Updates (Recommended)

Set up a systemd timer to automatically update your external DNS every 5 minutes:

```bash
# Run from repo root
just ansible-local

# Or directly
cd ansible
ansible-playbook local-setup.yml
```

This creates a systemd user timer that runs the DDNS update script every 5 minutes. The timer will:
1. Start automatically on boot (after 1 minute)
2. Run every 5 minutes thereafter
3. Update both `www.example.net` and `example.net` with your current public IP

**Managing the timer:**

```bash
# Check status
systemctl --user status ddns-update.timer

# See when it will run next
systemctl --user list-timers ddns-update.timer

# View logs
journalctl --user -u ddns-update.service -n 50

# Manually trigger an update
systemctl --user start ddns-update.service

# Stop/disable the timer
systemctl --user stop ddns-update.timer
systemctl --user disable ddns-update.timer
```

### Manual Dynamic DNS Updates

To manually update your external DNS records:

```bash
# Run from the management machine (updates both www and apex)
just ddns-update

# Or with custom settings
DNS_SERVER=192.0.2.20 OWNER=home.example.net. just ddns-update

# Update only www without updating apex
UPDATE_APEX=false just ddns-update
```

This updates the **external DNS server** (dns-ext on Digital Ocean) only. By default, the script:
1. Updates `www.example.net` A record with your current public IP
2. Also updates the apex `example.net` A record to the same IP (so both domains resolve)

The script automatically extracts the TSIG secret from Ansible vault using the `.vault_pass` file, detects your current public IP, and updates the DNS records if they have changed.

**Note**: The internal DNS server does not support dynamic updates since it only serves static internal IP addresses.

### Update DNS Records

To update zone records, edit the host-specific variables in `ansible/inventory/host_vars/`:

**For external DNS** (`dns-ext.yml`):
```yaml
zone_records:
  - { name: "ns1", type: "A", value: "192.0.2.20" }
  - { name: "www", type: "A", value: "203.0.113.10" }
```

**For internal DNS** (`dns-int.yml`):
```yaml
zone_records:
  - { name: "ns1", type: "A", value: "10.0.30.53" }
  - { name: "@", type: "A", value: "10.0.20.10" }
  - { name: "grafana", type: "A", value: "10.0.30.40" }
```

Then re-run:

```bash
just ansible-dns
```

**Note**: The serial number is now auto-generated from timestamp on each run, so you don't need to manually increment it!

### Regenerate TSIG Secret

If you need to rotate the TSIG secret:

```bash
# Generate new secret
openssl rand -base64 32

# Update in vault
ansible-vault edit ansible/inventory/secrets.yml

# Redeploy
just ansible-dns
```

### Update DNS Software

To update Knot DNS or other packages:

```bash
# SSH to servers
ssh root@192.0.2.20  # dns-ext on Digital Ocean
ssh root@10.0.30.53     # dns-int on Proxmox

# Update packages
apt update && apt upgrade -y
systemctl restart knot
```

**Note**: dns-ext is hosted on Digital Ocean and must be maintained separately from the Terraform-managed infrastructure.

## Disaster Recovery

### Backup DNS Configuration

```bash
# Backup zone files and configuration
ssh root@10.0.30.53 'tar czf /tmp/dns-backup.tar.gz /etc/knot /var/lib/knot'
scp root@10.0.30.53:/tmp/dns-backup.tar.gz ./backups/
```

### Rebuild from Scratch

If you need to completely rebuild the internal DNS server:

```bash
# Destroy dns-int (dns-ext on Digital Ocean is not managed by Terraform)
just tf-destroy

# Recreate dns-int
just deploy-dns
```

Your DNS data is in the Ansible configurations, so rebuilding is safe.

**Note**: This only affects dns-int on Proxmox. The external DNS server on Digital Ocean must be managed separately.

## Troubleshooting

### Ansible Can't Connect

```bash
# Make sure ssh-agent has your key
ssh-add -l

# If not, add it
eval $(ssh-agent)
ssh-add ~/.ssh/id_rsa

# Test SSH manually
ssh root@10.0.30.53
```

### VLAN Connectivity Issues

```bash
# Check from Proxmox host (dns-int only)
pct enter 2102
ip addr show
ip route show
ping 10.0.30.1  # Gateway

# Verify VLAN tagging
# On Proxmox host
cat /etc/pve/lxc/2102.conf | grep net0
```

### Knot DNS Not Starting

```bash
# Check logs
ssh root@10.0.30.53 'journalctl -u knot -n 50'

# Validate config
ssh root@10.0.30.53 'knotc conf-check'

# Check zone files
ssh root@10.0.30.53 'knotc zone-check example.net.'
```

### Vault Password Issues

```bash
# If you forgot your vault password, you'll need to decrypt with backup
# or recreate the file

# View encrypted file without decrypting
ansible-vault view ansible/inventory/secrets.yml

# Change vault password
ansible-vault rekey ansible/inventory/secrets.yml
```

## Security Notes

- The TSIG secret should be treated as a password and kept secure
- Only the external DNS accepts dynamic updates (from any IP with valid TSIG key)
- Internal DNS does not accept dynamic updates - it only serves static internal IPs
- SSH keys are used for authentication - no password login
- Containers are unprivileged for security
- Keep vault password secure (store in environment variable or password manager)

## Architecture Decisions

### Why Two DNS Servers?

- **dns-ext** (Digital Ocean): Serves external/public zones with a static public IP
- **dns-int** (Proxmox VLAN 30): Serves internal/private zones

This separation provides:
- Network isolation
- Different security policies per zone
- Ability to expose external DNS without exposing internal
- External DNS remains available even when ISP changes the home IP address

### Why is dns-ext on Digital Ocean?

The external DNS server was moved to Digital Ocean to address dynamic IP issues with residential ISPs:
- Home ISPs frequently change public IP addresses
- DNS servers need stable, static IPs for nameserver records
- Hosting on Digital Ocean provides a reliable static public IP (192.0.2.20)
- The server is manually managed rather than through Terraform since it's outside the local infrastructure

### Why Knot DNS?

- Modern, high-performance authoritative DNS server
- Built-in DNSSEC support
- Clean configuration syntax
- Active development and good documentation
- Dynamic DNS (DDNS) support with TSIG

### VLAN Setup

The internal DNS container (dns-int) uses a VLAN-tagged interface on `vmbr0`:
- dns-int is tagged to VLAN 30 (management/internal network)
- Proxmox host only needs IP on management VLAN (30)
- No need for multiple bridges or IPs on insecure networks
- dns-ext on Digital Ocean uses its own public networking

## References

- [Knot DNS Documentation](https://www.knot-dns.cz/docs/)
- [Ansible Vault Documentation](https://docs.ansible.com/ansible/latest/user_guide/vault.html)
- [Proxmox LXC Documentation](https://pve.proxmox.com/wiki/Linux_Container)
- [TSIG Authentication RFC 2845](https://tools.ietf.org/html/rfc2845)
