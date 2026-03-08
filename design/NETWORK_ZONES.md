# Network Zones Architecture

**Created:** 2026-03-08
**Status:** ✅ Implemented (Phase 0 Part 5)

## Overview

Network zones define security boundaries and deployment locations for Conductor plugins. Zones enforce security policies through well-known capability requirements.

## Zone Definitions

### Home Lab Zones (VLAN-based)

**DMZ Zone (Public-Facing, Home Lab)**
- **VLAN:** 10 (e.g., 10.0.10.0/24)
- **Purpose:** Public-facing services deployed in home lab
- **Security:** Internet-accessible but within home network perimeter
- **Examples:** Caddy reverse proxy, public web servers
- **Zone ID:** `dmz`

**App Zone (Internal Services)**
- **VLAN:** 20 (e.g., 10.0.20.0/24)
- **Purpose:** Internal application services
- **Security:** Not directly exposed to internet, accessible to all internal services
- **Examples:** Internal DNS resolver, monitoring tools, application backends
- **Zone ID:** `app`

**Secure Zone (Sensitive Services)**
- **VLAN:** 30 (e.g., 10.0.30.0/24)
- **Purpose:** Authentication and database services
- **Security:** Most restrictive, handles credentials and sensitive data
- **Examples:** Authentik, PostgreSQL, Vault
- **Zone ID:** `secure`

### External Zone (Cloud/VPS)

**External Zone (Internet-Hosted)**
- **VLAN:** N/A (outside home network)
- **Purpose:** Services hosted on cloud providers or VPS
- **Security:** Outside home network perimeter, untrusted network location
- **Examples:** External DNS on DigitalOcean VPS, monitoring endpoints
- **Zone ID:** `external`

## Zone Requirements by Capability

| Capability | Required Zone | Rationale |
|------------|---------------|-----------|
| `public_web` | `dmz` | Public-facing but within home perimeter |
| `dns_external` | `external` | Internet-hosted VPS, not in home lab |
| `dns_internal` | `app` | Internal resolver, accessible to all services |
| `auth` | `secure` | Handles authentication credentials |
| `database` | `secure` | Stores sensitive data |

## Type Definition

```typescript
export type NetworkZone = 'dmz' | 'app' | 'secure' | 'external';
```

## Validation

Conductor enforces zone requirements during plugin import and generation:

```typescript
// Example: dns_external capability MUST be in external zone
const validation = validateZoneRequirement('dns_external', 'dmz');
// validation.valid = false
// validation.error = "Capability 'dns_external' requires zone='external' (security requirement). Plugin specifies zone='dmz'."
```

## Implementation Notes

**Phase 0:**
- Zone enforcement enabled (`zone_enforced: true`)
- Hardcoded zone requirements in well-known capabilities
- Prevents security misconfigurations

**Future Phases:**
- Custom capabilities may define their own zone requirements
- Zone policies may become configurable
- Network topology may expand (e.g., 'edge', 'guest')

## Historical Context

**Original Design (Pre-Phase 0 Part 5):**
- Only three zones: `dmz`, `app`, `secure`
- `dns_external` incorrectly assigned to `dmz`
- Problem: VPS on internet is not in home lab's DMZ VLAN

**Resolution (Phase 0 Part 5):**
- Added `external` zone for internet-hosted services
- Clarified zone semantics (home lab vs. external)
- `dns_external` moved from `dmz` → `external`

## Related Files

- `src/capabilities/well-known.ts` - Zone definitions and validation
- `src/capabilities/well-known.test.ts` - Zone requirement tests
- `plugins/dns-external/manifest.yml` - Uses external zone

## References

- [CONFIGURATION_SIMPLIFICATION_DESIGN.md](./CONFIGURATION_SIMPLIFICATION_DESIGN.md) - Original zone design
- [TECHNICAL_DESIGN_PLUGIN_LIFECYCLE.md](./TECHNICAL_DESIGN_PLUGIN_LIFECYCLE.md) - Capability system overview
