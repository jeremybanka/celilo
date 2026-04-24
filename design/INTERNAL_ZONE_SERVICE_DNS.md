# Internal Zone Service DNS Registration

## Context

The internal DNS system currently creates A records that point to container IPs (e.g.,
`www.example.com` → `10.0.10.10`, Caddy's DMZ address). Most human users live in the
`internal` zone (`192.168.0.0/24`) and cannot directly reach DMZ/app/secure IPs. They
must go through the iptables firewall's internal-facing interface (`192.168.0.253`),
which has DNAT rules forwarding to the actual containers.

The result: split-horizon DNS records for service names (www, auth) are currently
**unreachable** from the internal network because they point to the wrong IP tier.

## Two Distinct Name Categories

### 1. Hostnames (container identity)

The container's own name on the network it lives in.

| Example | Record | Purpose |
|---------|--------|---------|
| `caddy.home.lab` | A → `10.0.10.10` | Other DMZ/app containers reach Caddy |
| `authentik.home.lab` | A → `10.0.20.15` | Other containers reach Authentik |

These are registered at deploy time with the container's actual IP. For
**inter-service communication**, not for human users. No change proposed here.

### 2. Service names (user-facing endpoints)

Named entrypoints that human users (in the `internal` zone) type into browsers.

| Example | Current record | Problem | Desired record |
|---------|---------------|---------|----------------|
| `www.example.com` | A → `10.0.10.10` | unreachable from internal | A → `192.168.0.253` |
| `auth.example.com` | A → `10.0.10.10` | unreachable from internal | A → `192.168.0.253` |

`192.168.0.253` is the iptables firewall's IP in the `internal` zone. When an internal
user connects to it, iptables DNATs the packet through to the real container.

## The NAT IP Chain

`firewall.exposeService()` already returns exactly the right IP:

```
internal user (192.168.0.x)
       ↓ connects to natIp
iptables (192.168.0.253) ──DNAT──→ Caddy (10.0.10.10:443)
                                        ↓ reverse proxy
                                   Authentik (10.0.20.15:9000)
```

`ExposeServiceResult.natIp` = `192.168.0.253` is the IP internal users should resolve
service names to. It is already computed at deploy time and simply needs to be routed
into the `dns_internal.registerRecord()` call instead of the container IP.

## Zone Topology Reference

```
internet
    ↕ 203.0.113.10 (public IP via greenwave)
[greenwave — ISP router]
    ↕ 192.168.0.253 (iptables internal interface)  ← natIp for all DMZ/app services
[iptables firewall]
    ├─ dmz  (10.0.10.0/24)  ← Caddy (10.0.10.10)
    ├─ app  (10.0.20.0/24)  ← Authentik (10.0.20.15)
    └─ secure (10.0.30.0/24)
[internal zone: 192.168.0.0/24]  ← human users, greenwave, ISP router
```

All services in dmz/app/secure share the same `natIp` (`192.168.0.253`) as their
internal-reachable address. The iptables DNAT table differentiates them by port.

## Proposed Changes

### Fix 1: Caddy `on_install` — use `natIp` for internal DNS

`modules/caddy/scripts/setup-network.ts` already captures the firewall result. It
currently discards `natIp` and registers the container IP in the internal DNS. Fix:

```typescript
const firewallResult = await capabilities.firewall.exposeService({
  internalIp: containerIp,
  ports: [80, 443],
  protocol: 'TCP',
  description: 'Caddy HTTPS reverse proxy',
});
// publicIp → external DNS (unchanged)
// natIp    → internal DNS (fix)

await capabilities.dns_internal.registerRecord({
  host: `${hostname}.${primaryDomain}`,
  type: 'A',
  value: firewallResult.natIp,   // was: containerIp
});
```

No interface changes to `DnsInternalCapability` — `value` already accepts any IP.

### Fix 2: Store `natIp` in module config for later use by `public_web`

Caddy's `add_route` hook (called when Authentik registers its route) also needs to
register internal DNS. But it runs after `on_install`, when the firewall result is no
longer in scope. The `natIp` must be persisted.

**Proposal**: After `on_install`, store `natIp` in Caddy's module config under a
derived variable `nat_ip`. The framework already supports writing derived values back
to the config store.

```typescript
// At end of on_install, after firewall result:
await config.set('nat_ip', firewallResult.natIp);
```

Then in the `add_route` handler (public_web implementation):

```typescript
// In Caddy's public_web add_route handler
const natIp = config.nat_ip;  // read from persisted config

await capabilities.dns_internal.registerRecord({
  host: `${subdomain}.${primaryDomain}`,
  type: 'A',
  value: natIp,
});
```

This works because all traffic to `auth.example.com` goes to `192.168.0.253` → Caddy →
Authentik anyway. Every public_web route Caddy hosts resolves to the same `natIp`.

### No manifest changes needed

The hook scripts contain all the logic. No `dns.service_names` blocks or other
manifest metadata is required — the behaviour is determined entirely by what the scripts
pass to `registerRecord()`.

## What Changes

| File | Change |
|------|--------|
| `modules/caddy/scripts/setup-network.ts` | Pass `firewallResult.natIp` (not `containerIp`) to `dns_internal.registerRecord()` |
| `modules/caddy/scripts/setup-network.ts` | Persist `natIp` to `config.nat_ip` after firewall result |
| Caddy's `public_web` add-route handler | Read `config.nat_ip`; pass it to `dns_internal.registerRecord()` |

### No changes to

- `DnsInternalCapability` / `DnsRecordRequest` interfaces
- Technitium or knot-unbound-internal module logic
- External DNS registration (still uses `externalIp`)
- Container hostname records (still use `containerIp`)
- Module manifests

## Open Questions

**Q: Is there always a single `natIp` for all dmz/app/secure services?**

The current topology has one iptables box bridging internal ↔ dmz/app/secure, so yes —
all those services share `192.168.0.253`. If a second iptables instance is added (e.g.,
a separate box for the secure zone with a different internal-facing IP), we'd need
per-zone `natIp` storage. For now, single `natIp` is correct.

**Q: What about services deployed directly in the `internal` zone?**

For a service in the internal zone (e.g., a future Pi-hole), `containerIp` IS the right
answer for internal DNS — no NAT hop is involved. The firewall capability for the
internal zone should return `containerIp` as `natIp` (since there's no intermediate
firewall). If it doesn't, those modules would need to skip the `natIp` path and use
`containerIp` directly. Worth verifying in the iptables/greenwave implementation.

## Implementation Plan

1. `modules/caddy/scripts/setup-network.ts`: use `natIp` for `dns_internal` call; persist `natIp` to config
2. Find Caddy's `add_route` (public_web) implementation; apply same `natIp` pattern
3. Run `bun test && bun run test:integration`
4. Verify: `dig www.example.com @<dns-ip>` returns `192.168.0.253`, not `10.0.10.10`

## Verification

After the fix, from an `internal`-zone machine:

```bash
# Should return 192.168.0.253 (natIp), not 10.0.10.10 (containerIp)
dig www.example.com @<technitium-ip>
dig auth.example.com @<technitium-ip>

# Should still work end-to-end
curl -I https://www.example.com
curl -I https://auth.example.com
```
