# Technical Design: Complex Variable Types (Arrays & Objects)

**Status:** Design Review
**Created:** 2026-03-07
**Author:** Phase 0 Part 3 Implementation

## Executive Summary

Conductor currently only supports primitive variable types (string, number, boolean). This limitation makes modules like `dns-external` largely worthless, as they cannot express essential configuration like DNS zone records (arrays of objects). This design extends Conductor's variable system to support arrays and objects while maintaining backwards compatibility with existing modules.

## Problem Statement

### Current Limitation

The `dns-external` module cannot configure DNS zone records because they require an array of objects:

```yaml
zone_records:
  - name: "www"
    type: "A"
    value: "203.0.113.10"
  - name: "mail"
    type: "A"
    value: "192.0.2.20"
  - name: "@"
    type: "MX"
    value: "10 mail.example.net."
```

Currently, users must:
1. Deploy the infrastructure with Conductor
2. SSH into the VPS manually
3. Edit `/var/lib/knot/zones/<domain>.zone` by hand
4. Reload Knot DNS manually

This defeats the entire purpose of infrastructure-as-code orchestration.

### Impact

**Blocked use cases:**
- DNS zone records (arrays of objects)
- Firewall rules (arrays of objects)
- User lists (arrays of objects)
- Network interfaces (arrays of objects)
- Any configuration requiring structured data

**Modules affected:**
- `dns-external` - Cannot configure zone records
- `firewall` (future) - Cannot configure rules
- `users` (future) - Cannot configure user lists
- Any module requiring structured configuration

## Current State

### Variable System Architecture

**Files:**
- `src/module/config.ts` - Module configuration storage (primitives only)
- `src/variables/resolver.ts` - Variable resolution (`$self:`, `$system:`, etc.)
- `src/ansible/inventory.ts` - Converts config to Ansible variables
- `src/manifest/schema.ts` - Manifest variable declarations

**Current flow:**
```
manifest.yml (declares: name, type, required)
    ↓
CLI: conductor module config set <id> <key> <value>
    ↓
SQLite: module_configs (key: string, value: string)
    ↓
buildHostVars() → Record<string, unknown>
    ↓
YAML: host_vars/<hostname>.yml
    ↓
Ansible Jinja2 resolution
```

**Limitation:** `value: string` in database - everything stored as string, parsed as primitive only.

### What Works Today

```bash
# Primitives
conductor module config set dns-external vps_ip "192.0.2.20"
conductor module config set dns-external tunnel_port 51821
conductor module config set dns-external enable_ddns true
```

Stored in DB as strings, parsed during inventory generation:
```typescript
function parseConfigValue(value: string): unknown {
  try {
    return JSON.parse(value);  // Handles numbers, booleans
  } catch {
    return value;  // Returns as string
  }
}
```

### What Doesn't Work

```bash
# Arrays - NO SYNTAX
conductor module config set dns-external zone_records ???

# Objects - NO SYNTAX
conductor module config set dns-external nameservers ???
```

No CLI syntax for complex types, no storage mechanism, no validation.

## Requirements

### Functional Requirements

1. **Array Support**
   - Store arrays of primitives: `["item1", "item2"]`
   - Store arrays of objects: `[{key: "val"}, {key: "val"}]`
   - Access individual elements in templates (Ansible handles this)

2. **Object Support**
   - Store nested objects: `{outer: {inner: "value"}}`
   - Store mixed types: `{name: "str", port: 123, enabled: true}`
   - Access nested properties in templates

3. **CLI Configuration**
   - Set complex values via CLI
   - List/view complex values in human-readable format
   - Edit complex values (add/remove array elements, update object properties)

<!-- COMMENT
UX for this can suffer. I don't care that much.
-->

4. **Schema Validation**
   - Define complex type schemas in `schema/user_config.json`
   - Validate structure at configuration time
   - Reject malformed complex data

<!-- COMMENT
I don't want to compromise here.
-->

5. **Template Usage**
   - Pass complex data to Ansible without transformation
   - Support Ansible Jinja2 iteration: `{% for record in zone_records %}`
   - Support nested property access: `{{ record.name }}`

6. **Backwards Compatibility**
   - Existing modules with primitive types continue working
   - No migration required for existing configurations
   - Schema remains optional (primitives work without schema)

### Non-Functional Requirements

1. **Performance** - No significant overhead for complex type storage/retrieval
2. **Type Safety** - Schema validation prevents runtime errors

<!-- COMMENT
Yes
-->

3. **Debuggability** - Clear error messages for invalid complex structures
<!-- COMMENT
Yes
-->
4. **Maintainability** - Minimal changes to existing code paths

## Design Decisions

### Decision 1: Storage Format

**Options Considered:**

**A. Store as JSON string in existing `module_configs.value` column**
```sql
-- Example
key: 'zone_records'
value: '[{"name":"www","type":"A","value":"1.2.3.4"}]'
```
- ✅ No schema changes
- ✅ Backwards compatible
- ✅ Simple to implement
- ❌ No database-level type checking
- ❌ Harder to query/update individual elements

<!-- COMMENT
I don't really like the notion of adding arrays as strings to the database.
-->

**B. Create separate table for complex values**
```sql
CREATE TABLE module_complex_configs (
  id INTEGER PRIMARY KEY,
  module_id TEXT NOT NULL,
  key TEXT NOT NULL,
  value_json TEXT NOT NULL,  -- JSON blob
  value_type TEXT NOT NULL,  -- 'array' or 'object'
  FOREIGN KEY (module_id) REFERENCES modules(id)
)
```
- ✅ Separates concerns
- ✅ Can add indexes on value_type
- ❌ Requires schema migration
- ❌ Complicates query logic (two tables to check)

**C. Add JSON column to existing table (SQLite JSON1 extension)**
```sql
ALTER TABLE module_configs ADD COLUMN value_json TEXT;
```
- ✅ Single table, single query
- ✅ SQLite JSON functions for querying (json_extract, json_array_length, etc.)
- ✅ Semantic clarity: `value` = primitives, `value_json` = complex types
- ✅ Future-proof: can add indexes on JSON paths if needed
- ✅ Type-safe: database schema reflects data model
- ⚠️ Requires schema migration (but simple: one ALTER TABLE statement)

**CHOSEN: Option C (Add JSON column)**

**Rationale:**
- **Semantic clarity** - The database schema explicitly distinguishes primitives from complex types
- **SQLite JSON functions** - Can query/analyze complex data efficiently when needed
- **Future-proof** - Can add constraints, indexes, or additional metadata later
- **Migration is trivial** - No production data exists yet; migration is `ALTER TABLE module_configs ADD COLUMN value_json TEXT;`
- **Backwards compatible** - Existing rows have `value_json = NULL`, work unchanged
- **Better than Option A** - Storing JSON as string in `value` column makes the schema ambiguous and loses type information

### Decision 2: CLI Syntax

**Options Considered:**

**A. JSON input via command line**
```bash
conductor module config set dns-external zone_records \
  '[{"name":"www","type":"A","value":"1.2.3.4"}]'
```
- ✅ Explicit and unambiguous
- ✅ Supports full JSON syntax
- ❌ Shell escaping nightmares
- ❌ Not user-friendly for large structures

<!-- COMMENT
Shell-escaping is not that hard if you use single-quotes. 
-->

**B. File-based input**
```bash
# Create zone_records.json
conductor module config set dns-external zone_records @zone_records.json
```
- ✅ Clean CLI syntax
- ✅ Supports large/complex structures
- ✅ Can version control config files
- ✅ Similar to curl/httpie conventions
- ❌ Requires file management

**C. Interactive editor (like `kubectl edit`)**
```bash
conductor module config edit dns-external zone_records
# Opens $EDITOR with current value
```
- ✅ Best UX for complex editing
- ✅ Syntax highlighting in editor
- ❌ More complex to implement
- ❌ Requires temp file management

**D. Specialized subcommands**
```bash
conductor module config add-array dns-external zone_records '{"name":"www",...}'
conductor module config remove-array dns-external zone_records 0
```
- ✅ Array-specific operations
- ❌ Doesn't scale (too many commands)
- ❌ Limited to arrays

**CHOSEN: Option B (File-based input) + Option A (JSON fallback)**

<!-- COMMENT
Yes. Agreed.
-->

**Implementation:**
```bash
# File-based (primary method)
conductor module config set dns-external zone_records @zone_records.json

# JSON string (fallback for simple cases)
conductor module config set dns-external zone_records '["item1","item2"]'

# Auto-detection: If value starts with '@', read from file; else treat as JSON/string
```

**Future enhancement:** Add Option C (interactive edit) in Phase 1.

<!-- COMMENT
Add to FUTURE_IDEAS.md please
-->

### Decision 3: Schema Validation

**Approach:** Use JSON Schema in `schema/user_config.json`

**Example schema for DNS zone records:**
```json
{
  "$schema": "http://json-schema.org/draft-07/schema#",
  "type": "object",
  "properties": {
    "zone_records": {
      "type": "array",
      "items": {
        "type": "object",
        "properties": {
          "name": { "type": "string", "pattern": "^[a-zA-Z0-9._@-]+$" },
          "type": { "type": "string", "enum": ["A", "AAAA", "CNAME", "MX", "TXT", "NS"] },
          "value": { "type": "string" },
          "ttl": { "type": "integer", "minimum": 60, "default": 3600 }
        },
        "required": ["name", "type", "value"],
        "additionalProperties": false
      },
      "minItems": 1
    }
  }
}
```

<!-- COMMENT
Agreed.
-->

**Validation flow:**
1. User runs: `conductor module config set dns-external zone_records @records.json`
2. Read `modules/dns-external/schema/user_config.json`
3. Parse JSON from file/string
4. Validate against schema using Zod (convert JSON Schema → Zod)
5. If valid → store; if invalid → reject with clear error message

**Benefits:**
- Declarative validation in module manifest
- Clear error messages at configuration time (not deployment time)
- Self-documenting (schema describes expected structure)

### Decision 4: Ansible Integration

**No changes needed!** Ansible already handles complex YAML structures perfectly.

<!-- COMMENT
Sweet
-->

**Current flow works:**
```typescript
// buildHostVars() in inventory.ts
const vars: Record<string, unknown> = {};
vars[key] = parseConfigValue(config.value);  // If JSON array/object, parsed correctly

// generateHostVarsYaml() in inventory.ts
return stringifyYaml(vars, {sortMapEntries: true});
```

**Result in `host_vars/dns-ext.yml`:**
```yaml
---
# Host-specific variables for dns-ext
zone_records:
  - name: www
    type: A
    value: 203.0.113.10
  - name: mail
    type: A
    value: 192.0.2.20
```

**Ansible template usage (already works):**
```jinja2
{% for record in zone_records %}
{{ record.name }}  IN  {{ record.type }}  {{ record.value }}
{% endfor %}
```

**Key insight:** The bottleneck is NOT Ansible integration - it's configuration input and storage.

## Implementation Plan

### Phase 1: Schema Migration & Core Infrastructure

#### Step 1: Database Schema Migration

**File:** `src/db/migrations/add_value_json_column.ts` (new)

```typescript
import type { Database } from 'bun:sqlite';

export function migrateAddValueJsonColumn(db: Database): void {
  db.run('ALTER TABLE module_configs ADD COLUMN value_json TEXT');
  console.log('✓ Added value_json column to module_configs table');
}
```

**Update schema file:** `src/db/schema.ts`

```typescript
export const moduleConfigs = sqliteTable('module_configs', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  moduleId: text('module_id').notNull(),
  key: text('key').notNull(),
  value: text('value').notNull(),
  valueJson: text('value_json'),  // NEW: for complex types
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
  updatedAt: integer('updated_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
});
```

#### Step 2: Core Value Handling Functions

**File:** `src/module/config.ts`

**Changes:**

1. **Add `isComplexValue()` helper:**

```typescript
export function isComplexValue(value: unknown): boolean {
  return Array.isArray(value) ||
         (typeof value === 'object' && value !== null && !(value instanceof Date));
}
```

2. **Update `getModuleConfig()` to handle both columns:**

```typescript
export function getModuleConfig(moduleId: string, key: string, db = getDb()): unknown | null {
  const config = db
    .select()
    .from(moduleConfigs)
    .where(eq(moduleConfigs.moduleId, moduleId))
    .where(eq(moduleConfigs.key, key))
    .get();

  if (!config) return null;

  // Check if complex value exists
  if (config.valueJson !== null) {
    return JSON.parse(config.valueJson);
  }

  // Otherwise parse primitive value (existing logic)
  return parseConfigValue(config.value);
}

// Existing parseConfigValue for backwards compatibility
export function parseConfigValue(value: string): unknown {
  try {
    const parsed = JSON.parse(value);
    if (Array.isArray(parsed) || (typeof parsed === 'object' && parsed !== null)) {
      return parsed;
    }
    return parsed;
  } catch {
    return value;
  }
}
```

3. **Update `setModuleConfig()` to use correct column:**

```typescript
export function setModuleConfig(
  moduleId: string,
  key: string,
  value: unknown,
  db = getDb()
): void {
  const isComplex = isComplexValue(value);

  const configData = {
    moduleId,
    key,
    value: isComplex ? '' : String(value),  // Empty string for complex types
    valueJson: isComplex ? JSON.stringify(value) : null,
  };

  // Upsert (insert or update)
  const existing = db
    .select()
    .from(moduleConfigs)
    .where(eq(moduleConfigs.moduleId, moduleId))
    .where(eq(moduleConfigs.key, key))
    .get();

  if (existing) {
    db.update(moduleConfigs)
      .set(configData)
      .where(eq(moduleConfigs.id, existing.id))
      .run();
  } else {
    db.insert(moduleConfigs).values(configData).run();
  }
}
```

**Testing:**
```typescript
describe('parseConfigValue', () => {
  it('parses array', () => {
    const result = parseConfigValue('[1,2,3]');
    expect(result).toEqual([1, 2, 3]);
  });

  it('parses object', () => {
    const result = parseConfigValue('{"key":"value"}');
    expect(result).toEqual({key: "value"});
  });

  it('parses array of objects', () => {
    const result = parseConfigValue('[{"name":"www","type":"A"}]');
    expect(result).toEqual([{name: "www", type: "A"}]);
  });
});
```

### Phase 2: CLI Integration

**File:** `src/cli/module.ts` (config set command)

**Changes:**

1. **Detect `@file` syntax:**

```typescript
async function handleConfigSet(
  moduleId: string,
  key: string,
  value: string
): Promise<void> {
  let actualValue: string;

  // Check for @file syntax
  if (value.startsWith('@')) {
    const filePath = value.substring(1);

    // Read file
    try {
      actualValue = await readFile(filePath, 'utf-8');
    } catch (error) {
      throw new Error(`Failed to read file: ${filePath}`);
    }

    // Validate it's valid JSON if it's supposed to be complex
    try {
      JSON.parse(actualValue);
    } catch {
      throw new Error(`File ${filePath} does not contain valid JSON`);
    }
  } else {
    actualValue = value;
  }

  // Validate against schema if exists
  await validateConfigValue(moduleId, key, actualValue);

  // Store
  await setModuleConfig(moduleId, key, actualValue);
}
```

2. **Schema validation helper:**

```typescript
async function validateConfigValue(
  moduleId: string,
  key: string,
  value: string
): Promise<void> {
  const schemaPath = join(getModulePath(moduleId), 'schema/user_config.json');

  if (!existsSync(schemaPath)) {
    return; // No schema - skip validation
  }

  const schema = JSON.parse(await readFile(schemaPath, 'utf-8'));
  const keySchema = schema.properties?.[key];

  if (!keySchema) {
    return; // Key not in schema - skip validation
  }

  // Parse value
  let parsedValue: unknown;
  try {
    parsedValue = JSON.parse(value);
  } catch {
    parsedValue = value; // Treat as string
  }

  // Validate using Zod (convert JSON Schema to Zod schema)
  const zodSchema = jsonSchemaToZod(keySchema);
  const result = zodSchema.safeParse(parsedValue);

  if (!result.success) {
    throw new Error(`Validation failed for ${key}:\n${formatZodErrors(result.error)}`);
  }
}
```

3. **Improve `config get` for complex values:**

```typescript
async function handleConfigGet(
  moduleId: string,
  key?: string
): Promise<void> {
  const configs = await getModuleConfigs(moduleId, key);

  for (const config of configs) {
    const value = parseConfigValue(config.value);

    if (isComplexValue(value)) {
      // Pretty-print JSON for complex values
      console.log(`${config.key}:`);
      console.log(JSON.stringify(value, null, 2));
    } else {
      // Simple key-value for primitives
      console.log(`${config.key}: ${value}`);
    }
  }
}
```

**Testing:**
```bash
# Create test file
cat > /tmp/zone_records.json <<EOF
[
  {"name": "www", "type": "A", "value": "203.0.113.10"},
  {"name": "mail", "type": "A", "value": "192.0.2.20"}
]
EOF

# Set via file
conductor module config set dns-external zone_records @/tmp/zone_records.json

# Get (should show pretty-printed JSON)
conductor module config get dns-external zone_records
```

### Phase 3: Schema Enhancements

**File:** `modules/dns-external/schema/user_config.json`

**Add schema for zone_records:**

```json
{
  "$schema": "http://json-schema.org/draft-07/schema#",
  "type": "object",
  "properties": {
    "vps_ip": {
      "type": "string",
      "format": "ipv4",
      "description": "VPS IP address"
    },
    "zone_records": {
      "type": "array",
      "description": "DNS zone records",
      "items": {
        "type": "object",
        "properties": {
          "name": {
            "type": "string",
            "pattern": "^[a-zA-Z0-9._@-]+$",
            "description": "Record name (e.g., www, @, mail)"
          },
          "type": {
            "type": "string",
            "enum": ["A", "AAAA", "CNAME", "MX", "TXT", "NS", "SOA", "PTR"],
            "description": "DNS record type"
          },
          "value": {
            "type": "string",
            "description": "Record value (IP, hostname, etc.)"
          },
          "ttl": {
            "type": "integer",
            "minimum": 60,
            "maximum": 86400,
            "default": 3600,
            "description": "Time to live in seconds"
          },
          "priority": {
            "type": "integer",
            "minimum": 0,
            "description": "Priority (for MX records)"
          }
        },
        "required": ["name", "type", "value"],
        "additionalProperties": false
      },
      "minItems": 1
    }
  }
}
```

### Phase 4: Template Updates

**File:** `modules/dns-external/ansible/roles/dns_authoritative/templates/zonefile.j2`

**Current (placeholder):**
```jinja2
$TTL 3600
@   IN SOA  ns1.{{ primary_domain }}. admin.{{ primary_domain }}. (
            {{ zone_serial }}
            ...
)

; Add your records here manually:
; www     IN  A       203.0.113.10
```

**Updated (dynamic from config):**
```jinja2
$TTL 3600
@   IN SOA  ns1.{{ primary_domain }}. admin.{{ primary_domain }}. (
            {{ zone_serial }}  ; Serial (auto-generated)
            7200               ; Refresh
            3600               ; Retry
            1209600            ; Expire
            3600 )             ; Negative Cache TTL

; Nameservers
@       IN  NS      ns1.{{ primary_domain }}.
@       IN  NS      ns2.{{ primary_domain }}.

; Zone records (configured via Conductor)
{% for record in zone_records %}
{% if record.priority is defined %}
{{ "%-15s"|format(record.name) }} IN  {{ "%-6s"|format(record.type) }} {{ record.priority }} {{ record.value }}
{% else %}
{{ "%-15s"|format(record.name) }} IN  {{ "%-6s"|format(record.type) }} {{ record.value }}
{% endif %}
{% endfor %}
```

**Testing:**
```bash
# Configure zone records
conductor module config set dns-external zone_records @zone_records.json

# Generate
conductor module generate dns-external

# Verify output
cat generated/ansible/roles/dns_authoritative/templates/zonefile

# Should contain:
# www             IN  A       203.0.113.10
# mail            IN  A       192.0.2.20
# @               IN  MX      10 mail.example.net.
```

### Phase 5: Documentation

**Update files:**

1. **`modules/dns-external/README.md`**
   - Remove "Phase 0 Limitations" section
   - Add "Zone Records Configuration" section with examples
   - Add JSON file format documentation

2. **`CLAUDE.md`**
   - Update "Definition of Done" to include complex type support
   - Add examples of array/object configuration

3. **`design/TECHNICAL_DESIGN_MODULE_LIFECYCLE.md`**
   - Document complex variable support
   - Add schema validation examples

4. **Create `design/MODULE_DEVELOPMENT_GUIDE.md`** (if doesn't exist)
   - How to define complex types in schema
   - How to use complex types in templates
   - Best practices

### Phase 6: Integration Tests

**File:** `test-fixtures/test-values.yml`

**Add complex test data:**

```yaml
modules:
  dns-external:
    # ... existing primitive config ...

    # Complex configuration
    zone_records:
      - name: "@"
        type: "A"
        value: "203.0.113.10"
      - name: "www"
        type: "A"
        value: "203.0.113.10"
      - name: "mail"
        type: "A"
        value: "192.0.2.20"
      - name: "@"
        type: "MX"
        value: "10 mail.example.net."
        priority: 10
      - name: "@"
        type: "TXT"
        value: "v=spf1 include:spf.mailjet.com ?all"
```

**Test cases:**

```typescript
describe('Complex Variables - dns-external zone_records', () => {
  it('should store and retrieve array of objects', async () => {
    const records = [
      { name: "www", type: "A", value: "1.2.3.4" },
      { name: "mail", type: "A", value: "5.6.7.8" }
    ];

    await setModuleConfig('dns-external', 'zone_records', JSON.stringify(records));
    const retrieved = await getModuleConfig('dns-external', 'zone_records');

    expect(retrieved).toEqual(records);
  });

  it('should validate zone records against schema', async () => {
    const invalidRecords = [
      { name: "www", type: "INVALID", value: "1.2.3.4" }  // Invalid type
    ];

    await expect(
      setModuleConfig('dns-external', 'zone_records', JSON.stringify(invalidRecords))
    ).rejects.toThrow('type must be one of [A, AAAA, CNAME, ...]');
  });

  it('should generate zone file with records', async () => {
    // Set records
    await setModuleConfig('dns-external', 'zone_records', JSON.stringify(testRecords));

    // Generate
    const result = await generateTemplates({
      moduleId: 'dns-external',
      modulePath: './modules/dns-external',
      outputPath: './test-output'
    });

    // Read generated zone file
    const zoneFile = await readFile('./test-output/ansible/roles/dns_authoritative/templates/zonefile', 'utf-8');

    // Verify records present
    expect(zoneFile).toContain('www             IN  A       1.2.3.4');
    expect(zoneFile).toContain('mail            IN  A       5.6.7.8');
  });
});
```

## Migration Strategy

### Backwards Compatibility

**No migration needed!** Existing modules and configurations work unchanged.

**Detection logic:**
```typescript
function parseConfigValue(value: string): unknown {
  try {
    const parsed = JSON.parse(value);
    // Is complex if array or object
    if (Array.isArray(parsed) || typeof parsed === 'object') {
      return parsed;
    }
    return parsed; // Primitive
  } catch {
    return value; // String
  }
}
```

**Examples:**
```typescript
parseConfigValue("192.168.0.1")           // → "192.168.0.1" (string)
parseConfigValue("51821")                 // → 51821 (number)
parseConfigValue("true")                  // → true (boolean)
parseConfigValue("[1,2,3]")               // → [1,2,3] (array)
parseConfigValue('{"key":"val"}')         // → {key: "val"} (object)
parseConfigValue("not-json")              // → "not-json" (string)
```

### Existing Modules

**No changes required for:**
- `homebridge` - Uses only primitives
- Any module without complex configuration needs

**Enhancement opportunity for:**
- `dns-external` - Add zone_records support (this design)
- Future modules with complex config needs

## Edge Cases & Error Handling

### Edge Case 1: Malformed JSON

**Input:**
```bash
conductor module config set dns-external zone_records '[{incomplete'
```

**Handling:**
```typescript
try {
  JSON.parse(value);
} catch (error) {
  throw new Error(`Invalid JSON for ${key}: ${error.message}\n\nExpected valid JSON array or object.`);
}
```

### Edge Case 2: Schema Violation

**Input:**
```json
[
  {"name": "www", "type": "INVALID_TYPE", "value": "1.2.3.4"}
]
```

**Handling:**
```typescript
const result = zodSchema.safeParse(parsedValue);
if (!result.success) {
  throw new Error(
    `Validation failed for zone_records:\n` +
    `  [0].type: must be one of [A, AAAA, CNAME, MX, TXT, NS]\n\n` +
    `Received: "INVALID_TYPE"`
  );
}
```

### Edge Case 3: File Not Found

**Input:**
```bash
conductor module config set dns-external zone_records @/nonexistent.json
```

**Handling:**
```typescript
if (!existsSync(filePath)) {
  throw new Error(
    `File not found: ${filePath}\n\n` +
    `When using @file syntax, the file must exist and be readable.`
  );
}
```

### Edge Case 4: Empty Array

**Input:**
```json
[]
```

**Handling:**
```json
// In schema
{
  "minItems": 1  // Reject empty arrays if inappropriate
}
```

```typescript
// Or allow if valid
if (Array.isArray(parsed) && parsed.length === 0) {
  console.warn(`Warning: Setting ${key} to empty array`);
}
```

### Edge Case 5: Large Files

**Input:**
```bash
conductor module config set dns-external zone_records @huge-10mb-file.json
```

**Handling:**
```typescript
const MAX_CONFIG_SIZE = 1024 * 1024; // 1MB

const stats = await stat(filePath);
if (stats.size > MAX_CONFIG_SIZE) {
  throw new Error(
    `File too large: ${filePath} (${stats.size} bytes)\n\n` +
    `Maximum config file size: ${MAX_CONFIG_SIZE} bytes (1MB)`
  );
}
```

## Testing Strategy

### Unit Tests

**Files to test:**
- `src/module/config.test.ts` - parseConfigValue, serializeConfigValue
- `src/cli/module.test.ts` - @file syntax, validation
- `src/ansible/inventory.test.ts` - Complex values in host_vars

**Coverage:**
- Arrays of primitives
- Arrays of objects
- Nested objects
- Mixed types
- Backwards compatibility with primitives

### Integration Tests

**New test suite:** `complex-variables-integration.test.ts`

**Test scenarios:**
1. Set complex value via JSON string
2. Set complex value via @file
3. Retrieve and verify complex value
4. Generate templates with complex values
5. Validate Ansible output contains correct YAML
6. Schema validation (valid and invalid cases)
7. Error messages are helpful

### Manual Testing Checklist

```bash
# 1. Create test zone records file
cat > /tmp/zone_records.json <<EOF
[
  {"name": "www", "type": "A", "value": "203.0.113.10"},
  {"name": "mail", "type": "A", "value": "192.0.2.20"},
  {"name": "@", "type": "MX", "value": "10 mail.example.com.", "priority": 10}
]
EOF

# 2. Import module
conductor module import modules/dns-external

# 3. Configure primitives (existing flow)
conductor module config set dns-external vps_ip "192.0.2.20"
conductor module config set dns-external primary_domain "example.com"

# 4. Configure complex value via file
conductor module config set dns-external zone_records @/tmp/zone_records.json

# 5. View configuration
conductor module config get dns-external zone_records
# Should show pretty-printed JSON

# 6. Generate templates
conductor module generate dns-external

# 7. Verify zone file
cat generated/ansible/roles/dns_authoritative/templates/zonefile
# Should contain:
# www             IN  A       203.0.113.10
# mail            IN  A       192.0.2.20
# @               IN  MX      10 mail.example.com.

# 8. Verify Ansible inventory
cat generated/ansible/inventory/host_vars/dns-ext.yml
# Should contain:
# zone_records:
#   - name: www
#     type: A
#     value: 203.0.113.10

# 9. Test schema validation (invalid type)
echo '[{"name":"test","type":"INVALID","value":"1.2.3.4"}]' | \
  conductor module config set dns-external zone_records -
# Should fail with clear error message

# 10. Deploy to verify Ansible works
cd generated/ansible
ansible-playbook -i inventory playbook.yml --check
```

## Security Considerations

### Input Validation

**Risk:** Malicious JSON could cause issues

**Mitigation:**
- JSON parsing is safe (no code execution)
- Schema validation limits structure
- File size limits prevent DoS
- No eval() or dynamic code execution

### File Path Traversal

**Risk:** `@../../../../etc/passwd` could read arbitrary files

**Mitigation:**
```typescript
const resolvedPath = resolve(filePath);
const allowedDir = resolve(process.cwd());

if (!resolvedPath.startsWith(allowedDir)) {
  throw new Error('File path must be within current directory');
}
```

### SQL Injection

**Risk:** Complex JSON stored in database

**Mitigation:**
- Already using parameterized queries (Drizzle ORM)
- JSON stored as TEXT, never executed as SQL
- No additional risk beyond current system

### Secrets in Complex Values

**Risk:** Accidentally storing secrets in complex values

**Mitigation:**
- Keep using separate `secrets` system for sensitive data
- Document: "Do not put secrets in zone_records or other config"
- Future: Add warning if config value looks like a secret (high entropy, base64)

## Performance Considerations

### Storage Overhead

**Current:** Each config is a row with key-value pair
**After:** Same, just value contains JSON string

**Impact:** Minimal. Zone records JSON (~1-5KB) vs primitives (~10 bytes) is negligible.

### Parsing Overhead

**Current:** Parse primitives with `JSON.parse()` fallback
**After:** Same, just returns complex objects for some keys

**Impact:** Negligible. JSON parsing is fast (microseconds for typical config).

### Memory Usage

**Concern:** Large arrays in memory

**Mitigation:**
- Configs loaded once during generation (not kept in memory)
- Typical use case: <100 zone records = <10KB
- If becomes issue: Add pagination/chunking for very large configs

## Future Enhancements

### Phase 1 Additions (Nice to Have)

1. **Interactive Edit Mode**
   ```bash
   conductor module config edit dns-external zone_records
   # Opens $EDITOR with current JSON, validates on save
   ```

2. **Array Operations**
   ```bash
   conductor module config array-add dns-external zone_records '{"name":"www",...}'
   conductor module config array-remove dns-external zone_records 2  # index
   conductor module config array-list dns-external zone_records
   ```

3. **JSON Path Queries**
   ```bash
   conductor module config get dns-external zone_records[0].name
   conductor module config set dns-external zone_records[0].value "1.2.3.4"
   ```

4. **Import from External Sources**
   ```bash
   # Import from existing zone file
   conductor module config import-zonefile dns-external @/var/lib/knot/zones/example.com.zone

   # Import from DNS query
   conductor module config import-dns dns-external example.com
   ```

### Future Module Use Cases

**Enabled by this design:**

1. **Firewall Rules** (array of objects)
   ```json
   [
     {"action": "allow", "protocol": "tcp", "port": 443, "source": "0.0.0.0/0"},
     {"action": "deny", "protocol": "tcp", "port": 22, "source": "0.0.0.0/0"}
   ]
   ```

2. **User Accounts** (array of objects)
   ```json
   [
     {"username": "alice", "uid": 1001, "groups": ["sudo", "docker"]},
     {"username": "bob", "uid": 1002, "groups": ["docker"]}
   ]
   ```

3. **Network Interfaces** (array of objects)
   ```json
   [
     {"name": "eth0", "ip": "192.168.1.10/24", "gateway": "192.168.1.1"},
     {"name": "eth1", "ip": "10.0.0.10/24", "gateway": "10.0.0.1"}
   ]
   ```

4. **Mount Points** (array of objects)
   ```json
   [
     {"device": "/dev/sdb1", "mount": "/data", "fstype": "ext4", "options": "defaults"},
     {"device": "nfs.example.com:/share", "mount": "/nfs", "fstype": "nfs", "options": "defaults"}
   ]
   ```

## Success Criteria

### Definition of Done

- [ ] Unit tests pass (parseConfigValue, serializeConfigValue, validation)
- [ ] Integration tests pass (end-to-end config → generation → output)
- [ ] CLI accepts `@file` syntax for complex values
- [ ] CLI validates complex values against JSON schemas
- [ ] CLI displays complex values in human-readable format
- [ ] `dns-external` module schema includes zone_records definition
- [ ] `dns-external` template generates zone file from zone_records
- [ ] Generated zone file is valid Knot DNS format
- [ ] Documentation updated (README, CLAUDE.md, design docs)
- [ ] Manual testing checklist passes
- [ ] No regressions in existing primitive config functionality
- [ ] Backwards compatibility verified (existing modules work unchanged)

### Acceptance Test

**The module is no longer "largely worthless" when:**

```bash
# User workflow (end-to-end)
cd conductor

# 1. Import module
./conductor module import modules/dns-external

# 2. Configure infrastructure (primitives)
./conductor module config set dns-external vps_ip "192.0.2.20"
./conductor module config set dns-external primary_domain "example.com"
./conductor module config set dns-external home_gateway_ip "203.0.113.10"

# 3. Configure zone records (complex - THE NEW CAPABILITY)
cat > /tmp/zone_records.json <<EOF
[
  {"name": "@", "type": "A", "value": "203.0.113.10"},
  {"name": "www", "type": "A", "value": "203.0.113.10"},
  {"name": "mail", "type": "A", "value": "192.0.2.20"},
  {"name": "@", "type": "MX", "value": "10 mail.example.com.", "priority": 10},
  {"name": "@", "type": "TXT", "value": "v=spf1 include:spf.mailjet.com ?all"}
]
EOF

./conductor module config set dns-external zone_records @/tmp/zone_records.json

# 4. Generate infrastructure code
./conductor module generate dns-external

# 5. Deploy (fully automated, no manual zone file editing)
cd generated/ansible
ansible-playbook -i inventory playbook.yml

# 6. Verify DNS works
dig @192.0.2.20 www.example.com
# ANSWER SECTION:
# www.example.com.  3600  IN  A  203.0.113.10

# SUCCESS: Module is now fully functional without manual intervention
```

## Related Documents

- [TECHNICAL_DESIGN_MODULE_LIFECYCLE.md](./TECHNICAL_DESIGN_MODULE_LIFECYCLE.md) - Module system architecture
- [TECHNICAL_DESIGN_ANSIBLE_GENERATION.md](./TECHNICAL_DESIGN_ANSIBLE_GENERATION.md) - Ansible generation patterns
- [MODULE_DEVELOPMENT_GUIDE.md](./MODULE_DEVELOPMENT_GUIDE.md) - Module authoring guide
- [GLOSSARY.md](./GLOSSARY.md) - Terminology definitions

## Appendix A: JSON Schema → Zod Conversion

**Helper function to convert JSON Schema to Zod:**

```typescript
import { z } from 'zod';

function jsonSchemaToZod(schema: any): z.ZodSchema {
  if (schema.type === 'string') {
    let zodString = z.string();
    if (schema.pattern) zodString = zodString.regex(new RegExp(schema.pattern));
    if (schema.enum) zodString = z.enum(schema.enum);
    if (schema.format === 'ipv4') zodString = zodString.ip({ version: 'v4' });
    return zodString;
  }

  if (schema.type === 'number' || schema.type === 'integer') {
    let zodNumber = z.number();
    if (schema.minimum !== undefined) zodNumber = zodNumber.min(schema.minimum);
    if (schema.maximum !== undefined) zodNumber = zodNumber.max(schema.maximum);
    if (schema.type === 'integer') zodNumber = zodNumber.int();
    return zodNumber;
  }

  if (schema.type === 'boolean') {
    return z.boolean();
  }

  if (schema.type === 'array') {
    let zodArray = z.array(jsonSchemaToZod(schema.items));
    if (schema.minItems !== undefined) zodArray = zodArray.min(schema.minItems);
    if (schema.maxItems !== undefined) zodArray = zodArray.max(schema.maxItems);
    return zodArray;
  }

  if (schema.type === 'object') {
    const shape: Record<string, z.ZodSchema> = {};
    const required = new Set(schema.required || []);

    for (const [key, propSchema] of Object.entries(schema.properties || {})) {
      const zodProp = jsonSchemaToZod(propSchema);
      shape[key] = required.has(key) ? zodProp : zodProp.optional();
    }

    let zodObject = z.object(shape);
    if (schema.additionalProperties === false) {
      zodObject = zodObject.strict();
    }
    return zodObject;
  }

  throw new Error(`Unsupported schema type: ${schema.type}`);
}
```

## Appendix B: Example Zone Records File

**File:** `examples/dns-external/zone_records.json`

```json
[
  {
    "name": "@",
    "type": "A",
    "value": "203.0.113.10",
    "ttl": 3600
  },
  {
    "name": "www",
    "type": "A",
    "value": "203.0.113.10",
    "ttl": 3600
  },
  {
    "name": "mail",
    "type": "A",
    "value": "192.0.2.20",
    "ttl": 3600
  },
  {
    "name": "@",
    "type": "MX",
    "value": "10 mail.example.com.",
    "priority": 10,
    "ttl": 3600
  },
  {
    "name": "@",
    "type": "TXT",
    "value": "v=spf1 include:spf.mailjet.com ?all",
    "ttl": 3600
  },
  {
    "name": "_dmarc",
    "type": "TXT",
    "value": "v=DMARC1; p=quarantine; rua=mailto:admin@example.com",
    "ttl": 3600
  },
  {
    "name": "admin",
    "type": "CNAME",
    "value": "www.example.com.",
    "ttl": 3600
  },
  {
    "name": "ns1",
    "type": "A",
    "value": "192.0.2.20",
    "ttl": 86400
  },
  {
    "name": "ns2",
    "type": "A",
    "value": "192.0.2.20",
    "ttl": 86400
  }
]
```
