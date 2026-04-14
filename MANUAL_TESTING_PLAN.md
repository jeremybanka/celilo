# Manual Integration Test Plan

## Goal

Set up `www.iamtheinternet.org` from scratch with full end-to-end HTTPS, verifying the complete Celilo module chain:

```
Internet → ISP Router (greenwave) → Firewall (iptables/briq) → Caddy (LXC) → "Hello World"
              ↑                           ↑                        ↑
         port forward              DNAT 192.168.0.253         Let's Encrypt cert
         to 192.168.0.253          → 10.0.10.10               via DNS-01 (Knot)
```

## Prerequisites

- Celilo initialized (`celilo system init`)
- Proxmox service configured for `internal` and `dmz` zones
- Digital Ocean service configured for `external` zone
- SSH keys configured
- Google Cloud project with Gmail API + OAuth credentials

## Test Steps

### Step 1: Deploy Gmail (email verification for Namecheap)

```bash
celilo module import modules/gmail
celilo module deploy gmail
# → OAuth flow opens browser
# → Authorize Gmail access
# → Email search smoke test passes
```

**Verify:** `celilo capability list` shows `email_reader`

### Step 2: Deploy Namecheap (domain registrar)

```bash
celilo module import modules/namecheap
celilo module deploy namecheap
# → Playwright logs into Namecheap
# → Email verification handled automatically (or cookies skip it)
# → API key created, session cookies saved
```

**Verify:** `celilo capability list` shows `dns_registrar`

### Step 3: Deploy dns-external (authoritative DNS)

```bash
celilo module import modules/dns-external
celilo module deploy dns-external
# → Terraform creates DO droplet (or reuses existing)
# → Namecheap container_created hook: enables API, whitelists VPS IP
# → Ansible installs Knot DNS, registers glue records, sets NS records
# → Health check: Knot running, SOA served, NS propagated
```

**Verify:**
```bash
celilo module health dns-external
dig iamtheinternet.org NS +short @8.8.8.8
# → ns1.iamtheinternet.org. ns2.iamtheinternet.org.
dig iamtheinternet.org SOA +short @<vps-ip>
# → dns-ext.iamtheinternet.org. admin.iamtheinternet.org. ...
```

### Step 4: Deploy Greenwave (ISP router / internal firewall)

```bash
celilo module import modules/greenwave
celilo secret set greenwave router_username 'admin'
celilo secret set greenwave router_password '<router-password>'
celilo module config set greenwave router_ip '192.168.0.1'
celilo module deploy greenwave
# → Validates router connectivity
# → Queries public IP
# → Health check passes
```

**Verify:**
```bash
celilo module health greenwave
celilo capability list
# → shows 'firewall' for zone 'internal'
```

### Step 5: Add firewall machine to pool (earmarked for iptables)

```bash
celilo machine add --ip 192.168.0.254 --earmark iptables
# → Detects hardware, zone, hostname
# → Machine added with earmark
```

**Verify:**
```bash
celilo machine list
# → shows briq with "Earmarked: iptables"
```

### Step 6: Deploy iptables (VLAN firewall)

```bash
celilo module import modules/iptables
celilo module config set iptables firewall_ip '192.168.0.254'
celilo module config set iptables nat_ip '192.168.0.253'
celilo module deploy iptables
# → Validates SSH to briq
# → iptables available
# → Health check passes
```

**Note:** The iptables module is currently config-only (manages the firewall
via SSH from hooks). In the future, when machine-based deployment is
supported for existing machines, the earmark will cause the infrastructure
selector to deploy directly to briq instead of creating an LXC.

**Verify:**
```bash
celilo module health iptables
celilo capability list
# → shows 'firewall' for zone 'dmz'
```

### Step 7: Deploy Caddy (reverse proxy with HTTPS)

```bash
celilo module import modules/caddy
celilo module deploy caddy
# → Terraform creates LXC on Proxmox (or reuses existing)
# → Ansible installs Caddy with RFC2136 DNS support
# → on_install hook:
#   1. firewall.exposeService() → iptables → greenwave → port forwards created
#   2. DNS A record: www.iamtheinternet.org → <public-ip>
# → Caddy obtains Let's Encrypt certificate via DNS-01
# → Health check: Caddy running, HTTPS responding, DNS resolving
```

**Verify:**
```bash
celilo module health caddy
```

### Step 8: End-to-End Verification

**From the management machine:**
```bash
# DNS resolves
dig www.iamtheinternet.org A +short
# → <public-ip>

# HTTPS works with valid cert
curl https://www.iamtheinternet.org
# → "Caddy reverse proxy is running"

# Certificate is valid
curl -sv https://www.iamtheinternet.org 2>&1 | grep "subject:"
# → subject: CN=www.iamtheinternet.org
```

**From an external machine (or phone):**
- Open `https://www.iamtheinternet.org` in a browser
- Should show "Caddy reverse proxy is running" with a valid padlock

**Port forwarding chain:**
```bash
# ISP router forwards to firewall NAT IP
# (check greenwave web UI or health check)
celilo hook run greenwave health_check --debug
# → Port 80/443 → 192.168.0.253

# Firewall DNAT to Caddy
ssh root@192.168.0.254 "iptables -t nat -L PREROUTING -n | grep 10.0.10.10"
# → DNAT 192.168.0.253 → 10.0.10.10
```

### Step 9: Health Check All module

```bash
celilo module health
# → All modules should be VERIFIED:
#   gmail        ● healthy
#   namecheap    ● healthy
#   dns-external ● healthy
#   greenwave    ● healthy
#   iptables     ● healthy
#   caddy        ● healthy
```

## Cleanup (if starting fresh)

```bash
# Remove in reverse order
celilo module remove caddy        # destroys LXC
celilo module remove iptables
celilo module remove greenwave
celilo module remove dns-external  # destroys DO droplet
celilo module remove namecheap
celilo module remove gmail
```

## Known Issues / Workarounds

- **Namecheap account lockout**: Too many failed login attempts locks the account for 24 hours. Use `--debug` to watch Playwright and avoid bad credentials.
- **DNS propagation**: NS record changes can take up to 48 hours. The health check will show `warn` until propagated.
- **iptables dry-run**: By default, iptables rules are NOT applied. Set `CELILO_FIREWALL_APPLY=1` to actually create rules on briq.
- **Caddy certificate retry**: If DNS isn't propagated when Caddy first starts, it retries automatically. Restart Caddy after NS propagation: `ssh root@10.0.10.10 systemctl restart caddy`
- **Router port forward API**: The GreenWave router requires exact parameter order and `X-Requested-With: XMLHttpRequest` header. If port forwards silently fail, check the router web UI.
