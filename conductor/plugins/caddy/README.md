# Caddy Web Server Plugin

Caddy reverse proxy with automatic HTTPS via RFC2136 DNS-01 ACME challenges.

## Features

- **Automatic HTTPS**: Let's Encrypt certificates via DNS-01 challenges
- **RFC2136 DNS Updates**: Dynamic DNS updates for ACME validation
- **Reverse Proxy**: HTTP/HTTPS proxying to backend services
- **Custom Build**: Built with xcaddy including `caddy-dns/rfc2136` module
- **Systemd Integration**: Managed as systemd service with auto-restart

## Capabilities

### Provides

- `public_web` (v1.0.0) - Well-known capability for HTTPS ingress
  - Canonical hostname for public web services
  - DMZ zone placement for security
  - HTTPS ports (80, 443)
  - ACME DNS-01 configuration

### Requires

- `dns_external` (v1.0.0) - External authoritative DNS server
  - DNS server IP for RFC2136 updates
  - TSIG key authentication
  - Primary domain zone management

## Phase 0 Part 4 Features

This plugin demonstrates all Phase 0 Part 4 simplifications:

### 1. VM Resource Recommendations (Task 6)
```yaml
resources:
  vm:
    cpu: 2
    memory: 2048
    disk: 20
    storage: local-lvm
    zone: dmz
```

No need to manually declare `vmid`, `container_ip`, `cores`, `memory` variables - the system handles this!

### 2. IPAM Auto-Allocation (Task 2)
- VMID automatically allocated (starting from 2100)
- Container IP automatically allocated from DMZ zone subnet
- No manual IP management required

### 3. Auto-Derived Inventory Variables (Task 7)
Ansible inventory variables are automatically derived:
- `inventory.ansible_host` - From `container_ip` (CIDR stripped)
- `inventory.ansible_user` - Defaults to `root`
- `inventory.groups` - From plugin ID (`caddy`)

### 4. Well-Known Capabilities (Task 3)
Uses the `public_web` well-known capability with:
- Automatic hostname assignment
- Zone enforcement (must be DMZ)
- Standard data schema for web services

### 5. Plugin Build System (Task 8)
Custom Caddy binary built with:
- **Nix environment**: `flake.nix` provides Go toolchain
- **Ansible build**: `build/playbook.yml` builds with xcaddy
- **Artifact tracking**: Binary stored in `~/caddy-build/`

## Installation

### 1. Import Plugin

```bash
conductor plugin import ./plugins/caddy
```

### 2. Build Custom Caddy Binary

```bash
conductor plugin build caddy
```

This will:
- Enter Nix environment (if available)
- Install xcaddy
- Build Caddy with RFC2136 DNS provider
- Verify artifact exists

Expected output:
```
Building caddy...
ℹ Entering Nix environment (flake.nix detected)...
✓ Artifact verified: ~/caddy-build/caddy-linux-amd64 (48.2 MB)
✓ Build successful
```

### 3. Configure System Settings

```bash
# Set required system configuration
conductor system config set proxmox.api_url "https://proxmox.example.com:8006/api2/json"
conductor system config set proxmox.target_node "pve"
conductor system config set proxmox.lxc_template "local:vztmpl/ubuntu-22.04-standard_22.04-1_amd64.tar.zst"

# Set system secrets (encrypted)
conductor system secret set proxmox.root_password "changeme"

# Network configuration (DMZ zone)
conductor system config set network.dmz.bridge "vmbr0"
conductor system config set network.dmz.vlan 10
conductor system config set network.dmz.gateway "10.0.10.1"
conductor system config set network.dmz.subnet "10.0.10.0/24"

# Domain and email
conductor system config set primary_domain "example.com"
conductor system config set admin.email "admin@example.com"

# SSH key for container access
conductor system config set ssh.public_key "$(cat ~/.ssh/id_rsa.pub)"
```

### 4. Configure Plugin

```bash
# Set hostname (canonical hostname for public_web capability)
conductor plugin config set caddy hostname www

# TSIG secret for RFC2136 DNS updates (get from dns-external plugin)
conductor secret set caddy tsig_secret "your-base64-encoded-tsig-secret"
```

**Note:** With Phase 0 Part 4, you only configure:
- Hostname (required for capability)
- Secrets (TSIG key)

Everything else (VMID, IP, zone, resources) is auto-allocated!

### 5. Generate Deployment Artifacts

```bash
conductor plugin generate caddy
```

This will:
- Verify build artifacts exist
- Generate Terraform configuration
- Generate Ansible playbook
- Resolve all variables ($self:, $system:, $capability:)

### 6. Deploy

```bash
# Deploy with Terraform
cd plugins/caddy/generated/terraform
terraform init
terraform apply

# Deploy with Ansible
cd ../ansible
ansible-playbook playbook.yml --vault-password-file=<(conductor system vault-password)
```

## Configuration

### Caddyfile

The default Caddyfile is located at `/etc/caddy/Caddyfile` on the container.

To add reverse proxy backends, edit the Caddyfile template:

```caddyfile
{{ hostname }}.{{ primary_domain }} {
    tls {
        dns rfc2136
    }

    # Add your backends here
    reverse_proxy /app1/* app1.internal:8080
    reverse_proxy /app2/* app2.internal:3000
}
```

### Systemd Service

Caddy runs as a systemd service:

```bash
# Status
systemctl status caddy

# Restart
systemctl restart caddy

# Reload configuration (zero-downtime)
systemctl reload caddy

# Logs
journalctl -u caddy -f
```

## DNS Configuration

Caddy uses RFC2136 for DNS-01 ACME challenges. Ensure:

1. `dns-external` plugin is deployed
2. TSIG secret is correctly configured
3. DNS server allows updates from Caddy's IP

## Troubleshooting

### Build Failures

```bash
# Check build logs
conductor plugin build caddy

# Manually test build
cd plugins/caddy
nix develop --command ansible-playbook build/playbook.yml
```

### ACME Certificate Failures

```bash
# Check Caddy logs
ssh root@<caddy-ip>
journalctl -u caddy -f

# Test RFC2136 manually
nsupdate -k /etc/caddy/tsig.key <<EOF
server <dns-ip>
update add _acme-challenge.www.example.com 300 TXT "test"
send
EOF
```

### Network Issues

```bash
# Verify DMZ zone configuration
conductor system config get network.dmz.subnet
conductor system config get network.dmz.gateway

# Check container network
ssh root@<caddy-ip>
ip addr show
ip route show
```

## Architecture

```
┌─────────────────────────────────────────────────────────────┐
│ Internet                                                     │
└───────────────────────────┬─────────────────────────────────┘
                            │ HTTPS (443)
                            ▼
                ┌───────────────────────┐
                │  Caddy (DMZ Zone)     │
                │  - Automatic HTTPS    │
                │  - RFC2136 DNS-01     │
                │  - Reverse Proxy      │
                └───────────┬───────────┘
                            │
                ┌───────────┴──────────┐
                │                      │
                ▼                      ▼
    ┌──────────────────┐  ┌──────────────────┐
    │ Backend Service  │  │ Backend Service  │
    │ (App Zone)       │  │ (App Zone)       │
    └──────────────────┘  └──────────────────┘
```

## Security

- **Zone Placement**: DMZ zone for internet-facing traffic
- **TSIG Authentication**: Secure DNS updates with HMAC-SHA256
- **Unprivileged Container**: Runs as unprivileged LXC
- **Service Hardening**: Systemd sandboxing with PrivateTmp, ProtectSystem
- **Minimal Permissions**: Caddy user with CAP_NET_BIND_SERVICE only

## Version History

- **1.0.0** (2026-03-07): Initial release with Phase 0 Part 4 features
