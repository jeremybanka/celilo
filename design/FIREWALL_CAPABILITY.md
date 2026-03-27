# Firewall Capability Design

## Context

The ISP router can only forward ports to IPs on its own subnet. Internal services like Caddy run on isolated VLANs that the router doesn't know about. A firewall bridges these networks.

The firewall:
- Has interfaces on the home (internal) network AND one or more VLANs
- Performs NAT (DNAT/SNAT) to translate between the internal network and VLANs
- Manages iptables filtering rules for cross-VLAN traffic
- Optionally runs WireGuard VPN tunnels

The `iptables` plugin implements this using Linux iptables. Other implementations (nftables, pfsense) could provide the same `firewall` capability.

## Key Architectural Insight: The Firewall Creates Zones

Before a firewall plugin is deployed, Conductor only has access to the `internal` zone. The firewall declares which additional zones it manages:

```
Without firewall: internal only
With firewall:    internal + dmz + app + secure (depends on configuration)
```

**Implications:**
- Proxmox service setup should only offer zones the firewall supports
- Caddy (which requires `dmz`) can't deploy until a firewall provides that zone
- Zone availability is dynamic, based on what the firewall is configured to bridge

## The Full Inbound Flow: "The Buck Stops Here"

When a service needs internet exposure, it makes **one call** to the firewall:

```typescript
const result = await firewall.exposeService({
  internalIp: '10.0.10.10',
  ports: [80, 443],
  protocol: 'TCP',
  description: 'Caddy HTTPS',
});
// result.externalIp = "203.0.113.10" (public IP)
```

The firewall handles the entire chain:

**Case 1: Firewall has an `external` interface (direct internet)**
- Creates DNAT/FORWARD rules
- Returns its own external IP
- No upstream router needed

**Case 2: Firewall has only `internal` interface (behind ISP router)**
- Creates DNAT from its NAT IP (e.g., 192.168.0.253) to the internal service
- Looks up the `isp_router` capability
- Calls `isp_router.addPortForward()` to forward from internet to the NAT IP
- Calls `isp_router.getPublicIp()` to get the external IP
- Returns the external IP

The calling plugin (Caddy) doesn't know or care whether there's an ISP router involved. It gets back an external IP and proceeds.

```
Full chain (Case 2):
Internet:80 → ISP Router → 192.168.0.253:80 (firewall NAT IP)
  → Firewall DNAT → 10.0.10.10:80 (Caddy on DMZ)
  → Caddy responds → Firewall MASQUERADE → ISP Router → Internet
```

## Design Decisions

### 1. Plugin: `iptables`, Capability: `firewall`

Generic capability, specific implementation. Future alternatives could provide the same interface.

### 2. Two Firewall IPs on Internal Network

The firewall has two configurable IPs on the internal network:
- **Management IP** — for SSH access, administration (default: 192.168.0.254)
- **NAT IP** — for port-forwarded traffic from the internet (default: 192.168.0.253)

These are configuration values, not hardcoded.

### 3. Capability Interface

```yaml
provides:
  capabilities:
    - name: firewall
      version: 1.0.0
      data:
        firewall_ip: $self:firewall_ip
        nat_ip: $self:nat_ip
        zones: $self:zones
      functions:
        - expose_service
        - unexpose_service
        - list_exposed_services
```

**`expose_service(opts)`** — The primary function. Handles the full chain:

```typescript
interface ExposeServiceOpts {
  /** Internal IP to expose (e.g., "10.0.10.10") */
  internalIp: string;
  /** Ports to expose */
  ports: number[];
  /** Protocol (default: TCP) */
  protocol?: 'TCP' | 'UDP';
  /** Human-readable description */
  description: string;
}

interface ExposeServiceResult {
  /** Public IP that the service is reachable on */
  externalIp: string;
  /** NAT IP on the internal network (for reference) */
  natIp: string;
}
```

The function:
1. Creates DNAT entries: `nat_ip:port → internalIp:port`
2. Creates FORWARD rules allowing the traffic
3. Regenerates the full iptables ruleset and applies via SSH
4. If no `external` interface: calls `isp_router` capability to create port forwards
5. Returns the external IP

**`unexpose_service(opts)`** — Reverse the above

**`list_exposed_services()`** — List current exposures with their external IPs

### 4. Zone Declaration

The manifest declares which zones the firewall manages:

```yaml
variables:
  declares:
    - name: zones
      type: array
      required: true
      description: Network zones this firewall manages (in addition to internal)
      source: user
      default: ["dmz"]
```

When the firewall is deployed, Conductor learns which zones are now available. This gates:
- Which zones Proxmox can deploy containers to
- Which plugins can be deployed (Caddy requires `dmz`)

### 5. Machine or LXC — User's Choice

The firewall can run on a dedicated machine (earmarked) or in an LXC container. Machine earmarking lets the user override the default container preference:

```bash
conductor machine add my-firewall --ip 192.168.0.254 --zone internal --earmark iptables
```

Infrastructure selector priority:
1. Earmarked machines for this plugin → use if found
2. Container services in the required zone → create LXC
3. Available machines in the zone → use if found

### 6. Regenerative iptables Rules

The iptables ruleset is **fully regenerated** from all current state every time:

1. Read all exposed services from plugin config
2. Read zone definitions and VLAN configuration
3. Combine with base filtering rules (VPN, VLAN-to-VLAN, conntrack)
4. Generate complete `iptables-rules.v4` from template
5. Apply via SSH (`iptables-restore`)
6. Verify rules are active

### 7. Optional `isp_router` Dependency

The firewall optionally consumes `isp_router`:

```yaml
requires:
  capabilities: []  # isp_router is optional — checked at runtime
```

If `isp_router` is available, `expose_service` uses it for upstream port forwarding. If not (firewall has direct external interface), it skips the upstream step.

## Plugin Structure

```
conductor/plugins/iptables/
├── manifest.yml
├── schema/
│   ├── user_config.json
│   └── secrets.json
├── scripts/
│   ├── firewall-functions.ts     # Capability functions (expose/unexpose/list)
│   ├── validate-config.ts        # Verify SSH access to firewall
│   ├── apply-rules.ts            # Generate and apply iptables via SSH
│   └── health-check.ts           # Verify iptables loaded, services exposed
├── ansible/
│   └── roles/
│       └── firewall/             # Adapted from reference implementation
│           ├── tasks/
│           │   ├── main.yml
│           │   └── iptables.yml
│           ├── templates/
│           │   └── iptables-rules.v4.j2
│           └── handlers/
│               └── main.yml
└── README.md
```

## Caddy Integration (Simplified)

Caddy now only needs to know about the firewall — not the ISP router:

```yaml
requires:
  capabilities:
    - name: dns_external
      version: 1.0.0
    - name: firewall
      version: 1.0.0
    # isp_router removed — firewall handles it
```

Caddy's `on_install` hook:

```typescript
const firewall = context.capabilities.firewall;
const result = await firewall.exposeService({
  internalIp: containerIp,
  ports: [80, 443],
  protocol: 'TCP',
  description: 'Caddy HTTPS reverse proxy',
});
// result.externalIp = "203.0.113.10"

// Register DNS
await registerDnsARecord(`www.${primaryDomain}`, result.externalIp);
```

One call to the firewall. Everything else is handled internally.

## Implementation Plan

### Phase 1: iptables Plugin Core + Zone System

- Create plugin with manifest, schemas
- Implement `validate_config` (SSH to firewall)
- Zone declaration and availability gating
- Machine earmarking support
- Register in capability loader

### Phase 2: Expose/Unexpose Service

- Implement `expose_service` capability function
- DNAT/FORWARD rule generation
- Optional `isp_router` upstream integration
- Rule regeneration and application via SSH

### Phase 3: Caddy Integration

- Simplify Caddy to call `firewall.exposeService()` only
- Remove direct `isp_router` dependency from Caddy
- Test full chain: firewall → (optional ISP router) → HTTPS works

### Phase 4: WireGuard (Later)

- wg0 remote access VPN management
- wg1 site-to-site tunnel management

## Success Criteria

- [ ] iptables plugin deploys (machine or LXC)
- [ ] Zone availability updates when firewall is deployed
- [ ] `expose_service` creates NAT rules and upstream port forwards
- [ ] Single call from Caddy handles the entire inbound chain
- [ ] iptables rules regenerated and applied correctly
- [ ] `curl https://www.iamtheinternet.org` works from the internet
- [ ] Health check verifies rules loaded and services exposed
