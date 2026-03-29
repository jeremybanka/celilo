# Namecheap Dynamic DNS Simplification

## Context

The current external DNS architecture requires three tightly coupled modules:

1. **gmail** - OAuth2 email reader, used solely to retrieve Namecheap login verification codes
2. **namecheap** - Browser automation (Playwright) to log in to Namecheap, enable API access, whitelist VPS IPs, and generate API keys
3. **dns-external** - Authoritative Knot DNS server on a VPS with WireGuard tunnel, TSIG keys, and RFC2136 dynamic updates

This chain exists because the Namecheap API requires whitelisted IP addresses, which requires browser automation to configure, which requires email verification to log in. The result is a fragile, multi-step dependency chain that asks users to grant Gmail access — an unacceptable UX for a home lab tool.

**Caddy** currently depends on dns-external for RFC2136 DNS-01 ACME challenges (Let's Encrypt certificate provisioning).

### What We Want Instead

Namecheap offers **Dynamic DNS** — a simple HTTP API that updates A records using a dedicated Dynamic DNS password. No IP whitelisting required. No browser automation. No email access.

## User's Vision

1. Remove gmail and dns-external modules entirely
2. Simplify namecheap to use Dynamic DNS instead of browser automation
3. When caddy needs `www.<tld>` to resolve to its IP, it asks namecheap to register the A record via Dynamic DNS
4. Dramatically reduce complexity: 3 modules → 2 modules (namecheap + caddy)

## Design Decisions

### 1. Namecheap Dynamic DNS API

**Endpoint:** `https://dynamicdns.park-your-domain.com/update`

**Parameters:**
- `host` — subdomain (e.g., `www`, `@` for apex)
- `domain` — TLD (e.g., `example.com`)
- `password` — Dynamic DNS password (obtained from Namecheap Advanced DNS settings)
- `ip` — IP address to set

**Response:** XML with `<ErrCount>0</ErrCount>` on success.

**Prerequisite:** The user must manually enable Dynamic DNS in Namecheap's Advanced DNS panel and copy the Dynamic DNS password. This is a one-time setup step — no browser automation needed.

### 2. Namecheap Module Redesign

The existing namecheap module (browser automation + full API) is archived to `conductor/modules/archive/namecheap-api/` for users who prefer direct API access. A new, lightweight namecheap module replaces it as a Dynamic DNS record manager.

**New capability name:** `dns_registrar` (same name, new shape)

**New configuration:**
- `primary_domain` (derived from `$system:primary_domain`)
- Dynamic DNS password (secret)

**No longer needed:**
- `username` / `password` (Namecheap account credentials)
- Browser automation scripts (Playwright)
- Cookie persistence
- Gmail integration
- API key generation
- VPS IP whitelisting

**New capability data:**
```yaml
provides:
  capabilities:
    - name: dns_registrar
      version: 2.0.0
      data:
        provider: namecheap
        primary_domain: $self:primary_domain
        supports:
          - dynamic_dns_a_record
      functions:
        - register_host
```

**New hook:** `register_host` — called by consuming modules (e.g., caddy) to create/update an A record.

### 3. Caddy ACME Strategy Change

**Current:** DNS-01 challenge via RFC2136 against dns-external's Knot DNS server.

**Problem:** Without dns-external, there's no authoritative DNS server we control for TXT record insertion.

**Approach: HTTP-01 challenge.**

- Most home labs already forward port 80/443 to their reverse proxy
- Caddy has built-in HTTP-01 support (no custom build needed)
- No RFC2136 module required — eliminates the custom Caddy build entirely
- Let's Encrypt HTTP-01 is the most common and reliable challenge type

**Impact on Caddy module:**
- Remove `dns_external` capability requirement
- Remove RFC2136 Caddyfile configuration
- Remove custom Caddy binary build (no xcaddy, no flake.nix)
- Use stock Caddy package from apt/package manager
- Add `dns_registrar` capability requirement (to register its hostname)
- Simplify ACME to default HTTP-01 (Caddy's built-in behavior)

### 4. Module Archival: gmail, dns-external, namecheap-api

Move to `conductor/modules/archive/` for potential future use:

- `conductor/modules/gmail/` → `conductor/modules/archive/gmail/`
- `conductor/modules/dns-external/` → `conductor/modules/archive/dns-external/`
- `conductor/modules/namecheap/` → `conductor/modules/archive/namecheap-api/` (renamed)

These modules are no longer actively imported but preserved for users who may want the full Namecheap API approach or authoritative DNS setup.

### 5. Capability System Changes

**Remove well-known capabilities:**
- `dns_external` — no longer exists
- `email_reader` — no longer exists

**Update well-known capability:**
- `dns_registrar` — update data schema for Dynamic DNS

**Update `public_web` (caddy):**
- Remove `acme.dns_server`, `acme.tsig_key`, `acme.tsig_algorithm`, `acme.tsig_secret`
- ACME becomes implicit (Caddy default HTTP-01)

### 6. Registration Flow

When caddy is deployed:

```
1. caddy module requires dns_registrar capability
2. During generation, caddy's manifest triggers register_host hook:
   - host: "www" (or hostname from caddy config)
   - domain: primary_domain (from system config)
   - ip: omitted (Namecheap auto-detects the source IP of the request)
3. namecheap module's register_host script runs:
   - GET https://dynamicdns.park-your-domain.com/update?host=www&domain=example.com&password=<ddns_pw>
   - Verify <ErrCount>0</ErrCount> in response
4. caddy starts with default ACME (HTTP-01)
5. Let's Encrypt validates via HTTP on port 80
6. Certificate issued
```

## Implementation Plan

### Phase 1: Archive Existing Modules

- Move `conductor/modules/namecheap/` → `conductor/modules/archive/namecheap-api/`
- Move `conductor/modules/gmail/` → `conductor/modules/archive/gmail/`
- Move `conductor/modules/dns-external/` → `conductor/modules/archive/dns-external/`

### Phase 2: Create New Namecheap Module

**Files to create:**
- `conductor/modules/namecheap/manifest.yml` — Dynamic DNS variables, capability schema, hooks
- `conductor/modules/namecheap/schema/user_config.json` — simplified schema
- `conductor/modules/namecheap/schema/secrets.json` — only ddns_password
- `conductor/modules/namecheap/scripts/register-host.ts` — Dynamic DNS API call
- `conductor/modules/namecheap/scripts/health-check.ts` — verify DNS resolution
- `conductor/modules/namecheap/README.md` — setup instructions (enable DDNS in Namecheap UI)

### Phase 3: Simplify Caddy Module

**Files to modify:**
- `conductor/modules/caddy/manifest.yml` — remove dns_external requirement, add dns_registrar requirement
- Caddy Ansible templates — remove RFC2136 config, use stock Caddy
- Caddy Caddyfile template — remove `dns rfc2136 {...}` block

**Files to delete:**
- `conductor/modules/caddy/build/` — no custom build needed
- `conductor/modules/caddy/flake.nix` — no Nix build environment needed

### Phase 4: Update Capability System

**Files to modify:**
- `conductor/backend/src/capabilities/well-known.ts` — remove dns_external, email_reader; update dns_registrar schema
- Update any tests referencing removed capabilities

### Phase 5: Update Design Docs and Tests

- Update `design/TECHNICAL_DESIGN_MODULE_LIFECYCLE.md` if it references dns-external flow
- Update `design/MODULE_DEVELOPMENT_GUIDE.md` if it uses dns-external as example
- Archive or remove `design/ACCESSING_SECURE_DATA_FROM_CAPABILITIES.md` sections about TSIG secrets

## Testing Strategy

1. **Unit tests:** Verify namecheap register-host script parses XML response correctly
2. **Integration tests:** Import simplified namecheap module, verify capability registration
3. **Integration tests:** Import simplified caddy module, verify it requires dns_registrar (not dns_external)
4. **Manual test:** Call Dynamic DNS endpoint with test credentials
5. **Verify removed modules:** Ensure no remaining references to gmail, dns-external, email_reader capability

## Resolved Questions

1. **WireGuard tunnel:** Deferred. Not needed for this work.
2. **Multiple A records:** Yes — each consuming module calls `register_host` independently with its own subdomain. Works naturally.
3. **IP detection:** Namecheap's Dynamic DNS API auto-detects the source IP if the `ip` parameter is omitted. No explicit IP needed from caddy.
4. **Dynamic DNS password setup:** Light guided walkthrough in the CLI during `module config`. Points user to Namecheap's website for detailed instructions.

## Critical Files

**New/Modified:**
- `conductor/modules/namecheap/manifest.yml`
- `conductor/modules/namecheap/scripts/register-host.ts`
- `conductor/modules/namecheap/schema/`
- `conductor/modules/caddy/manifest.yml`
- `conductor/modules/caddy/ansible/` templates
- `conductor/backend/src/capabilities/well-known.ts`

**Archived (moved to `conductor/modules/archive/`):**
- `conductor/modules/archive/gmail/` (from `conductor/modules/gmail/`)
- `conductor/modules/archive/dns-external/` (from `conductor/modules/dns-external/`)
- `conductor/modules/archive/namecheap-api/` (from `conductor/modules/namecheap/`)

**Deleted from caddy:**
- `conductor/modules/caddy/build/`
- `conductor/modules/caddy/flake.nix`

**Reference:**
- `conductor/backend/src/capabilities/registration.ts`
- `conductor/backend/src/capabilities/lookup.ts`
- `conductor/backend/src/manifest/schema.ts`
