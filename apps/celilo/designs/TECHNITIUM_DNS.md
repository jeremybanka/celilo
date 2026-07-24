# Technitium DNS Server Module

## Context

The homelab currently handles DNS registration via Namecheap (external registrar) and previously had an archived `dns-external` module for authoritative external DNS. What's missing is an **internal DNS resolver and authoritative server** for split-horizon DNS -- so internal devices resolve internal IPs for services, while external clients resolve public IPs.

[Technitium DNS Server](https://technitium.com/dns/) is an open-source, cross-platform DNS server that supports:
- Authoritative DNS zones (internal zones)
- DNS resolver / forwarder (recursive resolution for clients)
- Split-horizon DNS (different answers for internal vs external queries)
- DHCP server (optional, not in scope for v1)
- Web-based admin UI (port 5380)
- DNS-over-HTTPS, DNS-over-TLS (optional, future)
- HTTP API for programmatic zone/record management

## User's Vision

Deploy Technitium as an LXC container in the **internal zone** to serve as the primary internal DNS resolver for the homelab. Internal machines and containers point their DNS at Technitium, which:

1. Resolves internal hostnames to internal IPs (authoritative for internal zones)
2. Forwards external queries upstream (recursive resolver)
3. Provides split-horizon: internal clients get internal IPs for homelab services, external clients are unaffected

## Design Decisions

### 1. Module Category: Full Infrastructure

Technitium runs as a containerized service, same pattern as Caddy/Homebridge. Needs:
- Terraform for LXC provisioning
- Ansible for installation and configuration
- Zone: **internal** (DNS is a backbone service reachable from all zones; internal is the natural home since it doesn't serve internet traffic)
- Hostname: **dns-int** (auto-assigned from well-known capability)

**Zone rationale:** Internal was chosen over DMZ because:
- Technitium does not take requests from the internet
- It takes requests from servers in dmz, app, secure, and internal zones
- DMZ hosts don't typically take requests from app/secure zones
- Many clients are in the internal zone; placing DNS there avoids cross-zone routing complexity

The well-known capability table in MODULE_DEVELOPMENT_GUIDE will be updated from `zone: app` to `zone: internal`.

### 2. Installation Method

Technitium provides a Linux install script. For an LXC container running Debian/Ubuntu:
```bash
curl -sSL https://download.technitium.com/dns/install.sh | sudo bash
```

Ansible will handle this idempotently (check if already installed, install if not).

### 3. Provided Capability: `dns_internal`

`dns_internal` is a **well-known capability** (defined in MODULE_DEVELOPMENT_GUIDE) with:
- Auto-hostname: `dns-int`
- Auto-zone: `internal`

Technitium provides this capability so other modules can:
- Look up the DNS server IP for use as their resolver
- Register DNS records (A, CNAME, etc.) for their services via API

**Capability data:**
```yaml
provides:
  capabilities:
    - name: dns_internal
      version: 1.0.0
      data:
        server:
          ip: $self:container_ip
          hostname: $self:hostname
        api:
          port: 5380
          protocol: http
        dns:
          port: 53
          primary_zone: $self:primary_zone
      functions:
        - register_record
      secrets:
        - name: api_token
          type: string
          readable_by: ["dns_internal"]
          secret_ref: $secret:api_token
```

### 4. Required Capabilities

None. Technitium manages its own internal zones independently and does not need a domain registrar.

### 5. Variables

**User-configurable:**
- `upstream_dns` - Upstream DNS forwarder (default: `1.1.1.1`)

**Auto-derived (zero-config via well-known capability + IPAM):**
- `primary_zone` - From system `primary_domain` (the zone Technitium is authoritative for, enabling split-horizon: same domain, different answers inside vs outside)
- `hostname` - Auto-assigned `dns-int` from well-known capability
- `container_ip` - IPAM auto-allocated from `internal` zone subnet
- `vmid` - IPAM auto-allocated
- `target_node`, `lxc_template` - From infrastructure

### 6. Interaction with `dns.primary` System Config

The system already has a `dns.primary` configuration item that gets injected into every container's `systemd-resolved` config as their DNS resolver. After deploying Technitium, the user should manually update this:

```bash
celilo system config set dns.primary <technitium-container-ip>
```

This is intentionally manual -- modules do not modify system configuration. The relationship is:
- Technitium's `dns_internal` capability exposes its IP
- The user decides when to point `dns.primary` at it
- Other modules pick up the new DNS on their next generate/deploy cycle

### 7. Secrets

- `api_token` - Technitium API token for programmatic zone/record management
- `admin_password` - Admin UI password (collected from user during config interview)

### 8. Ansible Roles

**Role: `technitium`**
- Install Technitium DNS via official install script (`install.sh`)
- Configure as systemd service (already handled by install script)
- Set admin password via API
- Set up primary internal zone via API
- Configure upstream forwarders via API

### 9. Machine Resources

- CPU: 1
- Memory: 512 MB
- Disk: 10 GB
- Storage: local-lvm
- Zone: internal

## Capability Interaction Map

```
    +-------------+
    |  technitium |
    |(dns_internal)|
    +------+------+
           |
    provides: dns_internal
    (server IP, API, zone)
           |
    +------+-------+------+
    |      |       |      |
 (any module that needs internal DNS
  resolution or record registration)
```

**Modules that could consume `dns_internal` (as optional dependency):**
- **caddy** - Register reverse proxy hostnames in internal DNS
- **homebridge** - Register its hostname for local access
- **authentik** - Register auth subdomain internally
- Any future module needing internal DNS records

**Note:** Consuming `dns_internal` is **optional** for all modules. They work without it but get automatic DNS registration when Technitium is deployed. The manifest schema supports `optional.capabilities` (added in HOOK_API_V2 Phase 3).

## Implementation Plan

### Phase 1: Basic Module Structure
1. Create `modules/technitium/manifest.yml`
2. Create Terraform templates for LXC provisioning
3. Create Ansible role for Technitium installation
4. Create basic hooks (health_check)
5. Update well-known capability table in MODULE_DEVELOPMENT_GUIDE (`dns_internal` zone: `app` -> `internal`)

### Phase 2: Capability Registration
1. Define `dns_internal` capability in manifest
2. Implement `register_record` capability function
3. Wire up API token secret management

### Phase 3: Module Integration (Future)
1. Add `dns_internal` as optional capability to caddy, homebridge, authentik
2. Implement auto-registration hooks in consuming modules

## Testing Strategy

- Unit tests: manifest validation, variable resolution
- Integration tests: module import, config interview, generation
- Manual validation: Terraform template output, Ansible playbook structure
- E2e: deploy to test Proxmox (requires user approval)

## Critical Files

**New:**
- `modules/technitium/manifest.yml`
- `modules/technitium/terraform/main.tf.tpl`
- `modules/technitium/terraform/variables.tf.tpl`
- `modules/technitium/terraform/outputs.tf.tpl`
- `modules/technitium/ansible/roles/technitium/tasks/main.yml`
- `modules/technitium/ansible/roles/technitium/handlers/main.yml`
- `modules/technitium/scripts/health-check.ts`
- `modules/technitium/README.md`

**Modified:**
- `reference/MODULE_DEVELOPMENT_GUIDE.md` - Update well-known capability zone

**Reference:**
- `modules/caddy/manifest.yml` - Full infrastructure module pattern
- `modules/caddy/terraform/` - Terraform template pattern
- `modules/homebridge/ansible/` - Ansible role pattern
