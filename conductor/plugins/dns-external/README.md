# DNS External Plugin

**Status:** Phase 0 Part 3
**Version:** 1.0.0

## Overview

The `dns-external` plugin configures an external authoritative DNS server hosted on a VPS with a static public IP address. This server:

- Runs Knot DNS as an authoritative nameserver
- Supports dynamic DNS updates via TSIG authentication
- Provides ACME challenge TXT record updates for Let's Encrypt
- Establishes a WireGuard tunnel back to the home lab for secure communication
- Provides the `dns_external` capability for other plugins to consume

## Why External DNS?

Home ISPs typically provide dynamic IP addresses that change frequently. DNS nameservers require stable, static IP addresses to function reliably. By hosting the external DNS server on a VPS (e.g., Digital Ocean), we get:

- **Static public IP** - Never changes, reliable for NS records
- **High availability** - Professional datacenter uptime
- **Internet-accessible** - Available even when home network is down
- **Low latency** - Fast DNS responses for external queries

## Architecture

```
Internet ──DNS queries──> VPS (dns-external)
                           ├─ Knot DNS (port 53)
                           └─ WireGuard tunnel ──> Home Lab
```

The VPS acts as the public-facing DNS server while maintaining a secure tunnel to the home lab for:
- Management and monitoring
- Future integration with internal services
- Potential forwarding scenarios

## Prerequisites

- **VPS with public IP** - Pre-existing VPS (manual provisioning for Phase 0)
- **SSH access** - Root SSH access to the VPS
- **Home gateway** - WireGuard-capable firewall at home (e.g., OPNsense)

## Phase 0 Limitations

This Phase 0 implementation focuses on validating the plugin lifecycle and template generation system. The following limitations exist:

- **Manual VPS provisioning** - VPS must exist before plugin installation (automated provisioning in future)
- **Manual zone record management** - DNS zone records are included as commented samples in the generated zone file. Users must edit `/var/lib/knot/zones/<domain>.zone` directly after deployment. Future phases will support dynamic zone record management via Conductor API.
- **No array variables** - Conductor's variable resolution system currently supports only primitive types (strings, numbers, booleans). Complex data structures like zone record arrays will be supported in a future phase.

## Configuration

### User Configuration

**Required** (only one!):

- **vps_ip** - Public IP address of VPS (e.g., `192.0.2.20`)

```bash
conductor plugin config set dns-external vps_ip 192.0.2.20
conductor plugin generate dns-external
```

**Auto-derived** (no user configuration needed):

- **hostname** - Auto-assigned: `dns-ext` (from well-known capability)
- **primary_domain** - From system config `system.primary_domain`
- **vps_hostname** - Auto-derived: `{hostname}.{primary_domain}` (e.g., `dns-ext.example.com`)

**Optional** (with sensible defaults):

- **tsig_key_name** - TSIG key identifier (default: `conductor_ddns`)
- **home_tunnel_ip** - Home side tunnel IP (default: `10.255.254.1/30`)
- **vps_tunnel_ip** - VPS side tunnel IP (default: `10.255.254.2/30`)
- **tunnel_listen_port** - WireGuard listen port (default: `51821`)
- **home_networks** - CIDRs accessible via tunnel (default: `10.0.10.0/24,10.0.20.0/24,10.0.30.0/24`)
- **zone_records** - DNS zone records (default: `[]` - empty, add via UI later)

### Secrets

Generated automatically:
- **knot_ddns_tsig_secret** - TSIG key for DNS updates (base64, 32+ chars)
- **wireguard_vps_private_key** - WireGuard private key for VPS

User-provided:
- **wireguard_home_public_key** - WireGuard public key of home gateway

## Capability: dns_external

This plugin provides the `dns_external` capability (v1.0.0) with the following data:

```yaml
server:
  ip:
    primary: <vps_ip>
```

Other plugins can require this capability to:
- Register DNS records dynamically
- Obtain the external DNS server IP for configuration
- Request ACME challenge record updates

## Generated Output

The plugin generates Ansible configurations (no Terraform - VPS pre-exists):

```
generated/
└── ansible/
    ├── playbook.yml
    └── roles/
        └── dns_authoritative/
            ├── tasks/
            │   ├── main.yml
            │   └── wireguard_tunnel.yml
            ├── templates/
            │   ├── knot.conf.j2
            │   ├── zonefile.j2
            │   └── wg1.conf.j2
            └── handlers/
                └── main.yml
```

## Testing

Compare generated output against reference implementation:

```bash
# Reference implementation location
reference_implementation/ansible/dns.yml
reference_implementation/ansible/roles/dns_authoritative/
```

Expected matches:
- Knot DNS configuration structure
- Zone file format (with auto-generated serial)
- WireGuard tunnel configuration
- TSIG authentication setup

## Deployment

After generation, deploy with Ansible:

```bash
cd /tmp/conductor/plugins/dns-external/generated/ansible
ansible-playbook -i inventory playbook.yml
```

## Dynamic DNS Updates

The TSIG secret allows authenticated updates:

```bash
# Update a DNS record
nsupdate <<EOF
server <vps_ip>
zone example.com.
key ddns_example.com <tsig_secret>
update add www.example.com. 300 A 203.0.113.10
send
EOF
```

## Future Enhancements

See `design/FUTURE_IDEAS.md` for:
- Automated VPS provisioning with Terraform
- Multi-cloud provider support (DO, Linode, Vultr, AWS)
- Automated DNS record management APIs

## References

- [TECHNICAL_DESIGN_PLUGIN_LIFECYCLE.md](../../../design/TECHNICAL_DESIGN_PLUGIN_LIFECYCLE.md) - Section 4
- [Reference Implementation](../../../reference_implementation/docs/dns.md)
- [Knot DNS Documentation](https://www.knot-dns.cz/docs/)
