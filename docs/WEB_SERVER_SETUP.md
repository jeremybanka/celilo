# Web Server Setup Guide

This guide explains the web server architecture and deployment process.

## Architecture Overview

```
Internet ──▶ NAT ──▶ VLAN 10 (10.0.10.0/24)
                         │
                         ├─ web_server (10.0.10.10) - Caddy web server
                         └─ dns-resolver (10.0.10.53) - Internal DNS resolver

                     VLAN 30 (10.0.30.0/24)
                         └─ dns-int (10.0.30.53) - Internal authoritative DNS

External (Public Internet)
    └─ dns-ext (192.0.2.20) - External authoritative DNS (Knot)
```

### Network Flow

1. **Web Traffic**: Internet → NAT → web_server (10.0.10.10)
2. **ACME DNS Challenge**: web_server → NAT → dns-ext (192.0.2.20)
3. **Let's Encrypt Validation**: Let's Encrypt → dns-ext (queries _acme-challenge.example.net)

### Components

**Caddy Web Server**
- Automatic HTTPS with Let's Encrypt
- RFC2136 DNS-01 challenge support
- Reverse proxy for backend API and WebSocket
- Static file serving from `/var/www/lunacycle`

**LXC Container**
- VMID 2102, hostname "web_server"
- Network: VLAN 10, IP 10.0.10.10/24
- Root filesystem: 8G
- Mountpoint: 2G at `/var/www/lunacycle` for static assets

## Prerequisites

Before deploying the web server:

1. **DNS Records** - Ensure A records point to your public IP:
   - `example.net` → your_public_ip
   - `www.example.net` → your_public_ip

2. **TSIG Key** - Must have `knot_ddns_tsig_secret` in `ansible/inventory/secrets.yml`
   - See [docs/dns.md](dns.md) for initial setup

3. **DNS Server** - External DNS server (192.0.2.20) must be configured for ACME updates
   - See [docs/ACME_DNS_SETUP.md](ACME_DNS_SETUP.md) for configuration details

4. **Proxmox Storage** - Ensure `datacenter` storage has space for container and mountpoint

## Deployment Process

### Step 1: Provision Infrastructure with Terraform

Create the LXC container on Proxmox:

```bash
cd terraform/web_server

# Set environment variables (if not already in .proxmox-api.env)
export TF_VAR_proxmox_endpoint="https://your-proxmox:8006"
export TF_VAR_proxmox_token_id="user@pam!token"
export TF_VAR_proxmox_token_secret="secret"

# Deploy
terraform init
terraform plan
terraform apply

# Verify
terraform output web_server_ip
```

### Step 2: Configure Web Server with Ansible

Deploy Caddy configuration and set up TLS certificates:

```bash
just ansible-web
```

This playbook:
- Installs Caddy and required packages
- Deploys Caddyfile with RFC2136 DNS-01 configuration
- Creates systemd override with TSIG key
- Sets up `/var/www/lunacycle` directory
- Deploys diagnostic script (`caddy-tls-check`)
- Starts and enables Caddy service

### Step 3: Validate Configuration

Verify the web server is correctly configured:

```bash
# SSH to web server
ssh root@10.0.10.10

# Run diagnostic script
caddy-tls-check example.net
```

This checks:
- DNS resolution
- Caddy configuration validity
- Service status
- Port accessibility
- Certificate status
- Recent logs
- HTTPS connection

### Step 4: Monitor Certificate Issuance

Watch Caddy obtain certificates from Let's Encrypt:

```bash
ssh root@10.0.10.10
journalctl -u caddy -f
```

You should see:
1. Caddy initiating ACME DNS-01 challenge
2. RFC2136 update to dns-ext (192.0.2.20)
3. Let's Encrypt validation
4. Certificate issuance
5. Temporary TXT record cleanup

## Static Asset Deployment

After the web server is configured, deploy your static website content.

### Build Your Site

First, build your static site locally:

```bash
# Example for a typical Node.js project
npm run build

# This creates a dist/ or build/ directory with static files
```

### Deploy to Web Server

Use the automated deployment playbook:

```bash
# Deploy from default location (./dist)
just deploy-static

# Or specify a custom source directory
SOURCE_DIR=/path/to/build just deploy-static
```

The deployment playbook:
- Synchronizes files from local build directory to `/var/www/lunacycle`
- Sets correct ownership (caddy:caddy)
- Excludes unnecessary files (.git, .DS_Store, node_modules)
- Optionally deletes remote files not in source (clean deployment)
- Tests web server response

### Manual Deployment

If you prefer to deploy manually:

```bash
# Sync files
rsync -avz --delete \
  --exclude=.git \
  --exclude=node_modules \
  dist/ root@10.0.10.10:/var/www/lunacycle/

# Fix ownership
ssh root@10.0.10.10 "chown -R caddy:caddy /var/www/lunacycle"
```

## Configuration

### Caddy Configuration

Location: `/etc/caddy/caddy.conf`

Key features:
- **Automatic HTTPS**: Let's Encrypt with DNS-01 challenge
- **RFC2136 DNS Updates**: Uses TSIG authentication
- **Reverse Proxy**: API and WebSocket endpoints to backend (10.0.20.10:8080)
- **Static Files**: Serves from `/var/www/lunacycle`

The configuration is managed by Ansible template at `ansible/roles/web_server/templates/caddy.conf.j2`.

### TSIG Key Configuration

The TSIG key is automatically configured in systemd:

- Location: `/etc/systemd/system/caddy.service.d/override.conf`
- Managed by: Ansible (`web-server.yml` playbook)
- Source: `ansible/inventory/secrets.yml` (encrypted)

### Custom Variables

To customize the web server, create `ansible/inventory/group_vars/web_server.yml`:

```yaml
# Optional overrides (defaults shown)
acme_email: "admin@example.net"
dns_server: "192.0.2.20:53"
tsig_key_name: "ddns_lunacycle"
tsig_algorithm: "hmac-sha256"
backend_host: "10.0.20.10"
backend_port: "8080"
```

Then redeploy:

```bash
just ansible-web
```

## Troubleshooting

### Certificate Not Issuing

**Step 1: Verify DNS**

```bash
# Check public DNS resolution
dig @8.8.8.8 example.net
dig @8.8.8.8 www.example.net
```

**Step 2: Test DNS Updates**

```bash
# Run automated validation
just validate-dns
```

**Step 3: Check Knot DNS Logs**

```bash
ssh root@192.0.2.20
journalctl -u knot -n 50
```

**Step 4: Check Caddy Logs**

```bash
ssh root@10.0.10.10
journalctl -u caddy -n 100
```

**Step 5: Use Let's Encrypt Staging**

To avoid rate limits during testing:

```bash
# SSH to web server
ssh root@10.0.10.10

# Edit Caddy config
vim /etc/caddy/caddy.conf

# Add to global block:
{
    acme_ca https://acme-staging-v02.api.letsencrypt.org/directory
}

# Reload Caddy
systemctl reload caddy
```

### Static Files Not Serving

**Check mountpoint exists:**

```bash
ssh root@10.0.10.10
ls -la /var/www/lunacycle
```

**Check ownership:**

```bash
ssh root@10.0.10.10
chown -R caddy:caddy /var/www/lunacycle
```

**Check Proxmox mountpoint configuration:**

```bash
# On Proxmox host
cat /etc/pve/lxc/2102.conf

# Should show:
# mp0: datacenter:subvol-2102-disk-1,mp=/var/www/lunacycle,size=2G
```

### Backend Not Reachable

The web server proxies requests to:
- API: `http://10.0.20.10:8080/api/*`
- WebSocket: `http://10.0.20.10:8080/ws`

If backend is not set up yet, Caddy will return 502 Bad Gateway for these endpoints. This is expected and won't affect:
- Static file serving
- TLS certificate issuance
- Root domain access

To fix:
1. Set up backend server on VLAN 20 (10.0.20.10)
2. Ensure backend listens on port 8080
3. Configure firewall to allow VLAN 10 → VLAN 20 traffic

## Validation Playbook

To validate DNS and ACME configuration before or after deployment:

```bash
just validate-dns
```

This automated playbook tests:
- TXT record creation (simulates ACME challenge)
- TXT record verification
- TXT record deletion
- A record updates (DDNS)

All tests clean up after themselves and can be run repeatedly.

## Security Considerations

1. **TSIG Key**: Keep `ansible/inventory/secrets.yml` encrypted with ansible-vault
2. **Limited DNS Updates**: ACL only allows TXT records under `_acme-challenge.*`
3. **Unprivileged LXC**: Container runs unprivileged for isolation
4. **Firewall**: Only ports 80 and 443 should be exposed to Internet
5. **HTTPS-Only**: Caddy automatically redirects HTTP to HTTPS

## Maintenance

### Update Caddy Configuration

Edit the template and redeploy:

```bash
vim ansible/roles/web_server/templates/caddy.conf.j2
just ansible-web
```

### Rotate TSIG Key

```bash
# Generate new key
openssl rand -base64 32

# Update vault
ansible-vault edit ansible/inventory/secrets.yml

# Redeploy both DNS and web server
just ansible-dns
just ansible-web
```

### Update Caddy

```bash
ssh root@10.0.10.10
apt update && apt upgrade caddy
systemctl restart caddy
```

## Next Steps

1. **Set up backend server** on VLAN 20 (10.0.20.10)
2. **Configure firewall rules** between VLANs
3. **Set up monitoring** for certificate expiry
4. **Create CI/CD pipeline** for automatic static asset deployment

## Reference

- [Caddy Documentation](https://caddyserver.com/docs/)
- [Let's Encrypt DNS-01 Challenge](https://letsencrypt.org/docs/challenge-types/#dns-01-challenge)
- [ACME DNS Setup Guide](ACME_DNS_SETUP.md)
- [DNS Infrastructure Guide](dns.md)
