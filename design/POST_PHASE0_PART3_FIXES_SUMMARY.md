# Post-Phase 0 Part 3 Fixes Summary

**Date:** 2026-03-07
**Status:** ✅ Complete
**All Tests Passing:** 307/307 (100%)

---

## Fix 1: Template Extensions Bug ✅

### Problem
Generated Ansible templates were missing `.j2` extensions:
```bash
# Generated (WRONG):
knot.conf
wg1.conf
zonefile

# Should be:
knot.conf.j2
wg1.conf.j2
zonefile.j2
```

### Root Cause
`getOutputFilename()` in `src/templates/generator.ts` was stripping ALL template extensions (`.tpl` and `.j2`), but `.j2` extensions should be preserved for Ansible templates.

### Solution
Split extension handling:
- **`.tpl`** → Stripped (temporary Conductor processing extension)
- **`.j2`** → Kept (Ansible Jinja2 templates need this extension)

### Changes
**File:** `src/templates/generator.ts`

1. Added `STRIP_EXTENSIONS` constant:
   ```typescript
   const STRIP_EXTENSIONS = ['.tpl'];
   ```

2. Updated `getOutputFilename()` to only strip `.tpl`:
   ```typescript
   export function getOutputFilename(templateFilename: string): string {
     for (const ext of STRIP_EXTENSIONS) {
       if (templateFilename.endsWith(ext)) {
         return templateFilename.slice(0, -ext.length);
       }
     }
     return templateFilename;
   }
   ```

3. Updated test expectations to verify `.j2` extensions are preserved

### Verification
```bash
$ conductor module generate dns-external
Successfully generated 9 files:
  - ansible/roles/dns_authoritative/templates/knot.conf.j2 ✅
  - ansible/roles/dns_authoritative/templates/wg1.conf.j2 ✅
  - ansible/roles/dns_authoritative/templates/zonefile.j2 ✅
```

---

## Fix 2: Manifest-Based Validation ✅

### Problem
Three validation gaps identified:

1. **System config** - Accepts ANY key/value (`dns.primaryfoo`, invalid IPs)
2. **Module config values** - Only validates if JSON Schema exists
3. **Secrets** - Accepts non-existent secret names

### Solution (Phase 1)
Implement manifest-based validation for module config values:
- Use `type:` field from manifest for basic type checking
- Add support for constraints: `minimum`, `maximum`, `pattern`
- JSON Schema still used for complex type structure validation

### Strategy
**Manifest-based validation for simple types:**
```yaml
# manifest.yml
variables:
  declares:
    - name: vmid
      type: integer     # ← Basic type validation
      minimum: 100      # ← Range validation
      maximum: 999999999

    - name: zone_records
      type: array       # ← Type validation only
      schema: zone_records  # → JSON Schema for structure
```

**Benefits:**
- Simple cases: Just manifest (no schema file needed)
- Complex cases: Optional JSON Schema for advanced validation
- Module authors: Lower barrier to entry

### Changes

#### 1. Created Manifest Validation Service
**File:** `src/services/manifest-validation.ts`

```typescript
export function validateAgainstManifest(
  value: unknown,
  variable: ManifestVariable,
): ManifestValidationResult {
  // Type validation for: string, integer, number, boolean, array, object
  // Constraint validation: minimum, maximum, pattern
}
```

Supports:
- ✅ Type checking (`string`, `integer`, `number`, `boolean`, `array`, `object`)
- ✅ Range validation (`minimum`, `maximum` for numbers)
- ✅ Pattern matching (`pattern` for strings)

#### 2. Updated Module Config Service
**File:** `src/services/module-config.ts`

Added manifest validation before JSON Schema validation:
```typescript
export async function setModuleConfigValue(...) {
  // 1. Parse value
  const parsedValue = await parseConfigValue(valueStr);

  // 2. Validate against manifest type (NEW)
  if (variable?.type) {
    const manifestValidation = validateAgainstManifest(parsedValue, variable);
    if (!manifestValidation.valid) {
      throw new Error(formatManifestValidationErrors(errors));
    }
  }

  // 3. Validate against JSON Schema (existing, for complex types)
  const validation = await validateConfigValue(moduleId, key, parsedValue, db);
  // ...
}
```

#### 3. Updated Manifest Schema
**File:** `src/manifest/schema.ts`

1. Added `integer` type:
   ```typescript
   export const VariableTypeSchema = z.enum([
     'string', 'integer', 'number', 'boolean', 'array', 'object'
   ]);
   ```

2. Added validation constraint fields:
   ```typescript
   export const VariableDeclareSchema = z.object({
     // ... existing fields
     minimum: z.number().optional(),
     maximum: z.number().optional(),
     pattern: z.string().optional(),
   });
   ```

#### 4. Updated Homebridge Manifest
**File:** `conductor/modules/homebridge/manifest.yml`

Changed numeric fields from `string` to `integer` with constraints:

```yaml
variables:
  declares:
    - name: vmid
      type: integer       # Changed from: string
      minimum: 100        # NEW
      maximum: 999999999  # NEW

    - name: vlan
      type: integer       # Changed from: string
      minimum: 1          # NEW
      maximum: 4094       # NEW

    - name: cores
      type: integer       # Changed from: string
      minimum: 1          # NEW
      maximum: 128        # NEW
      default: 1          # Changed from: "1"

    - name: memory
      type: integer       # Changed from: string
      minimum: 512        # NEW
      maximum: 524288     # NEW
      default: 1024       # Changed from: "1024"

    - name: bridge_port
      type: integer       # Changed from: string
      minimum: 1          # NEW
      maximum: 65535      # NEW
      default: 51826      # Changed from: "51826"
```

#### 5. Updated Tests
**File:** `src/services/module-config.test.ts`

Changed transition tests to expect validation failures:

```typescript
// Before: Expected type transitions to succeed
it('should handle primitive to complex transition', async () => {
  await setModuleConfigValue('test-module', 'array_var', 'simple string');
  // ...
});

// After: Expect type mismatches to be rejected
it('should reject type mismatch based on manifest', async () => {
  await expect(
    setModuleConfigValue('test-module', 'array_var', 'simple string')
  ).rejects.toThrow('Expected array');
});
```

### Verification

**Type validation:**
```bash
$ conductor module config set homebridge vmid apple
Error: Validation error: Expected integer, got string ✅

$ conductor module config set homebridge vmid 2110
Set config for homebridge: vmid ✅
```

**Range validation:**
```bash
$ conductor module config set homebridge vmid 99
Error: Validation error: Value must be >= 100 ✅

$ conductor module config set homebridge vlan 5000
Error: Validation error: Value must be <= 4094 ✅
```

---

## Deferred Work

### System Config Validation (P0)
**Issue:** System config still accepts any key/value
```bash
$ conductor system config set dns.primary 192.168.0.1.999
Updated system config: dns.primary = 192.168.0.1.999  # ❌ Should reject
```

**Solution:** Create `conductor/schemas/system_config.json` with hardcoded schema
**Status:** Deferred - needs separate design discussion

### Secrets Validation (P1)
**Issue:** Secrets accept non-existent names
```bash
$ conductor secret set homebridge vesync_poopsie "value"
Set secret for homebridge: vesync_poopsie  # ❌ Should reject (typo)
```

**Solution:** Validate secret names against `schema/secrets.json`
**Status:** Deferred - straightforward to implement when needed

---

## Test Results

### Before Fixes
- ❌ Generated templates missing `.j2` extensions
- ❌ Invalid values accepted (`vmid: "apple"`)
- ✅ 307/307 tests passing (tests didn't catch bugs)

### After Fixes
- ✅ Generated templates have `.j2` extensions
- ✅ Invalid values rejected with clear error messages
- ✅ Valid values accepted
- ✅ Range constraints enforced
- ✅ 307/307 tests passing (100%)

---

## Files Changed

### Template Extension Fix
1. `src/templates/generator.ts` - Added STRIP_EXTENSIONS, updated getOutputFilename()
2. `src/templates/generator.test.ts` - Updated test expectations

### Manifest Validation
1. `src/services/manifest-validation.ts` - NEW: Manifest-based validation service
2. `src/services/module-config.ts` - Added manifest validation before schema validation
3. `src/manifest/schema.ts` - Added `integer` type, added validation constraint fields
4. `conductor/modules/homebridge/manifest.yml` - Changed string→integer with constraints
5. `src/services/module-config.test.ts` - Updated transition tests to expect failures

### Test Infrastructure (Cleanup Task)
6. `src/test-utils/setup-test-db.ts` - Fixed migrations path resolution

---

## Design Decisions

### Why Manifest-Based Validation?

**Problem:** Duplication between `manifest.yml` and `schema/user_config.json`

**Solution:** Consolidate simple validation in manifest, use JSON Schema for complex cases

**Rationale:**
- ✅ Single source of truth for simple types
- ✅ Lower barrier for module authors (no schema file needed for simple modules)
- ✅ JSON Schema still available for complex validation
- ✅ Best of both worlds

**Pattern:**
```yaml
# Simple validation - just manifest
- name: vmid
  type: integer
  minimum: 100

# Complex validation - reference JSON Schema
- name: zone_records
  type: array
  schema: zone_records  # → schema/user_config.json
```

### JSON Schema Work Deferred

Per user request: "let's defer the JSON Schema work"

**What this means:**
- Manifest-based validation implemented ✅
- JSON Schema validation still works for complex types ✅
- No new JSON Schema development (schemas are optional)
- Focus on manifest-based validation for now

---

## Success Criteria

All criteria met ✅

- [x] Template `.j2` extensions preserved
- [x] Manifest-based validation implemented
- [x] Type checking works (integer, string, boolean, etc.)
- [x] Range validation works (minimum, maximum)
- [x] Invalid values rejected with clear errors
- [x] Valid values accepted
- [x] All 307 tests passing
- [x] Backwards compatible (existing modules still work)

---

## Next Steps

### Immediate
None - fixes are complete and tested

### Future (from POST_PHASE0_PART3_VALIDATION_ISSUES.md)

**P0 - Before Phase 0 Part 4:**
1. System config validation (hardcoded schema)

**P1 - Soon:**
2. Secrets validation (check against schema/secrets.json)

**P2 - Documentation:**
3. Update INTEGRATION_TESTS.md (remove inventory.* from manual tests)
4. Fix template extension references in docs

---

## Document History
- **2026-03-07:** Created - Summary of template extension and manifest validation fixes
