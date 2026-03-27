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
         → Port forward to 192.168.0.253 (firewall NAT IP)
         → DNAT: 192.168.0.253:80 → 10.0.10.10:80 (Caddy on DMZ VLAN)
```

The reference implementation (`reference_implementation/roles/firewall/`) already has this working. This design wraps it as the `iptables` plugin providing the `firewall` capability.

## How It Works Today (Reference Implementation)

### Machine: `briq` (192.168.0.254)

The firewall has **two IP addresses** on the internal (home) network:
- **192.168.0.254** — management IP (for the firewall itself)
- **192.168.0.253** — NAT IP (for port-forwarded traffic from the internet)

Both are configuration values for the iptables plugin.

**Other interfaces:**
- VLAN 10 (DMZ): routes to 10.0.10.0/24
- VLAN 20 (App): routes to 10.0.20.0/24
- VLAN 30 (Secure): routes to 10.0.30.0/24
- WireGuard wg0: 10.255.255.1/24 (remote access VPN)
- WireGuard wg1: 10.255.254.1/30 (site-to-site tunnel to dns-ext)

### NAT Translation Pattern

All internet-facing traffic goes through a single NAT IP (192.168.0.253). The firewall uses port numbers to distinguish services:

```
ISP Router port forward:  80/443 → 192.168.0.253
Firewall DNAT:            192.168.0.253:80  → 10.0.10.10:80  (Caddy)
Firewall DNAT:            192.168.0.253:443 → 10.0.10.10:443 (Caddy)

ISP Router port forward:  25/465/143/993 → 192.168.0.253
Firewall DNAT:            192.168.0.253:25  → 10.0.10.20:25  (mail)
Firewall DNAT:            192.168.0.253:993 → 10.0.10.20:993 (mail)

Firewall SNAT:            10.0.10.0/24 outbound → MASQUERADE via 192.168.0.254
```

**Limitation:** Only one internal service per external port. This is the same limitation imposed by the ISP router. If two services need port 443, one needs a different external port.

### iptables Rule Structure

**NAT table:**
- PREROUTING chain: DNAT rules (incoming traffic on NAT IP → VLAN IPs by port)
- POSTROUTING chain: MASQUERADE for outbound traffic from VLANs

**Filter table (FORWARD chain):**
- VLAN-to-VLAN filtering (which zones can talk to which)
- VPN client access rules
- Specific service-to-service rules
- Stateful connection tracking (RELATED,ESTABLISHED)

## Design Decisions

### 1. Plugin: `iptables`, Capability: `firewall`

The `iptables` plugin is specific to this firewall implementation (briq, iptables, specific VLANs). The `firewall` capability is the generic interface that other plugins consume.

Future alternatives could provide the same `firewall` capability with different implementations (e.g., `nftables`, `pfsense`, cloud security groups).

### 2. Capability Interface

```yaml
provides:
  capabilities:
    - name: firewall
      version: 1.0.0
      data:
        firewall_ip: $self:firewall_ip
        nat_ip: $self:nat_ip
      functions:
        - add_nat_rule
        - remove_nat_rule
        - list_nat_rules
```

The NAT IP (`192.168.0.253`) is available as capability data — consumers look it up with `$capability:firewall.nat_ip` instead of calling a function.

**`add_nat_rule(opts)`** — Create DNAT + FORWARD rules for a port:

```typescript
interface NatRuleOpts {
  /** Internal IP to forward to (e.g., "10.0.10.10") */
  internalIp: string;
  /** Port to forward (e.g., 80) */
  port: number;
  /** Protocol (default: TCP) */
  protocol?: 'TCP' | 'UDP';
  /** Human-readable description */
  description: string;
}
```

The function:
1. Adds a DNAT entry: `nat_ip:port → internalIp:port`
2. Adds a FORWARD allow rule for this traffic
3. Regenerates the full iptables ruleset
4. Applies via SSH (`iptables-restore`)
5. Verifies the rule is active

**`remove_nat_rule(opts)`** — Remove a DNAT + FORWARD rule

**`list_nat_rules()`** — List current DNAT rules with their internal destinations

### 3. Two-Step Port Exposure Flow

When Caddy (or any service) needs internet access:

**Step 1: Firewall**
- Caddy's `on_install` hook calls `firewall.add_nat_rule()`:
  - Creates DNAT: `192.168.0.253:80 → 10.0.10.10:80`
  - Creates FORWARD rule allowing the traffic
  - Regenerates and applies iptables rules

**Step 2: ISP Router**
- Caddy's `on_install` hook calls `isp_router.addPortForward()`:
  - Creates port forward: `external:80 → 192.168.0.253:80`
  - Uses the NAT IP (which the router CAN forward to)

**Full chain:**
```
Internet:80 → ISP Router → 192.168.0.253:80 (NAT IP on firewall)
  → briq DNAT → 10.0.10.10:80 (Caddy on DMZ VLAN)
  → Caddy responds → briq MASQUERADE → ISP Router → Internet
```

### 4. Machine Earmarking

The iptables plugin needs to deploy to `briq` — a specific existing machine. The system normally prefers container services over machines. To handle this:

**Machine earmarking:** When `briq` is added to the machine pool, it can be marked as dedicated for the `iptables` plugin. The infrastructure selector checks for earmarked machines first:

1. Check for machines earmarked for this specific plugin → use if found
2. Check for container services in the required zone → create LXC
3. Check for available machines in the zone → use if found

This allows the user to control where specific plugins deploy without changing the general preference for containers.

```bash
# Add briq to machine pool, earmarked for iptables
conductor machine add briq --ip 192.168.0.254 --zone internal --earmark iptables
```

### 5. Regenerative Approach

The iptables rules template is **regenerated from all current NAT mappings** every time a rule is added or removed. This is safer than incrementally modifying rules:

1. Read all NAT mappings from plugin config
2. Combine with base filtering rules (VPN, VLAN-to-VLAN, etc.)
3. Generate complete `iptables-rules.v4` from template
4. Apply via SSH (`iptables-restore`)

### 6. Zone-Aware Forwarding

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
│   ├── validate-config.ts        # Verify SSH access to firewall machine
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
description: Manages iptables firewall rules and NAT. Provides firewall capability for cross-VLAN port exposure.

provides:
  capabilities:
    - name: firewall
      version: 1.0.0
      data:
        firewall_ip: $self:firewall_ip
        nat_ip: $self:nat_ip
      functions:
        - add_nat_rule
        - remove_nat_rule
        - list_nat_rules

requires:
  capabilities: []

variables:
  declares:
    - name: firewall_ip
      type: string
      required: true
      description: Firewall management IP
      source: user
      default: "192.168.0.254"

    - name: nat_ip
      type: string
      required: true
      description: NAT IP for port-forwarded traffic from ISP router
      source: user
      default: "192.168.0.253"

    - name: nat_rules
      type: array
      required: false
      description: Current NAT port mappings (managed by capability functions)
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

Caddy's `on_install` hook becomes:

```typescript
// Step 1: Create NAT rule on firewall
const firewall = context.capabilities.firewall;
await firewall.add_nat_rule({ internalIp: '10.0.10.10', port: 80, description: 'Caddy HTTP' });
await firewall.add_nat_rule({ internalIp: '10.0.10.10', port: 443, description: 'Caddy HTTPS' });
const natIp = config.firewall_nat_ip; // 192.168.0.253 from capability data

// Step 2: Create port forward on ISP router (to NAT IP, not VLAN IP)
const router = context.capabilities.isp_router;
await router.addPortForward({ externalPort: 80, internalPort: 80, internalIp: natIp, protocol: 'TCP', description: 'Caddy HTTP' });
await router.addPortForward({ externalPort: 443, internalPort: 443, internalIp: natIp, protocol: 'TCP', description: 'Caddy HTTPS' });

// Step 3: Get public IP and register DNS
const publicIp = await router.getPublicIp();
// nsupdate: www.iamtheinternet.org → publicIp
```

## Implementation Plan

### Phase 1: iptables Plugin Core

- Create plugin with manifest, schemas
- Implement `validate_config` (SSH to firewall machine)
- Implement NAT rule storage
- Implement capability functions (add_nat_rule, list, remove)
- Register in capability loader
- Machine earmarking support in infrastructure selector

### Phase 2: Rule Generation and Application

- Port iptables template from reference implementation
- Generate rules from NAT mappings + base rules
- Apply via SSH (iptables-restore)
- Health check: verify rules loaded

### Phase 3: Caddy Integration

- Update Caddy on_install to call firewall first, then isp_router with NAT IP
- Test full chain: firewall NAT → ISP router port forward → HTTPS works

### Phase 4: WireGuard (Later)

- wg0 remote access VPN management
- wg1 site-to-site tunnel management
- Peer management (add/remove VPN clients)

## Success Criteria

- [ ] iptables plugin deploys to earmarked machine (briq)
- [ ] `add_nat_rule` creates DNAT+FORWARD rules and applies via SSH
- [ ] NAT IP (192.168.0.253) available as capability data
- [ ] iptables rules regenerated and applied correctly
- [ ] Caddy on_install: firewall NAT → router port forward (to NAT IP) → HTTPS works
- [ ] Health check verifies rules loaded and NAT functional
- [ ] `curl https://www.iamtheinternet.org` works from the internet
