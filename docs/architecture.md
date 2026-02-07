# Architecture

## What's Running

```
Internet
   ↓
dns-ext (DigitalOcean) ──┬─→ Authoritative DNS (example.net)
   ↓ wg1 tunnel           └─→ SMTP relay (port 25 → tunnel)
   ↓
fw (Home Firewall) ─────┬─→ Wireguard VPN (wg0: remote access, wg1: site-to-site)
   ↓                      └─→ Firewall / NAT / VLAN routing
   ↓
Home Network (VLANs)
   ├─→ VLAN 10: Servers
   │   ├─ web (10.0.10.10) - Caddy web server
   │   ├─ mail (10.0.10.20) - Postfix/Dovecot mail server
   │   └─ dns-resolver (10.0.10.53) - Unbound recursive DNS
   ├─→ VLAN 20: Services
   │   └─ authentik (10.0.20.30) - Identity/SSO (LDAP for mail)
   └─→ VLAN 30: Management
       └─ dns-int (10.0.30.53) - Internal authoritative DNS
```

## Services

- **Mail Server**: Full mail server with LDAP auth, DKIM, SPF, DMARC (10/10 mail-tester score)
- **Identity Management**: Authentik for SSO and LDAP user directory
- **DNS**: Authoritative DNS (Knot) + Recursive resolver (Unbound)
- **Web Server**: Caddy with automatic HTTPS
- **VPN**: Wireguard for remote access and site-to-site tunnel
- **Monitoring**: Health checks with email alerts

## Technology Stack

- **Provisioning**: Terraform (Proxmox + DigitalOcean)
- **Configuration**: Ansible (roles for each service)
- **Secrets**: Ansible Vault + manage-secrets.py (with pydantic validation)
- **Dependencies**: uv (Python package manager)
- **Task Runner**: just (like make, but better)

### External Services
- **dns-ext**: DigitalOcean droplet
  - Authoritative DNS for example.net
  - Wireguard endpoint for inbound SMTP
  - DNAT: port 25 → mail server via tunnel

### Internal Services (Proxmox VMs)
- **mail**: Postfix + Dovecot + OpenDKIM
  - Inbound: via Wireguard tunnel from dns-ext
  - Outbound: via Mailjet SMTP relay
  - Auth: LDAP (Authentik)
  - Users: Managed in Authentik

- **authentik**: Identity management
  - SSO for web services
  - LDAP provider for mail server
  - User/group management

- **web**: Caddy web server
  - Automatic HTTPS (via ACME)
  - Reverse proxy configuration

- **dns-int**: Internal authoritative DNS
  - Private zone for internal services

- **dns-resolver**: Recursive DNS resolver
  - Unbound with DNS-over-TLS

### Firewall (fw)
- **wg0**: Remote access VPN (10.255.255.0/24)
- **wg1**: Site-to-site tunnel to dns-ext (10.255.254.0/30)
- **VLANs**: Routing between VLANs 10, 20, 30, 192

## Key Features

### Mail Server
- ✅ Inbound: via Wireguard tunnel (ISP blocks port 25)
- ✅ Outbound: via Mailjet SMTP relay
- ✅ Authentication: SPF, DKIM, DMARC (10/10 mail-tester)
- ✅ Users: LDAP (Authentik)
- ✅ Envelope rewriting: sender_canonical (fixes "different domains" penalty)
- ✅ Health monitoring: 5-minute tunnel checks with email alerts

### VPN
- ✅ wg0: Remote access for management
- ✅ wg1: Site-to-site tunnel for inbound SMTP
- ✅ Automatic reconnection (PersistentKeepalive)
- ✅ Health checks with auto-restart

### DNS
- ✅ Authoritative: Knot on dns-ext (public)
- ✅ Internal: Knot on dns-int (private)
- ✅ Resolver: Unbound with DNS-over-TLS
- ✅ DDNS: Automatic updates for home IP

### Identity
- ✅ Authentik: SSO for web services
- ✅ LDAP: User directory for mail
- ✅ Groups: Role-based access

## Security
- **Secrets**: Ansible Vault encrypted
- **VPN**: Wireguard ChaCha20-Poly1305 encryption
- **Mail**: TLS for all connections (IMAP, SMTP)
- **Web**: Automatic HTTPS via Let's Encrypt
- **Auth**: LDAP with secure bind
- **Firewall**: iptables with explicit rules
- **Monitoring**: Health checks with alerting

## License

MIT - Use at your own risk. This is a personal project, not production-grade software.

## Credits

Built with:
- Terraform (HashiCorp)
- Ansible (Red Hat)
- Wireguard (Jason A. Donenfeld)
- Postfix, Dovecot, OpenDKIM
- Authentik
- Caddy
- Knot DNS, Unbound
- Python, uv, just