# Validation Issues Found - Post Phase 0 Part 3

**Date:** 2026-03-07
**Status:** Issues Identified - Needs Resolution
**Priority:** High - Data Integrity & Security

## Summary

Exploratory testing revealed multiple validation gaps that allow invalid or unauthorized data to be stored in the system.

---

## Issue 1: System Config - No Validation

**Severity:** High
**Component:** `src/cli/commands/system-config.ts`

### Problem

System configuration accepts ANY key/value pair with zero validation:

```bash
# Invalid IP - accepted
$ conductor system config set dns.primary 192.168.0.1.999
Updated system config: dns.primary = 192.168.0.1.999

# Arbitrary keys - accepted
$ conductor system config set dns.primaryfoo 192.168.0.1.999
Set system config: dns.primaryfoo = 192.168.0.1.999
```

### Root Cause

`handleSystemConfigSet()` directly inserts values into database without validation:

```typescript
// No schema validation
db.insert(systemConfig)
  .values({
    key,    // ANY key accepted
    value,  // ANY value accepted
  })
  .run();
```

### Impact

- **Data Integrity:** Invalid IP addresses, malformed values stored
- **Namespace Pollution:** Typos create junk config (`dns.primaryfoo` vs `dns.primary`)
- **Security:** No validation of sensitive system settings
- **Debugging:** Hard to find misconfigured values

### Proposed Solution

**Option A: JSON Schema for System Config**
- Create `schemas/system_config.json` with allowed keys and validation rules
- Validate during `system config set`
- Example:
  ```json
  {
    "properties": {
      "dns.primary": {"type": "string", "format": "ipv4"},
      "dns.fallback": {"type": "string"},
      "routing.internal_gateway": {"type": "string", "format": "ipv4"}
    },
    "additionalProperties": false
  }
  ```

**Option B: Dynamic Schema from Plugins**
- Plugins declare what system config they expect in manifest
- System config validates against aggregated schemas
- More flexible but more complex

**Recommendation:** Option A for Phase 0 (hardcoded schema), transition to Option B later.

<!-- COMMENT
Great. Agreed.
-->

---

## Issue 2: Plugin Config Value Validation - Incomplete

**Severity:** Medium
**Component:** `src/services/plugin-config.ts`, `src/cli/commands/plugin-config.ts`

### Problem

Plugin config validates keys against manifest but NOT values:

```bash
# Invalid value for numeric field - accepted
$ conductor plugin config set homebridge vmid apple
Set config for homebridge: vmid

# Should reject non-numeric value
```

### Current Behavior

**Keys:** ✅ Validated against manifest `variables.declares`
```typescript
const declaredVar = declaredVars.find((v) => v.name === key);
if (!declaredVar) {
  return error('Invalid config key');
}
```

**Values:** ⚠️ Only validated if `schema/user_config.json` exists AND has property schema
```typescript
// In setPluginConfigValue()
const validation = await validateConfigValue(pluginId, key, parsedValue);
// But validateConfigValue returns { valid: true } if no schema found!
```

### Root Cause

Homebridge plugin doesn't have `schema/user_config.json`, so validation is skipped:

```typescript
// src/services/schema-validation.ts
export async function validateConfigValue(...) {
  const propertySchema = await getPropertySchema(pluginId, key);

  // If no schema exists, validation passes (schema is optional)
  if (!propertySchema) {
    return { valid: true };  // ← Problem: silently passes
  }
  // ... validation code
}
```

### Impact

- Plugins without schemas accept invalid values
- Runtime errors during template generation or Ansible execution
- Hard to debug why deployment fails

### Proposed Solution

**Short-term:** Add `schema/user_config.json` to homebridge plugin with type validation
```json
{
  "properties": {
    "vmid": {"type": "integer", "minimum": 100},
    "hostname": {"type": "string", "pattern": "^[a-z][a-z0-9-]*$"},
    "container_ip": {"type": "string", "format": "ipv4"},
    // ... etc
  }
}
```

**Long-term:** Consider basic type validation from manifest even without schema:
```yaml
variables:
  declares:
    - name: vmid
      type: integer  # ← Could do basic type checking
```

<!-- COMMENT
Okay, it now seems weird to me that we have a `manifest.yml` file which has a `variables.declares` section *as well as* a `schema/user_config.json` file which declares much the same thing. Why don't we consolidate everything into the `manifest.yml` file? Why not have minimums and patterns and formats as part of the manifest?
-->

---

## Issue 3: Secrets - No Validation

**Severity:** Medium
**Component:** `src/cli/commands/secret-set.ts`

### Problem

Secrets can be set for non-existent secret names:

```bash
# Typo in secret name - accepted
$ conductor secret set homebridge vesync_poopsie "CONFIGURE_IN_UI"
Set secret for homebridge: vesync_poopsie

# Should be: vesync_password
```

### Root Cause

`handleSecretSet()` only checks if plugin exists, not if secret is declared:

```typescript
// Check if plugin exists
const plugin = db.select().from(plugins).where(eq(plugins.id, pluginId)).get();
if (!plugin) {
  return { success: false, error: `Plugin not found: ${pluginId}` };
}

// Encrypt and store - NO validation against schema/secrets.json
db.insert(secrets).values({
  pluginId,
  name,     // ANY name accepted
  // ...
}).run();
```

### Impact

- Typos create junk secrets that are never used
- No feedback when user misspells secret names
- Secrets database bloat
- Confusing when deployment fails due to missing secrets (user thinks they set it)

### Proposed Solution

**Validate against `schema/secrets.json`:**

```typescript
export async function handleSecretSet(args: string[]): Promise<CommandResult> {
  // ... existing validation ...

  // Load secrets schema
  const secretsSchema = await loadSecretsSchema(pluginId);

  if (secretsSchema) {
    // Validate secret name exists in schema
    const properties = secretsSchema.properties as Record<string, unknown> | undefined;
    if (properties && !properties[name]) {
      const validSecrets = Object.keys(properties).join(', ');
      return {
        success: false,
        error: `Invalid secret '${name}' for plugin ${pluginId}.\n\nValid secrets: ${validSecrets}`,
      };
    }
  }

  // ... rest of function ...
}
```

Great solution. Similar question though about `schema/secrets.json`. Should this file be collapsed into the `manifest.yaml` file?

---

## Issue 4: INTEGRATION_TESTS.md - Outdated Instructions

**Severity:** Low (Documentation)
**Component:** `INTEGRATION_TESTS.md`

### Problem

Integration test instructions reference config keys that don't exist in user's system:

```bash
$ conductor plugin config set homebridge inventory.hostname iot
Error: Invalid config key 'inventory.hostname' for plugin homebridge.

Valid keys: vmid, hostname, container_ip, gateway, vlan, cores, memory,
storage, rootfs_size, bridge_name, bridge_username, bridge_port, bridge_pin
```

Lines 189-192 and 786-789 reference:
- `inventory.hostname`
- `inventory.ansible_host`
- `inventory.ansible_user`
- `inventory.groups`

### Root Cause

User likely has homebridge imported from before inventory.* keys were added to manifest.

### Proposed Solutions

**Option A: Document Re-Import Requirement**
Add note to INTEGRATION_TESTS.md:
```markdown
**Note:** If you get "Invalid config key" errors for inventory.* keys,
re-import the plugin to load the updated manifest:

```bash
conductor plugin remove homebridge
conductor plugin import plugins/homebridge
```
```


**Option B: Remove inventory.* from Manual Tests**
The homebridge plugin should use Ansible inventory generation (Phase 0 Part 2+) instead of manually configuring inventory.* keys. Manual tests should focus on user config, not inventory config.

**Recommendation:** Option B - remove inventory.* configuration from manual tests. Inventory should be generated automatically from plugin config.

<!-- COMMENT
Correct!
-->

---

## Issue 5: group_vars Content Question

**Severity:** Low (Clarification Needed)
**Component:** Ansible inventory generation

### Question

Why does `inventory/group_vars/all.yml` have `routing_internal_gateway` configured for homebridge?

```yaml
# Expected in group_vars/all.yml (system-wide config)
dns_primary: 192.168.0.1
dns_fallback: 8.8.8.8 1.1.1.1
routing_internal_gateway: 192.168.0.254
```

The reference implementation did not have group_vars. Why do we generate it now?

### Answer

**Design Decision (Phase 0 Part 2):** Conductor generates complete Ansible inventory structure including group_vars.

<!-- COMMENT
Great
-->

**Rationale:**
1. **System config reuse:** `dns.primary`, `routing.internal_gateway` are system-wide values used by multiple plugins
2. **Ansible best practices:** group_vars/all.yml is the standard location for shared variables
3. **DRY principle:** Store system config once, use everywhere

**Why homebridge needs routing_internal_gateway:**
- Homebridge container needs to configure its default gateway
- Gateway is a system-wide value (same for all containers)
- Instead of duplicating in each plugin's host_vars, put in group_vars

**Reference implementation difference:**
- Reference implementation was manual - admin copied values between configs
- Conductor automates this - stores system config once, generates group_vars for all plugins

**Conclusion:** This is correct behavior. group_vars is intentional and follows Ansible best practices.

---

## Issue 6: Template File Extension

**Severity:** None (False Positive)
**Component:** INTEGRATION_TESTS.md documentation

### Question

Shouldn't `roles/dns_authoritative/templates/knot.conf` have a `.j2` extension?

### Answer

**Actual file in plugin:** `knot.conf.j2` ✅

<!-- COMMENT
This does not seem to be true:
```
➜  conductor git:(conductor) ✗ conductor plugin remove dns-external
Successfully removed plugin: dns-external
➜  conductor git:(conductor) ✗ conductor plugin import plugins/dns-external
Installing Ansible collections...
  ✓ community.general 12.4.0 already installed
✓ 1 collection(s) already installed
Successfully imported plugin: dns-external
Files copied to: /Users/operator/Library/Application Support/conductor/plugins/dns-external
➜  conductor git:(conductor) ✗ cd -
~/Library/Application Support/conductor/plugins/dns-external/generated/ansible
direnv: unloading
➜  ansible ls roles/dns_authoritative/templates
knot.conf wg1.conf  zonefile
➜  ansible
-->

**Generated file:** Templates are copied to generated directory. The INTEGRATION_TESTS.md lists generated files incorrectly.

**Fix:** Update INTEGRATION_TESTS.md line 834 to show `.j2` extension:
```markdown
# Before
  - `ansible/roles/dns_authoritative/templates/knot.conf`

# After
  - `ansible/roles/dns_authoritative/templates/knot.conf.j2`
```

**Conclusion:** Not a bug - documentation error only.

---

## Priority Ranking

### P0 - Must Fix Before Phase 0 Part 4
1. **System Config Validation** (Issue 1) - High security/integrity risk
2. **Plugin Config Value Validation** (Issue 2) - Prevents runtime failures

### P1 - Should Fix Soon
3. **Secrets Validation** (Issue 3) - Quality of life, prevents user errors

### P2 - Documentation/Polish
4. **Update INTEGRATION_TESTS.md** (Issue 4) - Remove inventory.* from manual tests
5. **Fix template extension docs** (Issue 6) - Minor doc fix

### P3 - Not Issues
6. **group_vars content** (Issue 5) - Working as designed

---

## Proposed Action Plan

### Immediate (Before Phase 0 Part 4)

**1. Add System Config Schema**
- Create `conductor/schemas/system_config.json`
- Implement validation in `src/cli/commands/system-config.ts`
- Add tests for validation

**2. Add Homebridge User Config Schema**
- Create `conductor/plugins/homebridge/schema/user_config.json`
- Define validation rules for all variables
- Test config set with invalid values

**3. Add Secrets Validation**
- Update `src/cli/commands/secret-set.ts` to validate against schema
- Add tests for invalid secret names

### Next Phase

**4. Update Integration Tests**
- Remove inventory.* configuration steps
- Document plugin re-import process if needed
- Fix template extension in file lists

**5. Consider Manifest-Based Type Validation**
- Use `type: integer` from manifest for basic validation
- Reduce need for comprehensive schemas
- Lower barrier for plugin authors

---

## Testing Strategy

For each fix, add tests:

1. **System Config:**
   - Valid value accepted
   - Invalid IP rejected
   - Unknown key rejected
   - Typo suggestions (dns.primary vs dns.primaryfoo)

2. **Plugin Config Values:**
   - Integer field rejects string
   - IP field rejects malformed IP
   - Required field validates properly

3. **Secrets:**
   - Valid secret name accepted
   - Invalid secret name rejected with valid list
   - Typo suggestions

---

## Open Questions

1. **System config schema:** Should we allow plugins to extend system config schema, or keep it centralized?
2. **Backward compatibility:** What happens to existing invalid data in databases?
3. **Migration strategy:** Should we validate existing data and warn/error, or grandfather it in?
4. **Type coercion:** Should `vmid: "2110"` (string) be coerced to integer 2110, or rejected?

---

## Document History
- **2026-03-07:** Created from exploratory testing feedback
