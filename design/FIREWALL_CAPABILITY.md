# Firewall Capability Design

## Context

The home lab has multiple network boundaries, each managed by a different device:
- **ISP router** (greenwave) — boundary between internet and the internal network
- **Linux firewall** (iptables) — boundary between internal network and VLANs (dmz, app, secure)

Both devices perform the same fundamental operation: **port forwarding between zones**. This design unifies them under a single `firewall` capability, scoped by zone.

## The Unified Firewall Capability

### Zone-Scoped Capabilities

Currently, capabilities are singletons — only one plugin can provide a given capability. This design introduces **zone-scoped capabilities**: multiple plugins can provide the same capability, each for different zones.

```
greenwave provides: firewall for zone internal (has external interface)
iptables  provides: firewall for zone dmz, app, secure (has internal interface)
```

When a plugin needs the `firewall` capability, it specifies which zone it's in. The system finds the right provider:

```typescript
// Caddy is in the DMZ zone → gets iptables
const firewall = capabilities.getForZone('firewall', 'dmz');

// A hypothetical service in the internal zone → gets greenwave
const firewall = capabilities.getForZone('firewall', 'internal');
```

### The Recursive Protocol

Every firewall implements the same interface: `exposeService()`. The protocol is recursive:

1. **Plugin calls `exposeService()`** on its zone's firewall
2. **Firewall creates local forwarding rules** (DNAT, FORWARD)
3. **If the firewall has an `external` interface** → done, return public IP
4. **If not** → find the `firewall` capability on the upstream zone, call `exposeService()` on it
5. **Cascade the result** back through the chain

**Example: Caddy in DMZ → Internet**

```
Caddy (dmz, 10.0.10.10)
  → calls iptables.exposeService({ ports: [80, 443] })
    → iptables creates DNAT: 192.168.0.253:80 → 10.0.10.10:80
    → iptables has no external interface
    → iptables finds firewall for zone 'internal' → greenwave
    → calls greenwave.exposeService({ ports: [80, 443], internalIp: 192.168.0.253 })
      → greenwave creates port forward: external:80 → 192.168.0.253:80
      → greenwave HAS external interface
      → greenwave returns { externalIp: "203.0.113.10" }
    → iptables returns { externalIp: "203.0.113.10" }
  → Caddy registers DNS: www.domain → 203.0.113.10
```

**Example: Service on internal network → Internet**

```
WebApp (internal, 192.168.0.100)
  → calls greenwave.exposeService({ ports: [8080] })
    → greenwave creates port forward: external:8080 → 192.168.0.100:8080
    → greenwave HAS external interface
    → returns { externalIp: "203.0.113.10" }
```

No iptables involved — greenwave handles it directly.

### Zone Creation

Before a firewall is deployed, only the `internal` zone exists. Each firewall declares which additional zones it creates:

```yaml
# iptables manifest
provides:
  capabilities:
    - name: firewall
      zones: [dmz, app, secure]
      data:
        nat_ip: $self:nat_ip
        upstream_zone: internal
```

```yaml
# greenwave manifest
provides:
  capabilities:
    - name: firewall
      zones: [internal]
      data:
        has_external: true
        router_ip: $self:router_ip
```

**Implications:**
- Proxmox can only deploy to zones that have a firewall provider
- Caddy (requires dmz) can't deploy until iptables provides it
- System init starts with only `internal` zone available

## Capability Interface

```typescript
interface FirewallCapability {
  /**
   * Expose a service to the next upstream zone (ultimately the internet).
   * Handles the full chain recursively.
   */
  exposeService(opts: ExposeServiceOpts): Promise<ExposeServiceResult>;

  /**
   * Remove a previously exposed service
   */
  unexposeService(opts: UnexposeServiceOpts): Promise<void>;

  /**
   * List currently exposed services
   */
  listExposedServices(): Promise<ExposedService[]>;
}

interface ExposeServiceOpts {
  /** Internal IP to expose */
  internalIp: string;
  /** Ports to expose */
  ports: number[];
  /** Protocol (default: TCP) */
  protocol?: 'TCP' | 'UDP';
  /** Human-readable description */
  description: string;
}

interface ExposeServiceResult {
  /** Public IP the service is reachable at */
  externalIp: string;
  /** NAT IP on the firewall's network (for reference) */
  natIp: string;
}
```

## Implementation: Two Plugins

### `iptables` Plugin

**Provides:** `firewall` for zones `dmz`, `app`, `secure`
**Upstream zone:** `internal`
**Machine:** User's choice (earmarked machine or LXC)

Functionality:
- DNAT/SNAT rules via iptables
- FORWARD rules for cross-VLAN traffic
- Regenerative rule generation from template
- When `exposeService()` is called, creates local rules then delegates to upstream (greenwave)

### `greenwave` Plugin (Updated)

**Provides:** `firewall` for zone `internal`
**Has external:** Yes (ISP router with internet access)

Functionality (already implemented):
- Port forwarding via router REST API
- Public IP discovery
- When `exposeService()` is called, creates port forward and returns public IP

The greenwave plugin already has `addPortForward` and `getPublicIp`. It just needs to be wrapped in the `firewall` capability interface.

## Changes to Capability System

### Zone-Scoped Registration

```sql
-- Current: one provider per capability name
capabilities (plugin_id, capability_name, version, data)

-- New: add zones column
capabilities (plugin_id, capability_name, version, data, zones)
-- zones is JSON array: ["dmz", "app", "secure"] or ["internal"]
```

### Zone-Scoped Lookup

```typescript
// Current
const provider = findCapabilityProvider('firewall');

// New
const provider = findCapabilityProviderForZone('firewall', 'dmz');
// Returns iptables (provides firewall for dmz)

const provider = findCapabilityProviderForZone('firewall', 'internal');
// Returns greenwave (provides firewall for internal)
```

### Zone-Aware Capability Functions

The capability loader builds the function interface with zone awareness:

```typescript
// In the hook context:
context.capabilities.firewall // → the firewall for THIS plugin's zone
```

The loader looks up the deploying plugin's zone and finds the matching firewall provider.

## Plugin Structures

### `iptables` Plugin

```
conductor/plugins/iptables/
├── manifest.yml
├── schema/
│   ├── user_config.json
│   └── secrets.json
├── scripts/
│   ├── firewall-functions.ts     # exposeService, unexposeService, listExposedServices
│   ├── validate-config.ts        # Verify SSH access
│   ├── apply-rules.ts            # Generate and apply iptables via SSH
│   └── health-check.ts           # Verify rules loaded
├── ansible/
│   └── templates/
│       └── iptables-rules.v4.j2
└── README.md
```

### `greenwave` Plugin (Updated Manifest)

```yaml
# Add firewall capability alongside isp_router
provides:
  capabilities:
    - name: isp_router
      version: 1.0.0
      # ... existing ...
    - name: firewall
      version: 1.0.0
      zones: [internal]
      data:
        has_external: true
        router_ip: $self:router_ip
      functions:
        - expose_service
        - unexpose_service
        - list_exposed_services
```

## Caddy Integration (Final)

Caddy requires only `firewall` (for its zone) and `dns_external`:

```yaml
requires:
  capabilities:
    - name: dns_external
      version: 1.0.0
    - name: firewall
      version: 1.0.0
    # No isp_router — firewall handles it
```

Caddy's `on_install` hook:

```typescript
const firewall = context.capabilities.firewall; // zone-matched
const result = await firewall.exposeService({
  internalIp: containerIp,
  ports: [80, 443],
  protocol: 'TCP',
  description: 'Caddy HTTPS reverse proxy',
});

// Register DNS with the external IP the firewall chain discovered
await registerDnsARecord(`www.${primaryDomain}`, result.externalIp);
```

## Implementation Plan

### Phase 1: Zone-Scoped Capabilities

- Add `zones` field to capability schema and database
- Update capability registration to store zones
- Update capability lookup to filter by zone
- Update capability loader to provide zone-matched functions

### Phase 2: Greenwave as Firewall Provider

- Update greenwave manifest to provide `firewall` for `internal` zone
- Implement `exposeService` wrapper around existing `addPortForward` + `getPublicIp`
- Register in capability loader

### Phase 3: iptables Plugin

- Create plugin with manifest, schemas
- Implement `validate_config` (SSH to firewall machine)
- Implement `exposeService` with recursive upstream delegation
- iptables rule generation and application
- Machine earmarking support
- Health check

### Phase 4: Caddy Simplification

- Remove `isp_router` requirement from Caddy
- Simplify `on_install` to single `firewall.exposeService()` call
- Test full chain

## Success Criteria

- [ ] Zone-scoped capabilities work (multiple providers of same capability)
- [ ] iptables plugin deploys and creates NAT rules
- [ ] greenwave provides `firewall` for internal zone
- [ ] Recursive chain: iptables → greenwave → internet
- [ ] Caddy makes one call, gets external IP back
- [ ] `curl https://www.iamtheinternet.org` works from the internet
- [ ] Health checks verify the full chain
