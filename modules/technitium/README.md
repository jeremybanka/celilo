# Technitium DNS Server Module

Internal DNS resolver and authoritative server for split-horizon DNS using [Technitium DNS Server](https://technitium.com/dns/).

## What It Does

- **Recursive resolver**: Forwards external DNS queries to upstream servers (e.g., 1.1.1.1)
- **Authoritative zones**: Hosts internal DNS zones so internal hostnames resolve to internal IPs
- **Split-horizon DNS**: Internal clients get internal IPs; external clients are unaffected
- **Web UI**: Admin interface on port 5380 for zone and record management
- **HTTP API**: Programmatic DNS record management for other modules

## Zone & Network

- **Zone**: internal (backbone service reachable from all zones)
- **Hostname**: dns-int (auto-assigned from well-known capability)
- **Ports**: 53 (DNS), 5380 (Web UI / API)

## Variables

### User-Configurable

| Variable | Type | Required | Default | Description |
|----------|------|----------|---------|-------------|
| `upstream_dns` | string | no | `1.1.1.1` | Upstream DNS forwarder |
| `hostname` | string | no | `dns-int` | Container hostname |

### Auto-Derived

| Variable | Source | Description |
|----------|--------|-------------|
| `primary_zone` | system config | DNS zone (from `primary_domain` -- enables split-horizon) |
| `vmid` | IPAM | Proxmox VM ID |
| `container_ip` | IPAM | Container IP from internal zone subnet |
| `target_node` | infrastructure | Proxmox node |
| `lxc_template` | infrastructure | LXC template path |
| `gateway` | zone config | Internal zone gateway |
| `vlan` | zone config | Internal zone VLAN tag |

## Secrets

| Secret | Description |
|--------|-------------|
| `admin_password` | Technitium web UI admin password (user-provided) |
| `api_token` | API token for programmatic record management |

## Capability: `dns_internal`

This module provides the `dns_internal` capability (v1.0.0).

**Data exposed:**
- `server.ip` - Container IP address
- `server.hostname` - Container hostname
- `api.port` - Web API port (5380)
- `api.protocol` - API protocol (http)
- `dns.port` - DNS port (53)
- `dns.primary_zone` - Internal zone name

**Functions:**
- `register_record` - Register DNS records programmatically

**Secrets (with access control):**
- `api_token` - Readable by modules consuming `dns_internal`

## System DNS Integration

After deploying Technitium, update the system DNS configuration to point at it:

```bash
conductor system config set dns.primary <technitium-container-ip>
```

This causes other modules to use Technitium as their DNS resolver on their next deploy cycle.

## Machine Resources

- CPU: 1 core
- Memory: 512 MB
- Disk: 10 GB
- Storage: local-lvm
