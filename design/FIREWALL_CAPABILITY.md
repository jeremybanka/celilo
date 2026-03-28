# Firewall Capability Design

## Context

The home lab has multiple network boundaries, each managed by a different device:
- **ISP router** (greenwave) — boundary between internet and the internal network
- **Linux firewall** (iptables) — boundary between internal network and VLANs (dmz, app, secure)

Both devices perform the same fundamental operation: **port forwarding between zones** and **packet filtering**. This design unifies them under a single `firewall` capability, scoped by zone.

Note: Packet filtering (allowing specific cross-zone traffic) is a near-future concern. The greenwave router may not support it — it would either no-op or error. This design focuses on port exposure first; filtering rules will be added to the interface later.

## The Unified Firewall Capability

### Zone-Scoped Capabilities

Currently, capabilities are singletons. This design introduces **zone-scoped capabilities**: multiple modules can provide the same capability, each for different zones.

```
# Example configuration (varies per user):
greenwave provides: firewall for zone internal (has external interface)
iptables  provides: firewall for zones dmz, app, secure (upstream: internal)
```

The zones a firewall provides are **configuration**, not hardcoded in the manifest. The manifest declares what zones the module *can* manage; the user configures which are active.

Capability lookup accepts an optional zone parameter:

```typescript
// Zone-scoped lookup
const firewall = capabilities.get('firewall', 'dmz');    // → iptables
const firewall = capabilities.get('firewall', 'internal'); // → greenwave

// Zone-less lookup (for non-zone-scoped capabilities)
const dns = capabilities.get('dns_external');              // → dns-external
const email = capabilities.get('email_reader');            // → gmail
```

The zone parameter is optional. Capabilities that don't care about zones ignore it. Firewalls require it and error if not provided.

### The Recursive Protocol

Every firewall implements `exposeService()`. The protocol is recursive — each firewall **delegates upstream first, then creates local rules only on success**:

1. **Module calls `exposeService()`** on its zone's firewall
2. **Firewall checks if it has an `external` interface** → if yes, create rules and return
3. **If not** → find the `firewall` on the upstream zone, call `exposeService()` on it
4. **If upstream succeeds** → create local forwarding rules
5. **Cascade the result** back through the chain

This ordering prevents orphaned rules: local DNAT is only created after confirming the upstream path exists.

**Parameters:**

```typescript
interface ExposeServiceOpts {
  /** Internal IP to expose */
  internalIp: string;
  /** Ports to expose (individual or ranges) */
  ports: Array<number | { start: number; end: number }>;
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

**Example: Caddy in DMZ → Internet**

```
Caddy (dmz, 10.0.10.10)
  → calls iptables.exposeService({ internalIp: '10.0.10.10', ports: [80, 443] })
    → iptables has no external interface
    → iptables finds firewall for 'internal' → greenwave
    → calls greenwave.exposeService({ internalIp: '192.168.0.253', ports: [80, 443] })
      → greenwave creates port forward: external:80 → 192.168.0.253:80
      → greenwave HAS external interface
      → greenwave returns { externalIp: "203.0.113.10" }
    → iptables creates DNAT: 192.168.0.253:80 → 10.0.10.10:80  (only after upstream confirmed)
    → iptables returns { externalIp: "203.0.113.10" }
  → Caddy registers DNS: www.domain → 203.0.113.10
```

**Example: Service on internal network → Internet**

```
WebApp (internal, 192.168.0.100)
  → calls greenwave.exposeService({ internalIp: '192.168.0.100', ports: [8080] })
    → greenwave creates port forward: external:8080 → 192.168.0.100:8080
    → greenwave HAS external interface
    → returns { externalIp: "203.0.113.10" }
```

No iptables involved — greenwave handles it directly.

### Zones and Deployment

Zones are **infrastructure concepts** that exist when the infrastructure supports them:

- **Proxmox** can deploy to any zone it's configured for (internal, dmz, app, secure, external)
- **Modules** can deploy to any zone Proxmox supports
- **Port forwarding/exposure** requires a `firewall` capability on that zone
- **If no firewall exists** for the zone, `exposeService()` fails at that step — not at deploy

This means you can deploy Caddy to the DMZ zone via Proxmox without a firewall. Caddy will be deployed and running. But when its `on_install` hook tries to expose ports, it will fail if no firewall exists for `dmz`. The module will be INSTALLED but not fully functional.

**Deployment sequence example:**

1. Initialize conductor → `internal` zone exists
2. Set up Proxmox service → configured for `internal` and `dmz`
3. Deploy Caddy to DMZ → works (LXC created, Caddy installed)
4. Caddy's `on_install` calls `firewall.exposeService()` → **fails** (no firewall for dmz)
5. Deploy iptables → configured for dmz, app, secure (upstream: internal)
6. Deploy greenwave → configured for internal (has external)
7. Re-deploy Caddy → `on_install` succeeds: iptables → greenwave → internet

### Future: VPN as Firewall Path

When a VPN tunnel connects the iptables machine to a Digital Ocean droplet, a new path to external opens:

```
dmz → iptables → [VPN tunnel] → DO droplet (has external) → internet
```

The DO droplet would provide `firewall` for the `vpn` zone with an `external` interface. The iptables module would discover this as an alternative upstream path.

This is a `design/FUTURE_IDEAS.md` topic, along with modules that span multiple machines.

## Capability Interface

```typescript
interface FirewallCapability {
  /**
   * Expose a service to the internet (or the next upstream zone).
   * Handles the full chain recursively — delegates upstream before
   * creating local rules.
   */
  exposeService(opts: ExposeServiceOpts): Promise<ExposeServiceResult>;

  /**
   * Remove a previously exposed service
   */
  unexposeService(opts: { internalIp: string; ports: number[] }): Promise<void>;

  /**
   * List currently exposed services through this firewall
   */
  listExposedServices(): Promise<ExposedService[]>;

  // Future: packet filtering
  // addFilterRule(opts: FilterRuleOpts): Promise<void>;
  // removeFilterRule(opts: FilterRuleOpts): Promise<void>;
}
```

## Changes to Capability System

### Zone-Scoped Registration

```sql
-- Add zones column to capabilities table
capabilities (module_id, capability_name, version, data, zones)
-- zones: JSON array, e.g., ["dmz", "app", "secure"] or null for zone-agnostic
```

### Zone-Scoped Lookup

```typescript
// capabilities.get(name, zone?) — zone is optional
function getCapabilityProvider(name: string, zone?: string): CapabilityInfo | null;
```

For zone-scoped capabilities: matches the provider whose `zones` includes the requested zone.
For zone-agnostic capabilities (email_reader, dns_external): ignores the zone parameter.

## Implementation Plan

### Phase 1: Zone-Scoped Capabilities

- Add `zones` field to capability schema and database
- Update registration to store zones
- Update lookup: `capabilities.get(name, zone?)`
- Update capability loader for zone-matched function injection

### Phase 2: Greenwave as Firewall Provider

- Update greenwave manifest to provide `firewall` for `internal`
- Implement `exposeService` wrapping existing `addPortForward` + `getPublicIp`
- Register in capability loader with zone awareness

### Phase 3: iptables Module

- Create module with manifest, schemas
- Implement `validate_config` (SSH to firewall)
- Implement `exposeService` with recursive upstream delegation
- iptables rule generation and application
- Machine earmarking support
- Health check

### Phase 4: Caddy Simplification

- Remove `isp_router` requirement from Caddy
- Simplify `on_install` to single `firewall.exposeService()` call
- Test full chain

## Success Criteria

- [x] Zone-scoped capabilities work (DB schema + lookup module)
- [x] `capabilities.get('firewall', 'dmz')` returns iptables
- [x] `capabilities.get('firewall', 'internal')` returns greenwave
- [x] Recursive chain: iptables delegates to greenwave before creating local rules
- [x] Caddy makes one call (`firewall.exposeService()`), gets external IP back
- [x] `curl https://www.iamtheinternet.org` works from the internet
- [x] Health checks verify the full chain
- [ ] Machine earmarking for dedicated firewall hosts (design complete, not implemented)
- [ ] Zone availability gating (design complete, not implemented)
- [ ] `unexposeService` on greenwave (TODO stub)
- [ ] Unit tests for zone-scoped lookup and firewall chain wiring
