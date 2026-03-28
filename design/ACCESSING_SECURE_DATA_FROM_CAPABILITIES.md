# Accessing Secure Data from Capabilities

**Created:** 2026-03-08
**Status:** ✅ Design Approved (Phase 0 Part 5)
**Related:** [TECHNICAL_DESIGN_MODULE_LIFECYCLE.md](./TECHNICAL_DESIGN_MODULE_LIFECYCLE.md), [NETWORK_ZONES.md](./NETWORK_ZONES.md)

## Problem Statement

### The TSIG Secret Duplication Issue

The `dns-external` module provides authoritative DNS with dynamic update capabilities using TSIG (Transaction Signature) authentication. The `caddy` module needs to perform DNS-01 ACME challenges for Let's Encrypt certificates, which requires updating DNS records using the same TSIG secret.

**Current State (Phase 0 Part 4):**
- `dns-external` declares secret: `knot_ddns_tsig_secret`
- `caddy` declares secret: `tsig_secret`
- These are **semantically the same secret** but duplicated across modules
- User must manually ensure both values are identical
- Updating the secret requires updating in two places

**Why This Is Wrong:**
1. **Semantic ownership unclear**: The TSIG secret belongs to the DNS server (dns-external capability), not to caddy
2. **Single source of truth violated**: Same secret stored twice
3. **Maintenance burden**: Rotating the secret requires updating multiple modules
4. **Error-prone**: Easy to desynchronize the values

### Real-World Analogy

Think of this like API tokens:
- The DNS server (dns-external) owns the API token
- The web server (caddy) needs to use the API token
- Solution: DNS server declares which capabilities can access its secrets
- NOT: Web server declares its own copy of the same token

## Current Architecture

### Database Schema (Phase 0 Part 4)

**Capabilities Table** (`src/db/schema.ts` lines 63-74):
```typescript
export const capabilities = sqliteTable('capabilities', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  moduleId: text('module_id').notNull(),
  capabilityName: text('capability_name').notNull(),
  version: text('version').notNull(),
  data: text('data', { mode: 'json' }).$type<Record<string, unknown>>().notNull(),
  registeredAt: integer('registered_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
});
```

**Key Observations:**
- Stores capability data as **plaintext JSON** (non-sensitive data like IPs, ports)
- No concept of "capability secrets" (sensitive data like TSIG keys)
- Capabilities are NOT automatically registered during module import

**Secrets Table** (`src/db/schema.ts` lines 80-91):
```typescript
export const secrets = sqliteTable('secrets', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  moduleId: text('module_id').notNull(),
  name: text('name').notNull(),
  encryptedValue: text('encrypted_value').notNull(),
  iv: text('iv').notNull(),
  authTag: text('auth_tag').notNull(),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
  updatedAt: integer('updated_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
});
```

**Key Observations:**
- Scoped to `moduleId` (not capabilities)
- Has encryption infrastructure (AES-256-GCM)
- Used for module-specific secrets (homebridge API keys, etc.)

### Variable Resolution System

**Current Variable Types:**
- `$self:variable_name` - Module's own configuration
- `$system:config.path` - System-wide configuration
- `$system_secret:proxmox.root_password` - System-level secrets
- `$secret:api_key` - Module-specific secrets
- `$capability:dns_external.server.ip.primary` - Capability data (non-sensitive)

**Gap:** No syntax for capability secrets (sensitive capability data)

### Manifest Declarations

**dns-external manifest** (`modules/dns-external/manifest.yml` lines 112-116):
```yaml
secrets:
  declares:
    - name: knot_ddns_tsig_secret
      type: string
      required: true
      description: Base64-encoded TSIG secret for Knot DDNS authentication
      sensitive: true
```

**Note:** Currently a module secret. Will become a capability secret in new design.

**caddy manifest** (`modules/caddy/manifest.yml` lines 80-86):
```yaml
secrets:
  declares:
    - name: tsig_secret
      type: string
      required: true
      description: TSIG secret for RFC2136 DNS updates (base64-encoded)
```

**Note:** Duplicates dns-external's secret. Will be removed in new design.

**Template Usage in Caddy** (`modules/caddy/ansible/roles/caddy/templates/Caddyfile.j2` lines 6-11):
```jinja2
acme_dns rfc2136 {
    server {{ dns_server_ip }}:53
    key_name {{ tsig_key_name }}
    key_algorithm {{ tsig_algorithm }}
    key_secret {{ tsig_secret }}
}
```

**Current Problem:** `tsig_secret` is module secret. Should reference dns_external capability secret.

## Approved Architecture

### Design Principles

1. **Semantic Ownership**: Secrets belong to the capability that owns them (dns_external capability owns TSIG secret)
2. **Manifest-Declared Access**: Capabilities declare which other capabilities can access their secrets
3. **Automatic Permission**: No user prompts - access granted if consumer provides required capability
4. **Encryption by Default**: Capability secrets encrypted with same infrastructure as module secrets
5. **Secret Marking Preserved**: Data marked as secret in provider manifest remains secret when accessed by consumer

### Key Architectural Decisions

#### Decision 1: Permission Model

**Approved:** Capability-to-capability allowlist declared in manifest

Instead of user-granted permissions during import, capabilities declare which other capabilities can access their secrets in the manifest.

**Example:**
```yaml
# dns-external manifest
provides:
  capabilities:
    - name: dns_external
      secrets:
        - name: tsig
          readable_by: ["public_web"]  # Capability name, not module name
```

When caddy (which provides `public_web` capability) is imported:
1. System checks: "Does caddy provide a capability in the `readable_by` allowlist?"
2. Yes → Access granted automatically
3. No → Import fails with incompatibility error

**Benefits:**
- No user prompts during import (simpler UX)
- Capability authors declare access control (better intent expression)
- Automatic and deterministic (no runtime decisions)
- Provider-agnostic (works regardless of which module provides public_web)

**Trade-offs:**
- Less flexible than runtime permission grants (deferred to Phase 1+)
- Capability author must anticipate consumers
- Can't grant ad-hoc access without modifying manifest

---

#### Decision 2: Variable Syntax for Capability Secrets

**Approved:** `$capability:dns_external.tsig` (auto-detect secret based on manifest marking)

**Rationale:**
- Simplest syntax - just reference the field
- System automatically knows it's a secret from manifest declaration
- Consistent with existing capability variable pattern
- No special `.secret.` namespace needed

**Example:**
```yaml
# dns-external manifest declares:
provides:
  capabilities:
    - name: dns_external
      secrets:
        - name: tsig
          readable_by: ["public_web"]

# caddy template references:
{{ $capability:dns_external.tsig }}
```

During resolution, Conductor sees `dns_external.tsig` is marked as secret in manifest and:
1. Checks if caddy provides a capability in the `readable_by` allowlist
2. Decrypts the secret from `capability_secrets` table
3. Returns the plaintext value for template generation

**Note:** Non-secret capability data (like `$capability:dns_external.server.ip`) continues to work without permissions.

---

#### Decision 3: Secret Storage Architecture

**Approved:** New `capability_secrets` table (separate from module secrets)

Schema:
```sql
CREATE TABLE `capability_secrets` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `capability_id` integer NOT NULL REFERENCES capabilities(id) ON DELETE CASCADE,
  `name` text NOT NULL,
  `encrypted_value` text NOT NULL,
  `iv` text NOT NULL,
  `auth_tag` text NOT NULL,
  `created_at` integer DEFAULT (unixepoch()) NOT NULL,
  `updated_at` integer DEFAULT (unixepoch()) NOT NULL,
  UNIQUE(capability_id, name)
);
```

**Rationale:**
- Clean separation of concerns (module secrets vs capability secrets)
- Mirrors existing `secrets` and `systemSecrets` table patterns
- Easy to reason about and audit
- Supports future extensions (secret rotation, etc.)

**Non-secret capability data** (IP addresses, ports, metadata) remains in `capabilities.data` as plaintext JSON.

---

## Implementation Plan

### Phase 1: Database Schema Extension

**File:** `conductor/backend/drizzle/0006_add_capability_secrets.sql`

```sql
CREATE TABLE `capability_secrets` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `capability_id` integer NOT NULL REFERENCES capabilities(id) ON DELETE CASCADE,
  `name` text NOT NULL,
  `encrypted_value` text NOT NULL,
  `iv` text NOT NULL,
  `auth_tag` text NOT NULL,
  `created_at` integer DEFAULT (unixepoch()) NOT NULL,
  `updated_at` integer DEFAULT (unixepoch()) NOT NULL,
  UNIQUE(capability_id, name)
);
```

**File:** `src/db/schema.ts`

Add TypeScript schema definition for `capabilitySecrets` table.

---

### Phase 2: Capability Registration During Import

**File:** `src/capabilities/registration.ts` (new)

Functions:
- `registerModuleCapabilities(moduleId, manifest, db)` - Register capabilities and secrets during import
- `buildCapabilityData(capability, selfConfig)` - Resolve `$self:` variables in capability data schema
- `promptForSecretValue(secretName, description)` - Prompt user or auto-generate
- `storeCapabilitySecret(capabilityId, name, value, masterKey, db)` - Encrypt and store

**File:** `src/module/import.ts`

After manifest validation (around line 280), add:
```typescript
// Register capabilities if module provides them
if (manifest.provides?.capabilities && manifest.provides.capabilities.length > 0) {
  const { registerModuleCapabilities } = await import('../capabilities/registration');
  const capResult = await registerModuleCapabilities(manifest.id, manifest, db, flags);

  if (!capResult.success) {
    if (tempDir) await cleanupTempDir(tempDir);
    return {
      success: false,
      error: capResult.error || 'Failed to register module capabilities',
      details: capResult.details,
    };
  }
}

// Validate capability secret access if module consumes them
if (manifest.requires?.capabilities) {
  const { validateCapabilityAccess } = await import('../capabilities/validation');
  const accessResult = await validateCapabilityAccess(manifest, db);

  if (!accessResult.success) {
    if (tempDir) await cleanupTempDir(tempDir);
    return {
      success: false,
      error: accessResult.error || 'Capability access denied',
      details: accessResult.details,
    };
  }
}
```

---

### Phase 3: Access Validation

**File:** `src/capabilities/validation.ts` (new)

Functions:
- `validateCapabilityAccess(manifest, db)` - Check if consumer can access required capability secrets
- `checkAllowlist(consumerCapabilities, allowlist)` - Match consumer capabilities against provider allowlist

Logic:
1. For each capability secret referenced in manifest
2. Find which module provides that capability
3. Get the secret's `readable_by` allowlist from provider manifest
4. Check if consumer provides any capability in allowlist
5. If no match → return error (import fails)
6. If match → return success (import continues)

---

### Phase 4: Secret Resolution During Generation

**File:** `src/variables/resolver.ts`

Update `case 'capability'` (around line 95):
```typescript
case 'capability': {
  const [capabilityName, ...pathParts] = variable.path.split('.');

  if (!capabilityName) {
    return {
      success: false,
      variable: variable.raw,
      error: 'Capability variable must specify capability name',
    };
  }

  // Check if this field is marked as secret in manifest
  const isSecret = await isCapabilityFieldSecret(capabilityName, pathParts.join('.'), db);

  if (isSecret) {
    // Validate access permission via allowlist
    const canAccess = await checkCapabilitySecretAccess(
      context.moduleId,
      capabilityName,
      pathParts.join('.'),
      db
    );

    if (!canAccess) {
      return {
        success: false,
        variable: variable.raw,
        error: `Module does not have access to secret '${pathParts.join('.')}' from capability '${capabilityName}'`,
      };
    }

    // Decrypt and return secret
    const secret = await getCapabilitySecret(capabilityName, pathParts.join('.'), db);
    return { success: true, value: secret };
  }

  // Non-secret data - access freely
  const capabilityData = context.capabilities[capabilityName];
  // ... existing logic for non-secret data
}
```

**File:** `src/variables/context.ts`

Load capability secrets during context building (no changes needed - secrets loaded on-demand during resolution).

---

### Phase 5: Manifest Schema Extension

**File:** `conductor/backend/src/manifest/schema.ts`

Add to capability schema:
```typescript
secrets: z.array(z.object({
  name: z.string(),
  type: z.enum(['string', 'number', 'boolean']),
  description: z.string(),
  readable_by: z.array(z.string()).optional(), // Array of capability names
})).optional(),
```

**Example dns-external manifest:**
```yaml
provides:
  capabilities:
    - name: dns_external
      version: 1.0.0
      data:
        server:
          ip:
            primary: $self:vps_ip
          port: 53
        tsig:
          key_name: ddns_lunacycle
          algorithm: hmac-sha256
      secrets:
        - name: tsig
          type: string
          description: "TSIG secret for dynamic DNS updates (base64-encoded)"
          readable_by: ["public_web"]  # Caddy can access this
```

**Example caddy manifest:**
```yaml
provides:
  capabilities:
    - name: public_web
      version: 1.0.0

requires:
  capabilities:
    - dns_external

variables:
  uses:
    - name: tsig
      source: capability
      from: dns_external.tsig
```

**Example caddy template (Caddyfile.j2):**
```jinja2
acme_dns rfc2136 {
    server {{ $capability:dns_external.server.ip.primary }}:53
    key_name {{ $capability:dns_external.tsig.key_name }}
    key_algorithm {{ $capability:dns_external.tsig.algorithm }}
    key_secret {{ $capability:dns_external.tsig }}
}
```

---

### Phase 6: Module Migration

**File:** `modules/dns-external/manifest.yml`

Changes:
- Move TSIG secret from `secrets.declares` to `provides.capabilities[0].secrets`
- Keep `tsig.key_name` and `tsig.algorithm` in capability data (non-secret metadata)

**File:** `modules/caddy/manifest.yml`

Changes:
- Remove `tsig_secret` from `secrets.declares`
- Add `requires.capabilities: [dns_external]`
- Update templates to use `$capability:dns_external.tsig`

**File:** `modules/caddy/ansible/roles/caddy/templates/Caddyfile.j2`

Change:
```jinja2
# OLD: key_secret {{ tsig_secret }}
# NEW: key_secret {{ $capability:dns_external.tsig }}
```

---

### Phase 7: CLI Enhancements

**Flag for auto-generating secrets:**
```bash
conductor module import ../modules/dns-external --auto-generate-secrets
```

Skips prompts and auto-generates all secrets that support generation (TSIG keys, passwords, etc.).

## User Experience Flows

### Flow 1: Import Provider Module (dns-external)

```bash
$ conductor module import ../modules/dns-external

Importing module: dns-external

Registering capability: dns_external
  ✓ Well-known capability validated
  ✓ Zone requirement: external (correct)
  ✓ Hostname: dns-ext

Capability secrets required:
  • tsig: TSIG secret for dynamic DNS updates

Enter value for tsig (or press Enter to auto-generate): [Enter]
  ✓ Auto-generated TSIG key (hmac-sha256)
  ✓ Secret encrypted and stored

✓ Module imported successfully
✓ Capability dns_external registered
```

**With auto-generate flag:**
```bash
$ conductor module import ../modules/dns-external --auto-generate-secrets

Importing module: dns-external
  ✓ Capability dns_external registered
  ✓ Auto-generated secret: tsig
✓ Module imported successfully
```

---

### Flow 2: Import Consumer Module (caddy)

```bash
$ conductor module import ../modules/caddy

Importing module: caddy

Dependencies detected:
  • Requires capability: dns_external (provided by: dns-external)

Validating capability access:
  ✓ Caddy provides 'public_web' capability
  ✓ dns_external.tsig allows access to 'public_web'
  ✓ Access granted automatically

✓ Module imported successfully
✓ Capability public_web registered
```

**No user prompts** - access granted based on manifest allowlist.

---

### Flow 3: Import Consumer Without Access

```bash
$ conductor module import ../modules/some-other-module

Importing module: some-other-module

Dependencies detected:
  • Requires capability: dns_external (provided by: dns-external)

Validating capability access:
  ✗ Module requires access to dns_external.tsig
  ✗ Module provides capabilities: ['monitoring']
  ✗ dns_external.tsig allows access to: ['public_web']
  ✗ No matching capability found

✗ Error: Module 'some-other-module' cannot access secret 'tsig' from capability 'dns_external'.

The dns_external capability only allows access to modules that provide: public_web

This module provides: monitoring

To grant access, update dns-external manifest to add 'monitoring' to readable_by list.

Import failed.
```

**Import fails immediately** - no "permission blocked" state.

## Security Considerations

### Encryption at Rest

- Capability secrets encrypted using AES-256-GCM (same as module/system secrets)
- Master key stored in platform-specific secure location
- Each secret has unique IV and authentication tag

### Permission Model

- **Manifest-Declared**: Capability authors declare which capabilities can access secrets
- **Automatic Validation**: Access granted if consumer provides required capability
- **Deterministic**: No runtime decisions - access rules defined in manifest
- **Capability-Scoped**: Permissions based on capabilities provided, not module identity

### Attack Surface

**Threat:** Malicious module declares it provides `public_web` to gain access to TSIG secrets

**Mitigation:**
- Well-known capabilities (like `public_web`) enforced by Conductor
- Can't declare `public_web` unless actually implementing web server functionality
- Zone requirements validate capability claims (e.g., `public_web` must be in `dmz` zone)
- User reviews manifest during import

**Threat:** Module abuses granted access to capability secrets

**Mitigation:**
- Secrets decrypted only during template generation (not stored in generated files)
- Templates version-controlled (user can review what module does with secrets)
- Ansible Vault encrypts secrets in generated output
- User can audit which secrets each module accesses

## Future Enhancements

See [FUTURE_IDEAS.md](./FUTURE_IDEAS.md) for detailed designs of:
- Dynamic permission grants (runtime user approval instead of manifest allowlists)
- Capability Functions API (call functions instead of sharing secrets)
- Time-limited permissions
- Secret rotation support

## Related Documents

- [TECHNICAL_DESIGN_MODULE_LIFECYCLE.md](./TECHNICAL_DESIGN_MODULE_LIFECYCLE.md) - Module lifecycle and capability system
- [CONFIGURATION_SIMPLIFICATION_DESIGN.md](./CONFIGURATION_SIMPLIFICATION_DESIGN.md) - Original capability design (Functions API)
- [NETWORK_ZONES.md](./NETWORK_ZONES.md) - Zone requirements for capabilities
- [TECHNICAL_DESIGN_SECURITY_MODEL.md](./TECHNICAL_DESIGN_SECURITY_MODEL.md) - Overall security architecture

## Decision Log

| Date | Decision | Rationale |
|------|----------|-----------|
| 2026-03-08 | Use manifest-declared capability-to-capability allowlists | Simpler UX, more automated, capability authors declare intent |
| 2026-03-08 | Variable syntax: `$capability:dns_external.tsig` | Simplest syntax, auto-detect secret from manifest |
| 2026-03-08 | New `capability_secrets` table | Clean separation, mirrors existing patterns |
| 2026-03-08 | Defer dynamic permission grants to Phase 1+ | Allowlist approach sufficient for Phase 0 |
| 2026-03-08 | Support `--auto-generate-secrets` flag | Automated workflows for CI/CD |
