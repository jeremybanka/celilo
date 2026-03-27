# Firewall Capability Design

## Context

The ISP router (192.168.0.1) can only forward ports to IPs on its own subnet (192.168.0.0/24). Internal services like Caddy run on isolated VLANs (DMZ: 10.0.10.0/24, App: 10.0.20.0/24, etc.) that the router doesn't know about.

The bridge between these networks is `briq` (192.168.0.254) — a dedicated firewall machine that:
- Has interfaces on the home network AND all VLANs
- Performs NAT (DNAT/SNAT) to translate between the router's network and internal VLANs
- Manages iptables filtering rules for cross-VLAN traffic
- Runs WireGuard VPN tunnels (remote access + site-to-site)

**The missing link in the current deployment:**

```
Internet → ISP Router (192.168.0.1)
         → Port forward to 192.168.0.254 (briq/firewall)
         → DNAT: 192.168.0.254 → 10.0.10.10 (Caddy on DMZ VLAN)
```

The reference implementation (`reference_implementation/roles/firewall/`) already has this working. This design wraps it as the `iptables` plugin providing the `firewall` capability.

## How It Works Today (Reference Implementation)

### Machine: `briq` (192.168.0.254)

**Network interfaces:**
- Home network: 192.168.0.254 (same subnet as ISP router)
- VLAN 10 (DMZ): routes to 10.0.10.0/24
- VLAN 20 (App): routes to 10.0.20.0/24
- VLAN 30 (Secure): routes to 10.0.30.0/24
- WireGuard wg0: 10.255.255.1/24 (remote access VPN)
- WireGuard wg1: 10.255.254.1/30 (site-to-site tunnel to dns-ext)

### NAT Translation Pattern

The ISP router forwards to "virtual" home network IPs. The firewall translates them to VLAN IPs:

```
ISP Router port forward:  80/443 → 192.168.0.253
Firewall DNAT:            192.168.0.253 → 10.0.10.10 (web/Caddy)
Firewall SNAT:            10.0.10.10 outbound → 192.168.0.253

ISP Router port forward:  25/465/143/993 → 192.168.0.252
Firewall DNAT:            192.168.0.252 → 10.0.10.20 (mail)
Firewall SNAT:            10.0.10.20 outbound → 192.168.0.252
```

Each service gets a "virtual" IP on 192.168.0.x that the ISP router can forward to. The firewall performs the actual NAT to/from the VLAN IP.

### iptables Rule Structure

**NAT table:**
- PREROUTING chain: DNAT rules (incoming traffic → VLAN IPs)
- POSTROUTING chain: SNAT/MASQUERADE rules (outgoing traffic → home network IPs)

**Filter table (FORWARD chain):**
- VLAN-to-VLAN filtering (which zones can talk to which)
- VPN client access rules
- Specific service-to-service rules (e.g., web ↔ proxy, admin → auth)
- Stateful connection tracking (RELATED,ESTABLISHED)

## Design Decisions

### 1. Plugin: `iptables`, Capability: `firewall`

The `iptables` plugin is specific to this firewall implementation (briq, iptables, specific VLANs). The `firewall` capability is the generic interface that other plugins consume.

Future alternatives could provide the same `firewall` capability with different implementations (e.g., `nftables`, `pfsense`, cloud security groups).

### 2. Capability Functions

```yaml
provides:
  capabilities:
    - name: firewall
      version: 1.0.0
      data:
        firewall_ip: $self:firewall_ip
        home_network_ip: $self:home_network_ip
      functions:
        - add_nat_rule
        - remove_nat_rule
        - list_nat_rules
        - get_virtual_ip
```

**`add_nat_rule(opts)`** — Create a DNAT+SNAT rule pair:
- Allocate a "virtual" IP on 192.168.0.x (or use an existing one)
- Add DNAT: virtual_ip:port → internal_ip:port
- Add SNAT: internal_ip outbound → virtual_ip
- Add FORWARD rules to allow the traffic
- Regenerate and apply iptables rules via Ansible

**`remove_nat_rule(opts)`** — Remove a DNAT+SNAT rule pair

**`list_nat_rules()`** — List current NAT rules

**`get_virtual_ip(internal_ip)`** — Get the virtual 192.168.0.x IP mapped to an internal IP

### 3. Virtual IP Allocation

Each service that needs internet-facing NAT gets a "virtual" IP on the 192.168.0.x network. The firewall plugin manages this allocation:

```
192.168.0.252 → 10.0.10.20 (mail server)
192.168.0.253 → 10.0.10.10 (Caddy/web)
192.168.0.254 → briq itself (firewall)
```

The plugin tracks these mappings in its config and generates the iptables rules template accordingly.

### 4. Two-Step Port Exposure Flow

When Caddy (or any service) needs internet access, two things happen:

**Step 1: Firewall (this plugin)**
- Caddy's `on_install` hook calls `firewall.add_nat_rule()`:
  - Creates DNAT: `192.168.0.253:80 → 10.0.10.10:80`
  - Creates SNAT: `10.0.10.10 → 192.168.0.253`
  - Adds FORWARD rule: allow traffic between home network and DMZ for this service
  - Returns the virtual IP (`192.168.0.253`)

**Step 2: ISP Router (existing greenwave plugin)**
- Caddy's `on_install` hook calls `isp_router.addPortForward()`:
  - Creates port forward: `external:80 → 192.168.0.253:80`
  - Now uses the *virtual IP* (which the router CAN forward to) instead of the VLAN IP

**Full chain:**
```
Internet:80 → ISP Router → 192.168.0.253:80 (virtual IP)
  → briq DNAT → 10.0.10.10:80 (Caddy on DMZ)
  → Caddy responds → briq SNAT → 192.168.0.253 → ISP Router → Internet
```

### 5. Machine Plugin (Not Config-Only)

Unlike greenwave (config-only), the iptables plugin manages actual infrastructure — `briq` is an existing machine in the machine pool. The plugin:
- Targets briq via SSH (same as dns-external targets its VPS)
- Generates iptables rules from templates
- Applies them via Ansible
- No Terraform needed (machine already exists)

### 6. Regenerative Approach

The iptables rules template is **regenerated from all current NAT mappings** every time a rule is added or removed. This is safer than incrementally modifying rules:

1. Read all NAT mappings from plugin config
2. Combine with base filtering rules (VPN, VLAN-to-VLAN, etc.)
3. Generate complete `iptables-rules.v4` from template
4. Apply via Ansible (`iptables-restore`)

### 7. Zone-Aware Forwarding

The plugin knows which VLANs correspond to which zones (from system config):

```yaml
zones:
  dmz:
    vlan: 10
    subnet: 10.0.10.0/24
    gateway: 10.0.10.1
  app:
    vlan: 20
    subnet: 10.0.20.0/24
    gateway: 10.0.20.1
  secure:
    vlan: 30
    subnet: 10.0.30.0/24
    gateway: 10.0.30.1
  internal:
    subnet: 192.168.0.0/24
    gateway: 192.168.0.1
```

When a NAT rule is added, the plugin determines the correct forwarding rules based on the source and destination zones.

## Plugin Structure

```
conductor/plugins/iptables/
├── manifest.yml
├── schema/
│   ├── user_config.json
│   └── secrets.json
├── scripts/
│   ├── firewall-functions.ts     # Capability functions (add/remove/list NAT)
│   ├── validate-config.ts        # Verify SSH access to briq
│   ├── apply-rules.ts            # Generate and apply iptables via SSH
│   └── health-check.ts           # Verify iptables loaded, NAT working
├── ansible/
│   └── roles/
│       └── firewall/             # From reference implementation
│           ├── tasks/
│           │   ├── main.yml
│           │   └── iptables.yml
│           ├── templates/
│           │   └── iptables-rules.v4.j2
│           └── handlers/
│               └── main.yml
└── README.md
```

## Manifest

```yaml
id: iptables
name: iptables Firewall
version: 1.0.0
description: Manages iptables firewall rules and NAT on briq. Provides firewall capability for cross-VLAN port exposure.

provides:
  capabilities:
    - name: firewall
      version: 1.0.0
      data:
        firewall_ip: $self:firewall_ip
        home_network_ip: $self:home_network_ip
      functions:
        - add_nat_rule
        - remove_nat_rule
        - list_nat_rules
        - get_virtual_ip

requires:
  capabilities: []

variables:
  declares:
    - name: firewall_ip
      type: string
      required: true
      description: Firewall management IP (briq on home network)
      source: user
      default: "192.168.0.254"

    - name: home_network_ip
      type: string
      required: true
      description: Firewall's home network IP (used for NAT)
      source: user
      default: "192.168.0.254"

    - name: nat_mappings
      type: array
      required: false
      description: NAT IP mappings (virtual_ip → internal_ip)
      source: user
      default: []

  uses: []

secrets:
  declares: []

hooks:
  validate_config:
    script: ./scripts/validate-config.ts
    timeout: 15000
  health_check:
    script: ./scripts/health-check.ts
    timeout: 30000

resources:
  machine:
    cpu: 2
    memory: 1024
    disk: 10
    zone: internal
```

## Caddy Integration (Updated)

Caddy's `on_install` hook changes from:

```
1. isp_router.addPortForward(80 → 10.0.10.10)  ← FAILS (wrong subnet)
```

To:

```
1. firewall.add_nat_rule(10.0.10.10, [80, 443])   → returns virtual_ip 192.168.0.253
2. isp_router.addPortForward(80 → 192.168.0.253)  → succeeds (correct subnet)
3. isp_router.addPortForward(443 → 192.168.0.253) → succeeds
```

Updated Caddy requires:
```yaml
requires:
  capabilities:
    - name: dns_external
      version: 1.0.0
    - name: isp_router
      version: 1.0.0
    - name: firewall
      version: 1.0.0
```

## Implementation Plan

### Phase 1: iptables Plugin Core

- Create plugin with manifest, schemas
- Implement `validate_config` (SSH to briq, verify access)
- Implement NAT mapping storage and virtual IP allocation
- Implement capability functions (add_nat_rule, list, get_virtual_ip)
- Register in capability loader

### Phase 2: Rule Generation and Application

- Port iptables template from reference implementation
- Generate rules from NAT mappings + base rules
- Apply via SSH (iptables-restore)
- Health check: verify rules loaded

### Phase 3: Caddy Integration

- Update Caddy on_install to call firewall first, then isp_router
- Test full chain: firewall NAT → ISP router port forward → HTTPS works

### Phase 4: WireGuard (Optional, Later)

- wg0 remote access VPN management
- wg1 site-to-site tunnel management
- Peer management (add/remove VPN clients)

## Success Criteria

- [ ] iptables plugin deploys and validates SSH access to briq
- [ ] `add_nat_rule` creates DNAT+SNAT+FORWARD rules
- [ ] Virtual IP allocation works (192.168.0.x mapped to VLAN IPs)
- [ ] iptables rules regenerated and applied via SSH
- [ ] Caddy on_install: firewall NAT → router port forward → HTTPS works
- [ ] Health check verifies rules loaded and NAT functional
- [ ] `curl https://www.iamtheinternet.org` works from the internet
