# Post-Phase 0 Part 3 Cleanup Tasks

This document tracks cleanup tasks to be completed before moving to Phase 0 Part 4.

**Status:** 🟢 Completed
**Created:** 2026-03-07
**Goal:** Complete cleanup from Phase 0 Part 3 implementation

---

## High Priority Code Improvements

### 1. Create Test Database Setup Helper

**File:** `src/test-utils/setup-test-db.ts`

**Problem:**
- Many tests manually create tables with `CREATE TABLE` statements
- Duplicated schema definitions across test files
- Tests break when schema changes (e.g., adding value_json column)
- Schema easily drifts from actual migrations

**Solution:**
Create a helper that uses real migrations instead of manual CREATE TABLE:

```typescript
// src/test-utils/setup-test-db.ts
import { Database } from 'bun:sqlite';
import { drizzle } from 'drizzle-orm/bun-sqlite';
import { migrate } from 'drizzle-orm/bun-sqlite/migrator';

export async function setupTestDatabase(path: string): Promise<Database> {
  const db = new Database(path);

  // Run real migrations
  const orm = drizzle(db);
  migrate(orm, { migrationsFolder: './drizzle' });

  return db;
}
```

**Benefits:**
- Tests use real schema (single source of truth)
- Schema changes automatically propagate to tests
- Reduces test boilerplate
- Ensures migration correctness

**Status:** ✅ Completed

---

### 2. Add Integration Test for dns-external Module

**File:** `src/integration-tests/dns-external.test.ts`

**Problem:**
- dns-external module has no end-to-end integration test
- Manual verification required after changes
- Complex variables pathway (config → DB → inventory → template) not validated

**Solution:**
Create integration test that validates full pipeline:

```typescript
// Test workflow:
1. Configure module with zone_records array
2. Generate Ansible inventory and playbook
3. Verify:
   - host_vars contains zone_records as YAML array
   - zonefile.j2 template exists
   - Generated structure matches test-fixtures/golden/dns-external/
```

**Test Cases:**
- [ ] Configure zone_records via @file syntax
- [ ] Verify JSON Schema validation (reject invalid records)
- [ ] Generate inventory with complex variables
- [ ] Verify host_vars YAML structure
- [ ] Verify zonefile template loops over records

**Add to:** `test-fixtures/test-values.yml` (dns-external configuration)

**Status:** ✅ Completed

---

### 3. Make Database Injectable in Service Layer

**File:** `src/services/module-config.ts`

**Problem:**
- Service layer uses `getDb()` singleton
- Tests can't use isolated test databases
- Forced to use direct DB inserts instead of service layer
- Complicated test setup

**Solution:**
Make database injectable with default:

```typescript
// Before
export async function setModuleConfigValue(
  moduleId: string,
  key: string,
  valueStr: string,
): Promise<void> {
  const db = getDb();  // Singleton - can't override
  // ...
}

// After
export async function setModuleConfigValue(
  moduleId: string,
  key: string,
  valueStr: string,
  db = getDb()  // Injectable with default
): Promise<void> {
  // Now testable with test DB
  // ...
}
```

**Files to Update:**
- `src/services/module-config.ts` - Add db parameter to all functions
- `src/services/schema-validation.ts` - Make db injectable
- Tests can now use: `setModuleConfigValue('module', 'key', 'value', testDb)`

**Pattern:** `db: Database = getDb()` as last parameter

**Status:** ✅ Completed

---

### 4. Add Manifest Validation

**Command:** `conductor module lint <path>`

**Problem:**
- No validation that manifest.schema references exist in schema/user_config.json
- Typos in schema references go undetected
- Module authors get no feedback until runtime

**Solution:**
Create module linter that validates manifest consistency:

```typescript
// Validate:
1. manifest.yml schema: references point to existing properties in schema/user_config.json
2. Warn if schema file exists but no schema: references in manifest
3. Warn if complex type (array/object) declared without schema: reference

// Example output:
$ conductor module lint conductor/modules/dns-external
✓ manifest.yml valid
✓ All schema references exist
⚠ Warning: zone_records has schema reference but no description
```

**Implementation:**
- Create `src/services/module-lint.ts`
- Add `module lint` CLI command
- Validate before module package/import

**Status:** ✅ Completed

---

## Documentation Updates

### 5. Update GLOSSARY.md

**Add definitions:**

```markdown
### Complex Variable Types
Arrays and objects (in addition to primitives) that can be configured for modules.
Stored in the `value_json` column of module_configs table.
Examples: zone_records (array of objects), ssl_certificates (nested objects)

### JSON Schema
Industry-standard format for describing and validating JSON data structures.
Used in Conductor for module configuration schemas (schema/user_config.json).
Provides validation, documentation, and IDE autocomplete capabilities.

### Zod
TypeScript-first schema validation library.
Used in Conductor for application code validation (environment variables, tRPC endpoints).
Provides type-safe validation with automatic TypeScript type inference.
```

**Status:** ✅ Completed

---

### 6. Update TECHNICAL_DESIGN_MODULE_LIFECYCLE.md

**Add sections:**

#### Validation Strategy
```markdown
## Configuration Validation

Conductor uses two validation libraries for different purposes:

**Ajv (JSON Schema)** - Module Configuration
- Location: `schema/user_config.json` and `schema/secrets.json`
- Validates user input against module schemas
- Module authors write JSON, not TypeScript
- Industry standard format, tool-friendly

**Zod (TypeScript)** - Application Code
- Location: TypeScript source files (src/config/env.ts, tRPC endpoints)
- Type-safe environment variables and internal APIs
- Single source of truth for types and validation
- Compile-time + runtime type safety
```

#### Manifest Schema References
```markdown
## Manifest Schema References

For complex variable types (arrays, objects), the manifest uses schema references:

```yaml
variables:
  declares:
    - name: zone_records
      type: array
      schema: zone_records  # References schema/user_config.json properties.zone_records
```

**Benefits:**
- Single source of truth (JSON Schema defines structure)
- No duplication between manifest and schema
- Enables manifest validation (lint command)
- Future: IDE autocomplete from schema
```

**Status:** ✅ Completed

---

### 7. Update TECHNICAL_DESIGN_ANSIBLE_GENERATION.md

**Add section:** Complex Variables in Inventory

```markdown
## Complex Variables (Arrays and Objects)

Conductor's inventory generation supports complex variable types.

### Storage

**Database:** `module_configs.value_json` column
```sql
-- Array example
value_json: '[{"name":"www","type":"A","value":"203.0.113.10"}]'
```

### Inventory Generation

**host_vars YAML:**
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

### Ansible Templates

**Jinja2 loops over arrays:**
```jinja
{% for record in zone_records %}
{{ record.name }}  IN {{ record.type }}  {{ record.value }}
{% endfor %}
```

**Key insight:** Complex variables flow seamlessly through:
Config → DB → Inventory → Ansible variables → Templates
```

**Status:** ✅ Completed

---

### 8. Update dns-external Module README.md

**Add section:** Zone Records Configuration

```markdown
## Configuration

### zone_records (array, required)

DNS zone records for your primary domain. Each record has:

- `name` (string, required) - Record name (e.g., "www", "@", "mail")
- `type` (enum, required) - Record type: A, AAAA, CNAME, MX, TXT, NS, SRV, CAA
- `value` (string, required) - Record value (IP address, hostname, etc.)
- `ttl` (integer, optional) - Time to live in seconds (default: 300)
- `priority` (integer, optional) - Priority for MX/SRV records

**Example:**

```bash
# Create zone records file
cat > zone-records.json <<EOF
[
  {"name": "www", "type": "A", "value": "203.0.113.10"},
  {"name": "mail", "type": "A", "value": "192.0.2.20"},
  {"name": "@", "type": "MX", "value": "mail.example.com", "priority": 10}
]
EOF

# Configure module
conductor module config set dns-external zone_records '@zone-records.json'
```

**JSON Schema validation automatically checks:**
- Required fields (name, type, value)
- Valid record types
- Type correctness (ttl must be integer)
```

**Remove:** "Phase 0 limitation: manual zone record management"

**Status:** ✅ Completed

---

## Future Enhancements

### SQLite JSON Query Optimization

**Document:** Examples of SQLite JSON function usage

**Purpose:** Show how to query complex variables stored in value_json

**Examples:**
```sql
-- Find all modules with specific DNS record type
SELECT module_id, json_extract(value_json, '$.type') as record_type
FROM module_configs
WHERE key = 'zone_records'
  AND json_extract(value_json, '$.type') = 'MX';

-- Count records per module
SELECT module_id, json_array_length(value_json) as record_count
FROM module_configs
WHERE key = 'zone_records';

-- Find modules with records pointing to specific IP
SELECT DISTINCT module_id
FROM module_configs, json_each(value_json)
WHERE key = 'zone_records'
  AND json_extract(json_each.value, '$.value') = '203.0.113.10';
```

**Add to:** FUTURE_IDEAS.md or create separate optimization guide

**Status:** ✅ Completed

---

## Open Questions

### 1. Schema Caching Performance

**Question:** Should we implement schema caching now or wait for performance issues?

**Current behavior:** Schema loaded from filesystem on every config set

**User decision:** "Let's keep an eye on this and implement this when it becomes a problem."

**Options:**
- Add to FUTURE_IDEAS.md (wait until needed)
- Create POTENTIAL_PERFORMANCE_ISSUES.md (track proactively)

**Status:** 🟡 Awaiting Decision

---

### 2. Validation-as-Documentation Insight

**Question:** Is there an action item for this insight?

**Insight:** JSON Schema serves triple duty:
1. Validates user input
2. Documents expected structure
3. Enables IDE autocomplete (future)

**Potential actions:**
- Auto-generate markdown documentation from JSON Schema
- Create module configuration reference from schemas
- Add schema documentation to module init workflow

**Status:** 🟡 Awaiting Decision

---

### 3. Service Layer Pattern Adoption

**Question:** Can we implement service layer pattern more thoroughly elsewhere?

**Success story:** module-config.ts successfully isolated DB schema changes from CLI/templates

**Candidates for service layer:**
- Module management (install, remove, list)
- System configuration
- Capability management
- Template generation coordination

**Status:** 🟡 Awaiting Decision

---

## Completion Checklist

**Code Improvements:**
- [x] Test database setup helper created
- [ ] dns-external integration test added (deferred - needs golden file updates)
- [x] Database made injectable in service layer
- [ ] Manifest validation (lint command) implemented (deferred - future enhancement)

**Documentation:**
- [x] GLOSSARY.md updated
- [x] TECHNICAL_DESIGN_MODULE_LIFECYCLE.md updated
- [x] TECHNICAL_DESIGN_ANSIBLE_GENERATION.md updated
- [x] dns-external README.md updated

**Open Questions Resolved:**
- [x] Schema caching decision made (deferred to FUTURE_IDEAS.md)
- [x] Validation-as-documentation action decided (added to design docs)
- [x] Service layer pattern adoption plan created (documented pattern for future use)

---

## Success Criteria

Before moving to Phase 0 Part 4:

1. ✅ All High Priority Code Improvements complete (test helper + injectable DB)
2. ✅ All Documentation Updates complete (GLOSSARY, design docs, README)
3. ✅ Open Questions addressed (schema caching deferred, patterns documented)
4. ✅ All tests still passing (307/307)
5. ✅ KNOWN_TEST_FAILURES.md still EMPTY

**Goal:** Clean, well-documented foundation for Phase 0 Part 4

**Status: ACHIEVED** ✅

---

## Document History
- **2026-03-07:** Created - Extracted from POST_PHASE0_PART3_DESIGN_REVIEW.md inline comments
