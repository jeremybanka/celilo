# Identifier Naming Conventions

**Status**: ✅ Complete
**Created**: 2026-03-09
**Last Updated**: 2026-03-09

---

## Overview

Conductor uses **kebab-case** for all user-facing identifiers to ensure DNS compliance, ecosystem alignment, and consistency. This document defines the naming standard, explains the rationale, and provides migration guidance.

---

## The Standard: Kebab-Case for Everything User-Facing

**Rule**: All user-facing identifiers use kebab-case (lowercase letters, numbers, hyphens only).

**Pattern**: `^[a-z0-9]+(-[a-z0-9]+)*$`

**Examples**:
- ✅ `dns-external`
- ✅ `homebridge`
- ✅ `caddy`
- ✅ `my-app-v2`
- ❌ `dns_external` (snake_case)
- ❌ `DNS-External` (uppercase)
- ❌ `my_app` (snake_case)
- ❌ `myApp` (camelCase)

---

## What Uses Kebab-Case

### 1. Module IDs

```yaml
# manifest.yml
id: dns-external          ✅ Correct
id: dns_external          ❌ Wrong - uses underscores
id: DNS-External          ❌ Wrong - uses uppercase
```

**Why**: Module IDs become directory names, package names, and hostnames.

### 2. Module Directory Names

```
modules/
├── dns-external/         ✅ Correct
├── homebridge/           ✅ Correct
├── caddy/                ✅ Correct
└── my-app/               ✅ Correct
```

### 3. Package Files

```bash
dns-external.netapp       ✅ Correct
homebridge.netapp         ✅ Correct
my-app.netapp             ✅ Correct
```

### 4. DNS Hostnames

```yaml
# Configuration
hostname: dns-ext         ✅ Correct
hostname: iot             ✅ Correct
hostname: www             ✅ Correct

hostname: dns_ext         ❌ Wrong - underscores not allowed in DNS
hostname: IoT             ❌ Wrong - mixed case
```

**Why**: DNS RFC 952/1123 prohibit underscores in hostnames.

### 5. Ansible Inventory Names

```ini
# inventory/hosts.ini
[dns-ext]                 ✅ Correct
dns-ext ansible_host=10.0.10.10

[iot]                     ✅ Correct
iot ansible_host=192.168.0.110
```

### 6. Container/VM Names

```hcl
# Terraform
resource "proxmox_lxc" "dns-external" {  ✅ Correct
  hostname = "dns-ext"
}
```

### 7. Capability Names

```yaml
# manifest.yml
provides:
  capabilities:
    - name: dns-external   ✅ Correct (matches module ID)
      version: 1.0.0
```

---

## What Uses camelCase

**Rule**: Only code variables (TypeScript/JavaScript) use camelCase.

**Examples**:
```typescript
// Code variables
const moduleId = 'dns-external';           // Variable: camelCase
const dnsExternal = loadModule(moduleId);  // Variable: camelCase
const hostName = 'dns-ext';                // Variable: camelCase

function loadModule(id: string) {          // Function: camelCase
  // ...
}
```

**Important**: The *value* stored in the variable is still kebab-case (`'dns-external'`), only the variable name itself is camelCase.

---

## Rationale

### 1. DNS RFC Compliance (Critical)

**RFC 952** and **RFC 1123** define valid hostname syntax:
- Letters (a-z), digits (0-9), hyphens (-)
- **Underscores are NOT allowed**

```bash
# DNS query with underscore fails
nslookup dns_external.example.com  ❌ Invalid hostname

# DNS query with hyphen works
nslookup dns-external.example.com  ✅ Valid hostname
```

Since module IDs become hostnames, they must be DNS-compliant.

### 2. Ecosystem Alignment

Kebab-case is the standard in major ecosystems:

**npm packages**:
```bash
npm install @conductor/dns-external  ✅ Standard
npm install @conductor/dns_external  ❌ Non-standard
```

**Docker images**:
```bash
docker pull conductor/dns-external   ✅ Standard
docker pull conductor/dns_external   ❌ Non-standard
```

**Kubernetes resources**:
```yaml
apiVersion: v1
kind: Pod
metadata:
  name: dns-external                 ✅ Standard
```

**Git repositories**:
```
github.com/conductor/dns-external    ✅ Common
github.com/conductor/dns_external    ❌ Uncommon
```

### 3. Single Rule = Less Cognitive Load

One rule for all identifiers is simpler than:
- Module IDs: kebab-case
- Hostnames: kebab-case but different from modules
- Packages: kebab-case but different format
- Inventory: snake_case (different!)

**Result**: Users learn one rule, apply everywhere.

### 4. URL-Friendly

Kebab-case works in URLs without escaping:
```
https://conductor.example.com/modules/dns-external  ✅ Clean
https://conductor.example.com/modules/dns_external  ✅ Works but inconsistent
```

---

## Validation

### Regex Pattern

```regex
^[a-z0-9]+(-[a-z0-9]+)*$
```

**Breakdown**:
- `^` - Start of string
- `[a-z0-9]+` - One or more lowercase letters or digits
- `(-[a-z0-9]+)*` - Zero or more groups of hyphen followed by letters/digits
- `$` - End of string

**What this allows**:
- ✅ `homebridge` - Single word
- ✅ `dns-external` - Multiple words
- ✅ `my-app-v2` - Numbers allowed
- ❌ `-dns` - No leading hyphen
- ❌ `dns-` - No trailing hyphen
- ❌ `dns--external` - No consecutive hyphens (rejected by pattern)

### Implementation

```typescript
// src/manifest/schema.ts
id: z
  .string()
  .min(1)
  .regex(
    /^[a-z0-9]+(-[a-z0-9]+)*$/,
    'Module ID must use kebab-case (lowercase letters, numbers, hyphens between segments)'
  ),
```

### Validation Examples

```typescript
// Valid IDs
validateId('homebridge')      // ✅ Pass
validateId('dns-external')    // ✅ Pass
validateId('my-app-v2')       // ✅ Pass

// Invalid IDs
validateId('dns_external')    // ❌ Fail - underscore
validateId('DNS-External')    // ❌ Fail - uppercase
validateId('my_app')          // ❌ Fail - underscore
validateId('-dns')            // ❌ Fail - leading hyphen
validateId('dns-')            // ❌ Fail - trailing hyphen
validateId('myApp')           // ❌ Fail - camelCase
```

---

## Migration Guide

### Existing Modules with Snake_Case

If you have modules using snake_case identifiers:

**1. Rename Module Directory**
```bash
# Old
modules/dns_external/

# New
mv modules/dns_external modules/dns-external
```

**2. Update manifest.yml**
```yaml
# Old
id: dns_external

# New
id: dns-external
```

**3. Update Database (if module already imported)**
```bash
conductor module remove dns_external
conductor module import ./modules/dns-external
```

**4. Update Configuration References**
```bash
# Old commands
conductor module config set dns_external hostname dns

# New commands
conductor module config set dns-external hostname dns-ext
```

**5. Update Code References**
```typescript
// Old
const module = loadModule('dns_external');

// New
const module = loadModule('dns-external');
```

**Note**: Variable names in code can stay the same:
```typescript
// Code variable names don't change (still camelCase)
const dnsExternal = loadModule('dns-external');
```

---

## Common Mistakes

### Mistake 1: Using Underscores

```yaml
# ❌ Wrong
id: dns_external
hostname: dns_ext

# ✅ Correct
id: dns-external
hostname: dns-ext
```

**Why wrong**: Breaks DNS RFC, inconsistent with ecosystem.

### Mistake 2: Using Mixed Case

```yaml
# ❌ Wrong
id: DNS-External
hostname: MyApp

# ✅ Correct
id: dns-external
hostname: my-app
```

**Why wrong**: Case-sensitive systems treat `DNS-External` and `dns-external` differently.

### Mistake 3: Hyphens in Code Variables

```typescript
// ❌ Wrong - syntax error
const dns-external = loadModule('dns-external');

// ✅ Correct
const dnsExternal = loadModule('dns-external');
```

**Why wrong**: Hyphens are operators in JavaScript/TypeScript, not valid in identifiers.

### Mistake 4: Leading/Trailing Hyphens

```yaml
# ❌ Wrong
id: -dns-external
id: dns-external-

# ✅ Correct
id: dns-external
```

**Why wrong**: Invalid hostname syntax, rejected by validation.

---

## Testing

### Test Fixtures

All test fixtures should use kebab-case:

```typescript
// test-fixtures/test-values.yml
modules:
  dns-external:                  # ✅ Kebab-case
    hostname: dns-ext            # ✅ Kebab-case

  homebridge:                    # ✅ Kebab-case
    hostname: iot                # ✅ Kebab-case
```

### Integration Tests

Tests should verify validation:

```typescript
// Should pass
test('accepts valid kebab-case module ID', () => {
  expect(validateModuleId('dns-external')).toBe(true);
  expect(validateModuleId('homebridge')).toBe(true);
  expect(validateModuleId('my-app-v2')).toBe(true);
});

// Should fail
test('rejects invalid module IDs', () => {
  expect(() => validateModuleId('dns_external')).toThrow();
  expect(() => validateModuleId('DNS-External')).toThrow();
  expect(() => validateModuleId('myApp')).toThrow();
  expect(() => validateModuleId('-dns')).toThrow();
});
```

---

## Documentation Standards

### In Docs: Always Use Kebab-Case

```markdown
# ✅ Correct
Install the dns-external module:
```bash
conductor module import ./modules/dns-external
```

# ❌ Wrong
Install the dns_external module:
```bash
conductor module import ./modules/dns_external
```
```

### In Code Comments: Reference Correctly

```typescript
// ✅ Correct
// Load the dns-external module configuration
const dnsExternal = loadModule('dns-external');

// ❌ Wrong
// Load the dns_external module configuration
const dns_external = loadModule('dns_external');
```

---

## Frequently Asked Questions

### Q: Why not snake_case like Python?

**A**: DNS RFC compliance. Hostnames cannot contain underscores, and module IDs become hostnames.

### Q: Why not camelCase like JavaScript?

**A**: Ecosystem alignment. npm, Docker, Kubernetes all use kebab-case. Also, URLs are case-sensitive.

### Q: What about multi-word names?

**A**: Use hyphens: `my-app`, `dns-external`, `web-server`.

### Q: Can I use numbers?

**A**: Yes, but not at the start: `app2` ✅, `2app` ❌, `my-app-v2` ✅.

### Q: What if I already have modules with underscores?

**A**: See [Migration Guide](#migration-guide) above. Rename and re-import.

### Q: Does this apply to secrets, configs, everything?

**A**: Only to *identifiers* (module IDs, hostnames, package names). Secret *names* and config *keys* can use any format, but we recommend kebab-case for consistency.

---

## Related Documents

- [TECHNICAL_DESIGN_MODULE_LIFECYCLE.md](TECHNICAL_DESIGN_MODULE_LIFECYCLE.md) - Module system architecture
- [MODULE_DEVELOPMENT_GUIDE.md](MODULE_DEVELOPMENT_GUIDE.md) - Module authoring guide
- [archive/phase0_part4/IDENTIFIER_NAMING_AUDIT.md](archive/phase0_part4/IDENTIFIER_NAMING_AUDIT.md) - Naming audit and implementation
- [CLAUDE.md](../CLAUDE.md) - Development guidelines

---

## Version History

- **2026-03-09**: Initial version - Kebab-case standard established
- **Status**: Complete and approved
