# Post-Phase 0 Part 3 Design Review

This document captures architectural decisions and lessons learned during Phase 0 Part 3 implementation (Complex Variables + DNS External Module). These decisions should be integrated into the main design documents.

## Status
- **Created:** 2026-03-07
- **Phase:** Phase 0 Part 3 - Complex Variables & DNS External Module
- **Status:** COMPLETED - Ready for review and documentation updates

---

## Executive Summary

Phase 0 Part 3 successfully implemented complex variable support (arrays and objects) for module configuration, completed the dns-external module with dynamic DNS zone record management, and established robust testing practices. All 307 tests passing (100%).

**Key Achievements:**
- ✅ Complex types (arrays/objects) now supported in module configuration
- ✅ DNS external module fully functional with dynamic zone records
- ✅ Validation strategy clarified (Ajv for modules, Zod for application)
- ✅ Test quality process established (KNOWN_TEST_FAILURES.md)
- ✅ Ansible inventory generation enhanced to support complex types

**Critical Architectural Decisions:**
1. Storage format for complex variables (Option C: dual-column approach)
2. Validation library strategy (keep both Ajv and Zod)
3. Manifest schema references (Option A: reference JSON Schema)
4. Ansible variable injection (confirmed: runtime resolution, not generation-time)

---

## 1. Complex Variables Storage Format

**DECISION: APPROVED - Option C (Dual Column)**

### The Problem
Module configuration only supported primitives (string, number, boolean). DNS external module needs arrays of DNS records. How should we store complex types in SQLite?

### Options Evaluated

#### Option A: JSON in Existing Column ❌
Store everything as JSON strings in the existing `value` column.

**Rejected because:**
- No semantic distinction between primitives and complex types
- Breaks backwards compatibility (existing code expects primitives)
- Can't optimize queries differently for simple vs complex values

#### Option B: New Table ❌
Create `module_configs_complex` table for arrays/objects.

**Rejected because:**
- Over-engineering for MVP
- Complicates queries (need to check two tables)
- Schema migration more complex

#### Option C: Add JSON Column ✅ **CHOSEN**
Add `value_json` column alongside existing `value` column.

```sql
ALTER TABLE module_configs ADD COLUMN value_json TEXT;
```

**Storage Rules:**
- **Primitives:** `value` contains value (as string), `value_json` is NULL
- **Complex:** `value` is empty string, `value_json` contains JSON

**Rationale:**
- ✅ Semantic clarity - schema explicitly shows primitive vs complex
- ✅ SQLite JSON functions available for querying when needed
- ✅ Backwards compatible (existing rows have `value_json = NULL`)
- ✅ Simple migration (single ALTER TABLE)
- ✅ Future-proof (can add constraints, indexes on JSON later)

### Implementation Details

**Migration:** `drizzle/0003_messy_fabian_cortez.sql`
```sql
ALTER TABLE `module_configs` ADD `value_json` text;
```

**Schema:** `src/db/schema.ts`
```typescript
export const moduleConfigs = sqliteTable('module_configs', {
  // ... existing columns
  value: text('value').notNull(),
  valueJson: text('value_json'),  // NULL for primitives, JSON for complex
});
```

**Service Layer:** `src/services/module-config.ts`
```typescript
// Automatic type detection
const isComplex = isComplexValue(parsedValue);

if (isComplex) {
  // Store in valueJson column
  db.update(moduleConfigs).set({
    value: '',
    valueJson: JSON.stringify(parsedValue),
  });
} else {
  // Store in value column
  db.update(moduleConfigs).set({
    value: String(parsedValue),
    valueJson: null,
  });
}
```

**Action:** Document in `TECHNICAL_DESIGN_COMPLEX_VARIABLES.md` (already exists, approved)

---

## 2. Validation Strategy: Ajv vs Zod

**DECISION: APPROVED - Keep Both Libraries**

### The Problem
Zod was in `package.json` but unused. Ajv was added for JSON Schema validation. Should we use one or both?

### Analysis

Both libraries solve **different problems** with different trade-offs:

| Aspect | Ajv (JSON Schema) | Zod (TypeScript) |
|--------|------------------|------------------|
| **Use Case** | Module configuration | Application code |
| **Audience** | Module authors (may not know TS) | Conductor developers |
| **Format** | JSON (schema/user_config.json) | TypeScript code |
| **Portability** | Industry standard, tool support | TypeScript-specific |
| **Type Safety** | Runtime only | Runtime + compile-time |
| **Documentation** | JSON Schema = documentation | Types are documentation |

### Approved Solution

**Use both for their strengths:**

#### Ajv → Module Configuration
```json
// conductor/modules/dns-external/schema/user_config.json
{
  "properties": {
    "zone_records": {
      "type": "array",
      "items": {
        "type": "object",
        "required": ["name", "type", "value"],
        "properties": {
          "name": {"type": "string"},
          "type": {"enum": ["A", "AAAA", "CNAME", "MX", "TXT"]}
        }
      }
    }
  }
}
```

**Why:** Module authors write JSON, not TypeScript. JSON Schema is portable and tool-friendly.

#### Zod → Application Code
```typescript
// src/config/env.ts
const envSchema = z.object({
  CONDUCTOR_DB_PATH: z.string().default('./conductor.db'),
  NODE_ENV: z.enum(['development', 'production', 'test']),
  PORT: z.string().transform(Number).default('3000'),
});

export const env = envSchema.parse(process.env);
```

**Why:** Type-safe environment variables, single source of truth for types and validation.

### Future Zod Usage

**Recommended for:**
- tRPC endpoint request/response validation
- Manifest structure validation when loading modules
- Test fixtures (test-values.yml validation)
- Internal API boundaries

**Not recommended for:**
- Module schemas (use JSON Schema - must be accessible to non-TS users)

**Action:**
1. ✅ Document in `TECHNICAL_DESIGN_COMPLEX_VARIABLES.md`
2. 🔲 Add Zod validation for tRPC endpoints (future work)
3. 🔲 Add Zod validation for manifest structure (future work)

---

## 3. Manifest Schema References

**DECISION: APPROVED - Option A (Reference to JSON Schema)**

### The Problem
Manifest declares variables but doesn't specify structure for complex types:

```yaml
variables:
  declares:
    - name: zone_records
      type: array
      description: "DNS zone records (array of objects...)"  # ❌ Not machine-readable
```

### Options Evaluated

#### Option A: Reference JSON Schema ✅ **CHOSEN**
```yaml
- name: zone_records
  type: array
  schema: zone_records  # References properties.zone_records in schema/user_config.json
```

**Rationale:**
- Single source of truth (JSON Schema already exists for validation)
- No duplication
- Manifest stays simple
- Clear separation: manifest declares, schema defines

#### Option B: Inline Schema ❌
```yaml
- name: zone_records
  type: array
  items:
    type: object
    properties:
      name: {type: string}
      type: {type: string}
```

**Rejected because:**
- Duplicates schema/user_config.json
- Verbose manifest
- Two sources of truth (can drift)

#### Option C: Type System ❌
```yaml
- name: zone_records
  type: array<ZoneRecord>

types:
  ZoneRecord:
    type: object
    properties: ...
```

**Rejected because:**
- Most complex to implement
- Still duplicates schema file
- Over-engineering for Phase 0

### Implementation

**Updated:** `conductor/modules/dns-external/manifest.yml`
```yaml
variables:
  declares:
    - name: vps_ip
      type: string
      schema: vps_ip  # ← References schema/user_config.json

    - name: zone_records
      type: array
      schema: zone_records  # ← References schema/user_config.json
```

**Benefits:**
- Can auto-generate documentation from schema
- Can validate manifest references against schema
- Module authoring is clearer (one place to look for structure)
- Future: IDE could show schema hints when editing manifest

**Action:**
1. ✅ Updated dns-external manifest
2. 🔲 Update TECHNICAL_DESIGN_MODULE_LIFECYCLE.md to document schema reference pattern
3. 🔲 Consider validation: warn if manifest.schema references non-existent schema property

---

## 4. CLI @file Syntax

**DECISION: APPROVED - Implemented as Designed**

### The Design
Support reading complex values from files to avoid shell escaping issues:

```bash
conductor module config set dns-external zone_records '@/path/to/records.json'
```

### Implementation Success

**No issues encountered** - design worked as intended.

**Usage:**
```bash
# Create zone records file
$ cat > zone-records.json <<EOF
[
  {"name": "www", "type": "A", "value": "203.0.113.10"},
  {"name": "mail", "type": "A", "value": "192.0.2.20"},
  {"name": "@", "type": "MX", "value": "mail.example.com", "priority": 10}
]
EOF

# Set config (validates against schema)
$ conductor module config set dns-external zone_records '@zone-records.json'
✓ Set config for dns-external: zone_records

# Retrieve (pretty-printed JSON)
$ conductor module config get dns-external zone_records
zone_records = [
  {
    "name": "www",
    "type": "A",
    "value": "203.0.113.10"
  },
  ...
]
```

**Also supports inline JSON:**
```bash
conductor module config set dns-external zone_records '[{"name":"api","type":"A","value":"10.0.0.1"}]'
```

### Validation Integration

**JSON Schema validation happens automatically:**
```bash
$ conductor module config set dns-external zone_records '@invalid-records.json'
Error: Validation error: /0 must have required property 'type'
```

**Schema validation catches:**
- Missing required fields (name, type, value)
- Invalid record types (must be A, AAAA, CNAME, MX, TXT, NS, SRV, CAA)
- Type mismatches (ttl must be integer, not string)

**Action:** None - design validated by implementation

---

## 5. Ansible Inventory Generation & Complex Types

**DECISION: CONFIRMED - Ansible Runtime Resolution**

### Design Confirmation

Phase 0 Part 2 established that Ansible templates should use Ansible's native Jinja2 syntax (`{{ variable }}`) and variables should be resolved at Ansible runtime, not Conductor generation time.

**Phase 0 Part 3 validated this design with complex types.**

### Implementation

**Complex variables flow correctly through the stack:**

1. **User sets config:**
   ```bash
   conductor module config set dns-external zone_records '@records.json'
   ```

2. **Stored in database:**
   ```sql
   value_json: '[{"name":"www","type":"A","value":"203.0.113.10"}]'
   ```

3. **Generated in host_vars:**
   ```yaml
   # ansible/inventory/host_vars/dns-ext.yml
   zone_records:
     - name: www
       type: A
       value: 203.0.113.10
     - name: mail
       type: A
       value: 192.0.2.20
   ```

4. **Ansible template uses Jinja2:**
   ```jinja
   # ansible/roles/dns_authoritative/templates/zonefile.j2
   {% for record in zone_records %}
   {{ record.name }}  IN {{ record.type }}  {{ record.value }}
   {% endfor %}
   ```

5. **Ansible resolves at runtime:**
   ```
   # Generated zonefile (after Ansible run)
   www  IN A  203.0.113.10
   mail IN A  192.0.2.20
   ```

### Key Insight

**Arrays and objects work seamlessly with Ansible's native variable system.**

The design decision to use Ansible runtime resolution (not Conductor generation-time resolution) was **essential** for complex types:

- ✅ Ansible's Jinja2 can iterate over arrays (`{% for %}`)
- ✅ Ansible's Jinja2 can access object properties (`{{ record.name }}`)
- ✅ Module authors can use full Ansible features (filters, conditionals, etc.)
- ✅ No special handling needed in Conductor - just pass data through

### Code Changes

**Updated:** `src/ansible/inventory.ts` - `buildHostVars()`
```typescript
// Now handles both value and value_json columns
for (const config of configs) {
  let parsedValue: unknown;
  if (config.valueJson) {
    parsedValue = JSON.parse(config.valueJson);  // Complex type
  } else {
    parsedValue = parseConfigValue(config.value);  // Primitive
  }
  vars[config.key] = parsedValue;
}
```

**Result:** YAML serialization automatically handles arrays and objects correctly.

**Action:**
1. ✅ Implementation complete and tested
2. 🔲 Update TECHNICAL_DESIGN_ANSIBLE_GENERATION.md with complex type examples

---

## 6. DNS External Module Completion

**STATUS: COMPLETE** ✅

### What Was Implemented

1. **Dynamic Zone Records**
   - User configures zone records as array of objects
   - Validated against JSON Schema
   - Rendered via Ansible Jinja2 loops
   - Supports all DNS record types (A, AAAA, CNAME, MX, TXT, etc.)

2. **Template Updates**
   ```jinja
   # zonefile.j2
   {% for record in zone_records %}
   {% if record.type == 'MX' %}
   {{ record.name }}  IN {{ record.type }}  {{ record.priority | default(10) }} {{ record.value }}
   {% else %}
   {{ record.name }}  IN {{ record.type }}  {{ record.value }}
   {% endif %}
   {% endfor %}
   ```

3. **Complete Generation Pipeline**
   - Configuration → Database (value_json)
   - Database → Inventory (host_vars YAML)
   - Inventory → Ansible variables
   - Ansible templates → Final output

### Design Document Alignment

**Phase 0 Part 2 documented limitations:**
> **Phase 0 Limitations:**
> - Manual VPS provisioning (Terraform for DO droplet deferred)
> - Manual zone record management (edit zonefile.j2 template)

**Phase 0 Part 3 resolved:**
- ✅ Zone records now fully dynamic (no manual editing)
- 🔲 VPS provisioning still manual (documented in FUTURE_IDEAS.md)

**Action:**
1. ✅ Remove "manual zone record management" from limitations
2. 🔲 Update dns-external README.md with zone_records configuration examples
3. 🔲 Add dns-external to integration test suite

---

## 7. Test Quality Infrastructure

**DECISION: APPROVED - Test Failure Tracking Process**

### The Problem
3 pre-existing test failures went unnoticed, causing confusion about whether they were regressions.

### Solution Implemented

**Created:** `KNOWN_TEST_FAILURES.md`
- Documents all known failures with root cause
- Requires explanation before marking feature complete
- **Goal: File should be EMPTY before starting new work**

**Updated:** `CLAUDE.md` - Added Rule 7.5
```markdown
- Rule 7.5: Track known test failures explicitly
  - Check KNOWN_TEST_FAILURES.md before starting new work (should be EMPTY)
  - Document failures with root cause, fix required, priority, owner
  - Goal: Zero known failures before marking feature complete
```

### Test Fixes Implemented

**Value Extractor Tests (3 failures):**
- **Root Cause:** Tests created wrong directory structure
- **Fix:** Create proper `ansible/inventory/group_vars/all.yml` instead of `main.yml`
- **Result:** ✅ All tests passing

**Inventory Tests (3 failures):**
- **Root Cause:** Tests used service layer which conflicted with test database
- **Fix:** Use direct DB inserts + handle value_json column in buildHostVars
- **Result:** ✅ All tests passing

**Final Status:** 307/307 tests passing (100%)

### Benefits Realized

- ✅ Clear visibility into test health
- ✅ No "this was already broken" confusion
- ✅ Enforces fixing tests instead of ignoring them
- ✅ Documents technical debt explicitly

**Action:**
1. ✅ KNOWN_TEST_FAILURES.md created and currently EMPTY
2. ✅ CLAUDE.md Rule 7.5 added
3. 🔲 Make this practice part of PR review checklist

---

## 8. What Worked Well

### 1. Design Document Driven Development
**The design doc (TECHNICAL_DESIGN_COMPLEX_VARIABLES.md) was invaluable:**
- Clear problem statement
- Multiple options evaluated
- Implementation plan in phases
- Prevented scope creep

**Lesson:** Always write design doc before major features.

### 2. Incremental Implementation
**Phase approach worked perfectly:**
- Phase 1: Schema migration + service layer (isolated, testable)
- Phase 2: CLI integration (@file syntax)
- Phase 3: Schema validation (pluggable, non-breaking)
- Phase 4: Module templates (end-to-end validation)

**Lesson:** Break features into independently testable phases.

### 3. Test-First Mentality
**Created service layer tests before integration:**
- 19 unit tests for module-config service
- Caught edge cases early (empty objects, primitive ↔ complex transitions)
- Integration tests validated end-to-end flow

**Lesson:** Service layer unit tests catch bugs before integration.

### 4. Example-Driven Design
**Created manual test script (`test-complex-variables.ts`):**
- Showed real usage patterns
- Validated user experience
- Caught UX issues before committing to implementation

**Lesson:** Write usage examples before implementation.

---

## 9. What Could Be Improved

### 1. Database Client Singleton vs Test Isolation

**Problem:** Service layer uses `getDb()` singleton, which conflicts with test databases.

**Impact:**
- Inventory tests had to avoid service layer
- Direct DB inserts needed in tests
- Complicated test setup

**Better Approach:**
```typescript
// Make DB injectable
export function setModuleConfigValue(
  moduleId: string,
  key: string,
  valueStr: string,
  db = getDb()  // ← Injectable with default
): Promise<void> {
  // Now testable with test DB instance
}
```

**Lesson:** Design for dependency injection from the start, even with defaults.

### 2. Schema Validation Performance

**Current:** Schema loaded from filesystem on every config set operation.

**Impact:** Not a problem yet (low volume), but could be issue at scale.

**Better Approach:**
- Cache loaded schemas in memory
- Invalidate cache on module import/update
- Or: Load schemas into database during module import

**Lesson:** Profile before optimizing, but consider caching strategies for I/O operations.

### 3. Test Database Setup Boilerplate

**Problem:** Many tests manually create tables with `CREATE TABLE` statements.

**Impact:**
- Duplicated schema definitions
- Tests break when schema changes
- Schema easily drifts from actual migrations

**Better Approach:**
```typescript
// Test helper
async function setupTestDatabase(path: string) {
  process.env.CONDUCTOR_DB_PATH = path;
  await runMigrations(path);  // Use real migrations
  return createDbClient({ path });
}
```

**Lesson:** Tests should use real migrations, not manual CREATE TABLE.

**Action:** 🔲 Create `src/test-utils/setup-test-db.ts` helper

---

## 10. Architectural Insights

### 1. SQLite JSON Functions Underutilized

**Observation:** We added `value_json` column but aren't using SQLite's JSON functions yet.

**Future Opportunity:**
```sql
-- Query all modules with specific DNS record type
SELECT module_id, json_extract(value_json, '$.type') as record_type
FROM module_configs
WHERE key = 'zone_records'
  AND json_extract(value_json, '$.type') = 'MX';
```

**Lesson:** The dual-column approach (Option C) enables future query optimization.

### 2. Validation as Documentation

**Observation:** JSON Schema serves triple duty:
1. Validates user input
2. Documents expected structure
3. Enables IDE autocomplete (future)

**Lesson:** Schema-first design provides multiple benefits beyond validation.

### 3. Service Layer as Abstraction Boundary

**Observation:** Service layer (`module-config.ts`) successfully isolates:
- Database schema changes (value_json column)
- CLI commands (don't know about storage)
- Template generation (doesn't know about storage)

**Benefit:** Schema migration didn't require CLI or template changes.

**Lesson:** Well-designed service layer enables independent evolution.

---

## Summary of Actions

### Completed ✅
1. Complex variables implementation (storage, CLI, validation)
2. DNS external module with dynamic zone records
3. Test failure tracking process (KNOWN_TEST_FAILURES.md)
4. Validation strategy clarified (Ajv + Zod)
5. Manifest schema references added
6. All test failures fixed (307/307 passing)

### Documentation Updates Needed 🔲

#### High Priority
1. **TECHNICAL_DESIGN_COMPLEX_VARIABLES.md**
   - ✅ Already exists and approved
   - 🔲 Add section on Ajv vs Zod strategy

2. **TECHNICAL_DESIGN_MODULE_LIFECYCLE.md**
   - 🔲 Add section on manifest schema references
   - 🔲 Document complex type support in configuration

3. **TECHNICAL_DESIGN_ANSIBLE_GENERATION.md**
   - 🔲 Add examples of complex variables in inventory
   - 🔲 Document host_vars generation with arrays/objects
   - 🔲 Show Jinja2 loop examples

4. **dns-external README.md**
   - 🔲 Update configuration examples (zone_records)
   - 🔲 Remove "Phase 0 limitation" about manual zone records
   - 🔲 Add JSON Schema reference

#### Medium Priority
5. **CLAUDE.md**
   - ✅ Rule 7.5 added (test failure tracking)
   - 🔲 Add example of service layer with injectable dependencies

6. **GLOSSARY.md**
   - 🔲 Add definitions:
     - Complex Variable Types
     - JSON Schema (validation)
     - Zod (type-safe validation)

#### Low Priority
7. **FUTURE_IDEAS.md**
   - ✅ Interactive Config Editor already documented
   - 🔲 Add: Schema-based IDE autocomplete
   - 🔲 Add: SQLite JSON query optimization

### Code Improvements 🔲

#### High Priority
1. Create `src/test-utils/setup-test-db.ts` helper
   - Reduces test boilerplate
   - Ensures tests use real migrations

2. Add integration test for dns-external
   - End-to-end: config → generate → verify zonefile
   - Add to `test-fixtures/test-values.yml`

#### Medium Priority
3. Make database injectable in service layer
   - Enables better test isolation
   - Pattern: `db = getDb()` as default parameter

4. Add manifest validation
   - Warn if `schema:` references non-existent property
   - Lint command: `conductor module lint <path>`

#### Future Enhancements
5. Schema caching for performance
   - In-memory cache of loaded JSON Schemas
   - Invalidate on module import/update

6. Zod validation for tRPC endpoints
   - Type-safe API boundaries
   - Runtime validation of requests/responses

---

## Conclusion

Phase 0 Part 3 was a **complete success**:

✅ **All objectives met:**
- Complex variables fully implemented
- DNS external module completed
- Test infrastructure strengthened
- All tests passing (307/307)

✅ **Design validated:**
- Dual-column storage (Option C) works well
- Ansible runtime resolution handles complex types naturally
- JSON Schema validation provides value beyond just validation

✅ **Quality improved:**
- Test failure tracking process established
- Zero known failures
- Clear documentation of architectural decisions

**Ready for Phase 1!** 🚀

The foundation is now solid for:
- Additional modules with complex configuration
- Advanced Ansible patterns (nested loops, conditionals)
- Future enhancements (schema caching, IDE integration)

---

## Document History
- **2026-03-07:** Created - Post-Phase 0 Part 3 design review
- **2026-03-07:** Status: COMPLETED - All 307 tests passing, ready for documentation updates
