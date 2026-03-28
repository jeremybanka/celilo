# Technical Design: Ansible Generation Strategy

**Status:** Design Approved
**Date:** 2026-03-06
**Phase:** Phase 0 Part 3 (dns-external)

## Problem Statement

Conductor needs to generate Ansible configurations that match the reference implementation structure. Currently, the homebridge module uses Conductor's variable resolution system (`$system:`, `$self:`, `$secret:`) to inject values directly into templates. This approach has limitations:

1. **Cannot handle arrays/objects** - Conductor's variable resolver only supports primitives
2. **Doesn't match reference implementation** - Reference uses Ansible's native systems (host_vars, group_vars, vault)
3. **Loses Ansible's capabilities** - Ansible's powerful Jinja2 templating and vault decryption are bypassed

## Design Decision

**Conductor's role**: Generate a complete Ansible project structure with inventory, host_vars, group_vars, and vault files. Let Ansible do variable resolution and vault decryption during playbook execution.

**NOT Conductor's role**: Resolve every variable and inject final values into templates.

## Architecture

### Generated Ansible Project Structure

```
/tmp/conductor/modules/<module-id>/generated/ansible/
├── inventory/
│   ├── hosts.ini               # Ansible inventory with host definitions
│   ├── group_vars/
│   │   └── all.yml             # Variables shared across all hosts
│   ├── host_vars/
│   │   └── <hostname>.yml      # Host-specific variables
│   └── secrets.yml             # Ansible Vault encrypted secrets
├── roles/
│   └── <role-name>/
│       ├── tasks/
│       │   └── main.yml        # Uses Ansible Jinja2: {{ variable_name }}
│       ├── templates/
│       │   └── config.j2       # Uses Ansible Jinja2: {{ variable_name }}
│       └── handlers/
│           └── main.yml
└── playbook.yml                # Main playbook referencing inventory
```

### Variable Resolution Flow

```
User Config (Conductor DB)
    ↓
System Config (Conductor DB)
    ↓
Secrets (Conductor DB, encrypted)
    ↓
[CONDUCTOR GENERATES]
    ↓
inventory/hosts.ini         # Host definitions
inventory/host_vars/        # Per-host variables (arrays, objects, primitives)
inventory/group_vars/       # Shared variables
inventory/secrets.yml       # Ansible Vault encrypted file
    ↓
[ANSIBLE RUNTIME]
    ↓
Ansible loads inventory
Ansible merges variables (group_vars + host_vars)
Ansible decrypts secrets.yml with vault password
Ansible renders templates with Jinja2
    ↓
Final deployed configuration
```

## Implementation Details

### 1. Inventory Generation

**File: `inventory/hosts.ini`**

Generated from module manifest and user configuration:

```ini
[dns_external]
dns-ext ansible_host={{ vps_ip }} ansible_user=root

[all:vars]
ansible_python_interpreter=/usr/bin/python3
```

**Generator:** `backend/src/ansible/inventory.ts`

```typescript
export interface InventoryHost {
  name: string;           // Host alias (e.g., 'dns-ext')
  ansible_host: string;   // IP or hostname
  ansible_user?: string;  // SSH user (default: root)
  groups: string[];       // Inventory groups
}

export function generateInventory(
  hosts: InventoryHost[],
  groupVars?: Record<string, string>
): string {
  // Generate INI format inventory
}
```

### 2. Host Variables Generation

**File: `inventory/host_vars/<hostname>.yml`**

Generated from module user configuration, supporting all YAML data types:

```yaml
---
# Host variables for dns-ext
primary_domain: example.net
vps_ip: 192.0.2.20
tunnel_type: wireguard
home_gateway_ip: 192.168.0.254

# Arrays supported!
zone_records:
  - name: "ns1"
    type: "A"
    value: "192.0.2.20"
  - name: "www"
    type: "A"
    value: "203.0.113.10"
  - name: "@"
    type: "MX"
    value: "10 mail.example.net."

# Nested objects supported!
wireguard_config:
  listen_port: 51821
  tunnel_ip: 10.255.254.2/30
  allowed_ips:
    - 10.255.254.1/32
    - 10.0.10.0/24
    - 10.0.20.0/24
```

**Generator:** `backend/src/ansible/host-vars.ts`

```typescript
export function generateHostVars(
  moduleId: string,
  hostname: string,
  config: Record<string, unknown>  // Supports primitives, arrays, objects
): string {
  // Convert config to YAML with proper typing
  return yaml.stringify(config);
}
```

### 3. Group Variables Generation

**File: `inventory/group_vars/all.yml`**

Generated from system configuration (shared across all modules):

```yaml
---
# System-wide variables available to all hosts
dns_primary: 192.168.0.1
dns_fallback: "8.8.8.8 1.1.1.1"
internal_gateway: 192.168.0.254
management_server_ip: 10.0.30.30

# Network CIDRs
networks:
  home: 192.168.0.0/24
  dmz: 10.0.10.0/24
  app: 10.0.20.0/24
  secure: 10.0.30.0/24
```

**Generator:** `backend/src/ansible/group-vars.ts`

```typescript
export function generateGroupVars(
  systemConfig: Record<string, unknown>
): string {
  // Convert system config to YAML
  return yaml.stringify(systemConfig);
}
```

### 4. Secrets Generation (Ansible Vault)

**File: `inventory/secrets.yml`**

Generated from Conductor secrets, encrypted with Ansible Vault:

```yaml
$ANSIBLE_VAULT;1.1;AES256
66386439653966636433623238613161613833373836303039613366663934646561356564633037
[... encrypted content ...]
```

**Decrypted content:**

```yaml
---
# Ansible Vault encrypted secrets
knot_ddns_tsig_secret: "base64-encoded-secret"
wireguard_vps_private_key: "wireguard-private-key"
wireguard_home_public_key: "wireguard-public-key"
```

**Generator:** Already exists in `backend/src/ansible/secrets.ts`

```typescript
export async function generateAnsibleSecrets(
  moduleId: string,
  outputPath: string,
  db: Database
): Promise<AnsibleSecretsResult>
```

### 4a. Complex Variables (Arrays and Objects)

Conductor's inventory generation fully supports complex variable types (arrays and objects) in addition to primitives (string, number, boolean).

#### Storage in Database

**Schema:** `module_configs` table uses dual-column approach

```sql
CREATE TABLE module_configs (
  id INTEGER PRIMARY KEY,
  module_id TEXT NOT NULL,
  key TEXT NOT NULL,
  value TEXT NOT NULL,           -- Primitives stored here
  value_json TEXT,                -- Complex types stored here (arrays/objects)
  created_at INTEGER,
  updated_at INTEGER
);
```

**Storage Rules:**
- **Primitives** (string, number, boolean): Stored in `value` column, `value_json` is NULL
- **Complex** (arrays, objects): Stored in `value_json` column as JSON, `value` is empty string

**Example Rows:**

| module_id | key | value | value_json |
|-----------|-----|-------|------------|
| dns-external | primary_domain | example.net | NULL |
| dns-external | vps_ip | 192.0.2.20 | NULL |
| dns-external | zone_records | | `[{"name":"www","type":"A","value":"203.0.113.10"}]` |

#### Configuration via CLI

**Setting complex variables** using @file syntax:

```bash
# Create zone records file
cat > zone-records.json <<EOF
[
  {"name": "www", "type": "A", "value": "203.0.113.10"},
  {"name": "mail", "type": "A", "value": "192.0.2.20"},
  {"name": "@", "type": "MX", "value": "mail.example.com", "priority": 10}
]
EOF

# Configure module (automatically validates against schema)
conductor module config set dns-external zone_records '@zone-records.json'
```

**Inline JSON also supported:**

```bash
conductor module config set dns-external zone_records '[{"name":"api","type":"A","value":"10.0.0.1"}]'
```

#### Generation in host_vars

**Backend:** `src/ansible/inventory.ts` - `buildHostVars()` function

```typescript
export function buildHostVars(
  moduleId: string,
  db: Database,
): Record<string, unknown> {
  const orm = drizzle(db);
  const configs = orm
    .select()
    .from(moduleConfigs)
    .where(eq(moduleConfigs.moduleId, moduleId))
    .all();

  const vars: Record<string, unknown> = {};

  for (const config of configs) {
    // Parse value from correct column
    let parsedValue: unknown;
    if (config.valueJson) {
      // Complex type stored in valueJson
      parsedValue = JSON.parse(config.valueJson);
    } else {
      // Primitive type stored in value
      parsedValue = parseConfigValue(config.value);
    }

    // Store with underscore naming (Ansible convention)
    const key = config.key.replace(/\./g, '_');
    vars[key] = parsedValue;
  }

  return sortObjectKeys(vars);
}
```

**Generated YAML in `inventory/host_vars/dns-ext.yml`:**

```yaml
---
# Host-specific variables for dns-ext
primary_domain: example.net
vps_ip: 192.0.2.20

# Complex type: array of objects
zone_records:
  - name: www
    type: A
    value: 203.0.113.10
    ttl: 300
  - name: mail
    type: A
    value: 192.0.2.20
    ttl: 300
  - name: "@"
    type: MX
    value: mail.example.com
    priority: 10
    ttl: 300
```

#### Usage in Ansible Templates

**Template file:** `ansible/roles/dns_authoritative/templates/zonefile.j2`

```jinja
; Zone file for {{ primary_domain }}
$TTL 300
@       IN      SOA     ns1.{{ primary_domain }}. admin.{{ primary_domain }}. (
                        {{ ansible_date_time.epoch }}
                        3600
                        1800
                        604800
                        300 )

; Name servers
@       IN      NS      ns1.{{ primary_domain }}.

; Iterate over zone_records array
{% for record in zone_records %}
{% if record.type == 'MX' %}
{{ record.name }}       IN      {{ record.type }}       {{ record.priority | default(10) }} {{ record.value }}
{% else %}
{{ record.name }}       IN      {{ record.type }}       {{ record.value }}
{% endif %}
{% endfor %}
```

**Ansible renders this at runtime** (not Conductor generation time):

```dns
; Zone file for example.net
$TTL 300
@       IN      SOA     ns1.example.net. admin.example.net. (
                        1678901234
                        3600
                        1800
                        604800
                        300 )

; Name servers
@       IN      NS      ns1.example.net.

; Iterate over zone_records array
www             IN      A               203.0.113.10
mail            IN      A               192.0.2.20
@               IN      MX              10 mail.example.com
```

#### Key Insights

1. **Complex variables flow naturally through the system:**
   - Config → Database (value_json column)
   - Database → Inventory (host_vars YAML)
   - Inventory → Ansible variables
   - Ansible templates → Final output

2. **Ansible's Jinja2 engine handles all complexity:**
   - Conductor just generates YAML structure
   - Ansible loops, filters, conditionals work seamlessly
   - No special handling needed in Conductor

3. **Type preservation:**
   - Arrays remain arrays
   - Objects remain objects
   - Nested structures preserved
   - YAML serialization is lossless

4. **Validation at boundaries:**
   - JSON Schema validates structure when user sets config
   - YAML generation preserves types
   - Ansible runtime errors if template uses wrong paths

### 5. Template Files (No Conductor Variables)

**Before (homebridge - INCORRECT):**

```yaml
# tasks/main.yml.tpl
- name: Configure DNS
  ansible.builtin.copy:
    content: |
      [Resolve]
      DNS=$system:dns.primary          # ❌ Conductor variable
      FallbackDNS=$system:dns.fallback # ❌ Conductor variable
```

**After (dns-external - CORRECT):**

```yaml
# tasks/main.yml
- name: Configure DNS
  ansible.builtin.copy:
    content: |
      [Resolve]
      DNS={{ dns_primary }}          # ✅ Ansible Jinja2 variable
      FallbackDNS={{ dns_fallback }} # ✅ Ansible Jinja2 variable
```

**Template:** `templates/zonefile.j2`

```jinja2
$ORIGIN {{ primary_domain }}.
$TTL 300

@   IN SOA ns1.{{ primary_domain }}. hostmaster.{{ primary_domain }}. (
        {{ ansible_facts['date_time']['epoch'] }}
        3600 600 1209600 300 )

@   IN NS  ns1.{{ primary_domain }}.

{% for r in zone_records %}
{{ r.name }}  IN {{ r.type }}  {{ r.value }}
{% endfor %}
```

**Key Change:** No `.tpl` extension needed. Files are pure Ansible, not Conductor templates.

## Migration Strategy

### Phase 0 Part 3: dns-external Module

1. **Update manifest.yml**
   - Remove `.tpl` extensions from resource declarations
   - Variables marked as going to host_vars (not resolved by Conductor)

2. **Update generator code**
   - Generate `inventory/hosts.ini`
   - Generate `inventory/host_vars/<hostname>.yml` with arrays/objects
   - Generate `inventory/group_vars/all.yml` with system config
   - Generate `inventory/secrets.yml` (already works)

3. **Update templates**
   - Remove Conductor variable syntax (`$self:`, `$system:`, `$secret:`)
   - Use Ansible Jinja2 syntax (`{{ variable_name }}`)
   - No template extension needed (files are not Conductor templates)

4. **Update tests**
   - Golden files include inventory structure
   - Test validates Ansible inventory parsing
   - Test validates variable availability

### Backwards Compatibility: homebridge Module

**Option A: Migrate homebridge to new approach**
- Update homebridge templates to use Ansible variables
- Regenerate golden files
- Update integration tests

**Option B: Support both approaches temporarily**
- Files with `.tpl` extension → Conductor resolution
- Files without `.tpl` → Pass-through to Ansible
- Deprecate `.tpl` approach in Phase 1

**Decision:** Choose Option A for consistency. All modules should work the same way.

## Variable Type Support Matrix

| Type | Conductor Resolution | Ansible host_vars | Example |
|------|---------------------|-------------------|---------|
| String | ✅ (legacy) | ✅ (preferred) | `"value"` |
| Number | ✅ (legacy) | ✅ (preferred) | `42` |
| Boolean | ✅ (legacy) | ✅ (preferred) | `true` |
| Array | ❌ | ✅ | `[1, 2, 3]` |
| Object | ❌ | ✅ | `{key: value}` |
| Nested | ❌ | ✅ | `{a: {b: [1,2]}}` |

## File Extension Conventions

| Extension | Purpose | Variable Resolution |
|-----------|---------|-------------------|
| `.tpl` | Conductor template (legacy) | Conductor resolves `$self:`, `$system:`, `$secret:` |
| `.yml`, `.yaml` | Pure Ansible file | Ansible resolves `{{ variable }}` |
| `.j2` | Ansible Jinja2 template | Ansible resolves `{{ variable }}` |
| `.tf` | Terraform file | Terraform resolves variables |

**Going forward:** Avoid `.tpl` extension. Let tool-native systems handle variables.

## Benefits of This Approach

1. **Arrays and Objects** - Full YAML support in host_vars
2. **Matches Reference Implementation** - Generated structure identical to manual Ansible projects
3. **Ansible Best Practices** - Uses Ansible's native systems as intended
4. **Debugging** - Users can inspect inventory/host_vars easily
5. **Flexibility** - Users can manually edit generated vars files
6. **Tool Mastery** - Each tool (Conductor, Ansible, Terraform) does what it's best at

## Definition of Done

For dns-external module to be complete:

- [ ] Generate `inventory/hosts.ini` with host definitions
- [ ] Generate `inventory/host_vars/<hostname>.yml` with module config (including arrays)
- [ ] Generate `inventory/group_vars/all.yml` with system config
- [ ] Generate `inventory/secrets.yml` encrypted with Ansible Vault
- [ ] Templates use Ansible Jinja2 syntax (`{{ var }}`), not Conductor syntax (`$self:var`)
- [ ] Golden files match reference implementation structure
- [ ] Integration tests validate generated inventory structure
- [ ] Comparison to reference implementation shows semantic equivalence

## Implementation Tasks

### Code Changes Required

1. **New Module:** `backend/src/ansible/inventory.ts`
   - `generateInventory()` - Create hosts.ini
   - `generateHostVars()` - Create host_vars YAML (with array support)
   - `generateGroupVars()` - Create group_vars YAML

2. **Update:** `backend/src/templates/generator.ts`
   - Detect file type (Conductor template vs Ansible file)
   - For Ansible files: copy as-is, no variable resolution
   - Generate inventory files alongside playbook

3. **Update:** `backend/src/cli/module-commands.ts`
   - `generate` command outputs inventory structure
   - Display generated inventory files in output summary

4. **Update:** Module Templates
   - Remove `.tpl` extensions where not needed
   - Change `$self:var` → `{{ var }}`
   - Change `$system:var` → `{{ var }}`
   - Change `$secret:var` → `{{ var }}`

### Testing Updates

1. **Golden Files:** Add inventory directory structure
2. **Value Extraction:** Validate YAML parsing of host_vars
3. **Integration Tests:** Verify Ansible can parse generated inventory

## Future Enhancements

### Phase 1: Dynamic Inventory Script

Generate Python dynamic inventory script for advanced scenarios:

```python
#!/usr/bin/env python3
# inventory/conductor_inventory.py
# Queries Conductor API for real-time host information
```

### Phase 2: Ansible Tower/AWX Integration

Export inventory in format compatible with Ansible Tower/AWX.

## Related Documents

- [ANSIBLE_DEPENDENCIES.md](./ANSIBLE_DEPENDENCIES.md) - Ansible collection dependency management and version conflict resolution

- [INTEGRATION_TESTS.md](../conductor/backend/INTEGRATION_TESTS.md)
- [TECHNICAL_DESIGN_MODULE_LIFECYCLE.md](./TECHNICAL_DESIGN_MODULE_LIFECYCLE.md)
- [Ansible Inventory Documentation](https://docs.ansible.com/ansible/latest/user_guide/intro_inventory.html)
- [Ansible Variables Documentation](https://docs.ansible.com/ansible/latest/user_guide/playbooks_variables.html)

## Approval

This design aligns with Conductor's philosophy: orchestrate infrastructure tools, don't replace them.

**Approved:** 2026-03-06
