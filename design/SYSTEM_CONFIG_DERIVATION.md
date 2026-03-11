# System Configuration Derivation

**Status**: 🚧 Draft - Ready for review
**Date**: 2026-03-11
**Related**:
- [TEMPLATE_VARIABLE_HOOKS.md](./TEMPLATE_VARIABLE_HOOKS.md) - Plugin variable derivation
- [SYSTEM_INIT_COMMAND.md](./SYSTEM_INIT_COMMAND.md) - Depends on this design
- `conductor/schemas/system_config.yml` - System config schema (YAML format)

## Problem Statement

System configuration has redundant and derived values that users shouldn't have to enter manually.

**Example: Network Zone Configuration**

Currently, users must enter ALL of these for each network zone:
```yaml
network.dmz.subnet: "10.0.10.0/24"
network.dmz.gateway: "10.0.10.1"      # Computable from subnet!
network.dmz.vlan: 10
network.dmz.bridge: "vmbr0"
```

**This is painful:**
- User must manually compute first IP for gateway
- Error-prone (typos, wrong IP calculation)
- 4 config keys when 1 could drive the rest

**What we want:**

User enters ONE value:
```yaml
network.dmz.subnet: "10.0.10.0/24"
```

System automatically derives:
```yaml
network.dmz.gateway: "10.0.10.1"      # First usable IP
```

Other values come from schema defaults:
```yaml
network.dmz.vlan: 10                  # Schema default
network.dmz.bridge: "vmbr0"           # Schema default
```

## Design Principle

**Parallel to Plugin Derivation**: System config should use the SAME derivation concepts as plugin variables (see `TEMPLATE_VARIABLE_HOOKS.md`):

- **Declarative**: Derivation rules in schema, not code
- **Dependency-aware**: Derived values update when base values change
- **User override**: User can explicitly set derived values if needed
- **Validation**: Schema validates both base and derived values

## Proposed Solution

### 1. YAML-Based Schema Format

Replace `system_config.json` with `system_config.yml` that includes derivation metadata.

**File**: `conductor/schemas/system_config.yml`

```yaml
# System Configuration Schema (YAML)
# Defines all system config keys with types, validation, defaults, and derivation rules

properties:
  # Network Zones - DMZ (Public-facing services)
  network.dmz.subnet:
    type: string
    pattern: '^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}/\d{1,2}$'
    default: "10.0.10.0/24"
    description: "DMZ subnet CIDR"
    base_value: true
    derives:
      - network.dmz.gateway

  network.dmz.gateway:
    type: string
    pattern: '^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$'
    description: "DMZ gateway IP (first usable IP in subnet)"
    derived_from:
      source: network.dmz.subnet
      function: first_usable_ip

  network.dmz.vlan:
    type: integer
    minimum: 1
    maximum: 4094
    default: 10
    description: "VLAN tag for DMZ zone"

  network.dmz.bridge:
    type: string
    default: "vmbr0"
    description: "Proxmox bridge interface for DMZ zone"

  # Network Zones - App (Internal application services)
  network.app.subnet:
    type: string
    pattern: '^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}/\d{1,2}$'
    default: "10.0.20.0/24"
    description: "App subnet CIDR"
    base_value: true
    derives:
      - network.app.gateway

  network.app.gateway:
    type: string
    pattern: '^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$'
    description: "App gateway IP (first usable IP in subnet)"
    derived_from:
      source: network.app.subnet
      function: first_usable_ip

  network.app.vlan:
    type: integer
    minimum: 1
    maximum: 4094
    default: 20
    description: "VLAN tag for app zone"

  network.app.bridge:
    type: string
    default: "vmbr0"
    description: "Proxmox bridge interface for app zone"

  # Network Zones - Secure (Databases, authentication)
  network.secure.subnet:
    type: string
    pattern: '^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}/\d{1,2}$'
    default: "10.0.30.0/24"
    description: "Secure subnet CIDR"
    base_value: true
    derives:
      - network.secure.gateway

  network.secure.gateway:
    type: string
    pattern: '^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$'
    description: "Secure gateway IP (first usable IP in subnet)"
    derived_from:
      source: network.secure.subnet
      function: first_usable_ip

  network.secure.vlan:
    type: integer
    minimum: 1
    maximum: 4094
    default: 30
    description: "VLAN tag for secure zone"

  network.secure.bridge:
    type: string
    default: "vmbr0"
    description: "Proxmox bridge interface for secure zone"

  # Network Zones - Internal (Home devices, trusted)
  network.internal.subnet:
    type: string
    pattern: '^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}/\d{1,2}$'
    default: "192.168.0.0/24"
    description: "Internal subnet CIDR"
    base_value: true
    derives:
      - network.internal.gateway

  network.internal.gateway:
    type: string
    pattern: '^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$'
    description: "Internal gateway IP (first usable IP in subnet)"
    derived_from:
      source: network.internal.subnet
      function: first_usable_ip

  network.internal.vlan:
    type: integer
    minimum: 1
    maximum: 4094
    default: 192
    description: "VLAN tag for internal zone"

  network.internal.bridge:
    type: string
    default: "vmbr1"
    description: "Proxmox bridge interface for internal zone (separate bridge for isolation)"

  # Proxmox Configuration
  proxmox.api_url:
    type: string
    pattern: '^https?://'
    default: "https://proxmox.local:8006/api2/json"
    description: "Proxmox API URL"

  proxmox.default_target_node:
    type: string
    default: "pve"
    description: "Default Proxmox node for VM/LXC deployment"

  proxmox.lxc_template:
    type: string
    default: "local:vztmpl/ubuntu-22.04-standard_22.04-1_amd64.tar.zst"
    description: "Default LXC template"

  # System Settings
  primary_domain:
    type: string
    pattern: '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$'
    default: "homelab.local"
    description: "Primary domain name for the system"

  admin.email:
    type: string
    format: email
    default: "admin@homelab.local"
    description: "System administrator email address"

  dns.primary:
    type: string
    pattern: '^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$'
    default: "1.1.1.1"
    description: "Primary DNS server IP address"

  dns.fallback:
    type: string
    default: "8.8.8.8 8.8.4.4"
    description: "Fallback DNS servers (space-separated IP addresses)"

  ssh.public_key:
    type: string
    description: "SSH public key for container access"
    # No default - auto-detected or prompted

  vm.defaults.storage:
    type: string
    default: "local-lvm"
    description: "Default Proxmox storage backend for VM rootfs"
```

**Schema Field Reference:**

- `type` - Data type (string, integer, boolean, array, object)
- `pattern` - Regex validation for strings
- `minimum`/`maximum` - Range validation for integers
- `default` - Default value (used if not provided)
- `description` - Human-readable description
- `base_value: true` - This is a user-entered base value that drives derivations
- `derives: [...]` - List of keys that derive from this base value
- `derived_from` - How this value is computed:
  - `source` - Key to derive from
  - `function` - Derivation function name

### 2. Simplified Derivation - Gateway Only

After simplification, we only need ONE derivation function:

**File**: `src/services/system-config-derivation.ts`

```typescript
/**
 * Derivation function type
 * Takes source value, returns derived value
 */
type DerivationFunction = (source: string) => string | number;

/**
 * Registry of available derivation functions
 */
const DERIVATION_FUNCTIONS: Record<string, DerivationFunction> = {
  /**
   * Extract first usable IP from CIDR
   * Example: first_usable_ip("10.0.10.0/24") → "10.0.10.1"
   */
  first_usable_ip: (source: string): string => {
    const [network, bits] = source.split('/');
    const octets = network.split('.').map(Number);

    // First usable IP is network address + 1
    // For /24: 10.0.10.0 → 10.0.10.1
    octets[3] += 1;

    return octets.join('.');
  },
};

/**
 * Resolve a derived value using schema definition
 */
export function resolveDerivedValue(
  key: string,
  schema: SystemConfigProperty,
  currentConfig: Record<string, string>
): string | number {
  const derivation = schema.derived_from;

  if (!derivation) {
    throw new Error(`No derivation defined for ${key}`);
  }

  const { source, function: funcName } = derivation;

  // Get derivation function
  const func = DERIVATION_FUNCTIONS[funcName];
  if (!func) {
    throw new Error(`Unknown derivation function: ${funcName}`);
  }

  // Get source value
  const sourceValue = currentConfig[source];
  if (!sourceValue) {
    throw new Error(`Source value not found: ${source} (required by ${key})`);
  }

  // Apply derivation
  return func(sourceValue);
}

/**
 * Apply all derivations for a given base key
 *
 * When user sets a base value (e.g., network.dmz.subnet), compute all derived values
 */
export async function applyDerivations(
  baseKey: string,
  baseValue: string,
  db: Database
): Promise<void> {
  // Load schema
  const schema = await loadSystemConfigSchema();
  const baseProperty = schema.properties[baseKey];

  if (!baseProperty?.base_value || !baseProperty.derives) {
    // Not a base value, nothing to derive
    return;
  }

  // Get all keys that derive from this base
  const derivedKeys = baseProperty.derives;

  // Build current config map (needed for derivation context)
  const currentConfig = await getAllSystemConfig(db);
  currentConfig[baseKey] = baseValue; // Include new base value

  // Compute and store each derived value
  for (const derivedKey of derivedKeys) {
    const derivedProperty = schema.properties[derivedKey];

    if (!derivedProperty) {
      throw new Error(`Schema missing for derived key: ${derivedKey}`);
    }

    try {
      const derivedValue = resolveDerivedValue(
        derivedKey,
        derivedProperty,
        currentConfig
      );

      // Store derived value in database
      await setSystemConfig(derivedKey, String(derivedValue), db);

      // Update context for next derivation
      currentConfig[derivedKey] = String(derivedValue);
    } catch (error) {
      console.error(`Failed to derive ${derivedKey}:`, error);
      throw error;
    }
  }
}
```

### 3. Schema Validation (Custom YAML Validator)

Since we're not using JSON Schema, we need our own validator.

**File**: `src/services/system-config-validator.ts`

```typescript
import type { SystemConfigSchema, SystemConfigProperty } from './system-config-schema-types';

/**
 * Validate value against property schema
 */
export function validateValue(
  key: string,
  value: string,
  property: SystemConfigProperty
): { valid: boolean; error?: string } {
  // Type validation
  if (property.type === 'integer') {
    const num = Number.parseInt(value, 10);
    if (Number.isNaN(num)) {
      return { valid: false, error: `${key} must be an integer` };
    }

    if (property.minimum !== undefined && num < property.minimum) {
      return { valid: false, error: `${key} must be >= ${property.minimum}` };
    }

    if (property.maximum !== undefined && num > property.maximum) {
      return { valid: false, error: `${key} must be <= ${property.maximum}` };
    }
  }

  if (property.type === 'string' && property.pattern) {
    const regex = new RegExp(property.pattern);
    if (!regex.test(value)) {
      return { valid: false, error: `${key} does not match required pattern: ${property.pattern}` };
    }
  }

  // Email format validation (simple)
  if (property.format === 'email') {
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(value)) {
      return { valid: false, error: `${key} must be a valid email address` };
    }
  }

  return { valid: true };
}

/**
 * Validate system config key exists in schema
 */
export function validateKey(
  key: string,
  schema: SystemConfigSchema
): { valid: boolean; error?: string } {
  if (!schema.properties[key]) {
    const validKeys = Object.keys(schema.properties).sort();
    return {
      valid: false,
      error: `Invalid system config key '${key}'.\n\nValid keys:\n  ${validKeys.join('\n  ')}`,
    };
  }

  return { valid: true };
}
```

### 4. Integration Points

**When to apply derivation:**

#### 4.1. System Init (`system init` command)

```typescript
// src/cli/commands/system-init.ts
async function initializeSystemConfig(
  baseConfig: Record<string, string>,
  db: Database
): Promise<void> {
  // Store base values and derive dependent values
  for (const [key, value] of Object.entries(baseConfig)) {
    await setSystemConfig(key, value, db);
    await applyDerivations(key, value, db);
  }
}
```

#### 4.2. System Config Set (`system config set` command)

```typescript
// src/cli/commands/system-config.ts (MODIFY EXISTING)
export async function handleSystemConfigSet(args: string[]): Promise<CommandResult> {
  const key = getArg(args, 0);
  const value = getArg(args, 1);

  // Load schema
  const schema = await loadSystemConfigSchema();

  // Validate key exists
  const keyValidation = validateKey(key, schema);
  if (!keyValidation.valid) {
    return { success: false, error: keyValidation.error };
  }

  // Validate value
  const valueValidation = validateValue(key, value, schema.properties[key]);
  if (!valueValidation.valid) {
    return { success: false, error: valueValidation.error };
  }

  const db = getDb();

  // Store value
  await setSystemConfig(key, value, db);

  // Apply derivations if this is a base value
  await applyDerivations(key, value, db);

  return {
    success: true,
    message: `Set system config: ${key} = ${value}`,
  };
}
```

#### 4.3. Manual Override

Users can still manually set derived values:

```bash
# Set base (triggers derivation)
conductor system config set network.dmz.subnet "10.0.10.0/24"
# Derives: network.dmz.gateway = "10.0.10.1"

# Override derived value manually
conductor system config set network.dmz.gateway "10.0.10.254"
# This DOES NOT re-derive - user override takes precedence
```

**Detection**: Check if key is marked as derived in schema. If user explicitly sets it, treat as override (don't re-derive).

## Derivation Flow

```
┌─────────────────────────────────────────────────┐
│ User: conductor system config set              │
│       network.dmz.subnet "10.0.10.0/24"        │
└─────────────────┬───────────────────────────────┘
                  │
                  ▼
          ┌───────────────┐
          │  Load YAML    │
          │  schema       │
          └───────┬───────┘
                  │
                  ▼
          ┌───────────────┐
          │  Validate key │
          │  exists       │
          └───────┬───────┘
                  │
                  ▼
          ┌───────────────┐
          │  Validate     │
          │  value type   │
          │  and pattern  │
          └───────┬───────┘
                  │
                  ▼
          ┌───────────────┐
          │  Store in DB  │
          └───────┬───────┘
                  │
                  ▼
    ┌─────────────────────────────┐
    │  Check schema:              │
    │  Does this key have         │
    │  base_value: true?          │
    └─────────────┬───────────────┘
                  │ YES
                  ▼
    ┌─────────────────────────────┐
    │  For each derived key:      │
    │  - network.dmz.gateway      │
    └─────────────┬───────────────┘
                  │
                  ▼
    ┌─────────────────────────────┐
    │  Apply derivation function: │
    │  first_usable_ip()          │
    │  → "10.0.10.1"              │
    └─────────────┬───────────────┘
                  │
                  ▼
    ┌─────────────────────────────┐
    │  Store derived value in DB  │
    └─────────────┬───────────────┘
                  │
                  ▼
    ┌─────────────────────────────┐
    │  Return success             │
    │  "Set network.dmz.subnet    │
    │   and derived gateway"      │
    └─────────────────────────────┘
```

## Dependency Management

### Simple Dependency Model

With only gateway derivation, dependencies are simple:
- Base values are user-entered (no dependencies)
- Gateway derives from subnet (one-way)
- No derived-from-derived cases

**Example dependencies:**
```
network.dmz.subnet (base)
  └─→ network.dmz.gateway (derives from subnet)

network.app.subnet (base)
  └─→ network.app.gateway (derives from subnet)

network.secure.subnet (base)
  └─→ network.secure.gateway (derives from subnet)

network.internal.subnet (base)
  └─→ network.internal.gateway (derives from subnet)
```

### Re-derivation on Base Change

When base value changes, re-derive ALL dependent values:

```bash
# Initial setup
conductor system config set network.dmz.subnet "10.0.10.0/24"
# Derives: gateway=10.0.10.1

# Change base
conductor system config set network.dmz.subnet "10.0.20.0/24"
# Re-derives: gateway=10.0.20.1 (overwrites previous value)
```

**User override behavior:**
- If user manually set gateway, changing subnet re-derives anyway
- User must re-apply manual override after changing base
- Future enhancement: Track overrides and preserve them

## Testing Strategy

### Unit Tests

**File**: `src/services/system-config-derivation.test.ts`

```typescript
describe('Derivation Functions', () => {
  test('first_usable_ip extracts gateway from CIDR', () => {
    expect(DERIVATION_FUNCTIONS.first_usable_ip('10.0.10.0/24')).toBe('10.0.10.1');
    expect(DERIVATION_FUNCTIONS.first_usable_ip('192.168.1.0/24')).toBe('192.168.1.1');
    expect(DERIVATION_FUNCTIONS.first_usable_ip('10.0.20.0/24')).toBe('10.0.20.1');
  });
});

describe('resolveDerivedValue', () => {
  test('resolves first_usable_ip derivation', () => {
    const schema = {
      derived_from: {
        source: 'network.dmz.subnet',
        function: 'first_usable_ip',
      },
    };
    const config = { 'network.dmz.subnet': '10.0.10.0/24' };

    const result = resolveDerivedValue('network.dmz.gateway', schema, config);
    expect(result).toBe('10.0.10.1');
  });

  test('throws error if source value missing', () => {
    const schema = {
      derived_from: {
        source: 'network.dmz.subnet',
        function: 'first_usable_ip',
      },
    };
    const config = {}; // Missing source

    expect(() => resolveDerivedValue('network.dmz.gateway', schema, config)).toThrow(
      'Source value not found: network.dmz.subnet'
    );
  });
});

describe('applyDerivations', () => {
  test('derives gateway from subnet', async () => {
    const db = getTestDb();

    await applyDerivations('network.dmz.subnet', '10.0.10.0/24', db);

    const gateway = await getSystemConfig('network.dmz.gateway', db);
    expect(gateway).toBe('10.0.10.1');
  });
});
```

**File**: `src/services/system-config-validator.test.ts`

```typescript
describe('validateValue', () => {
  test('validates integer type', () => {
    const property = { type: 'integer', minimum: 1, maximum: 4094 };

    expect(validateValue('network.dmz.vlan', '10', property).valid).toBe(true);
    expect(validateValue('network.dmz.vlan', 'abc', property).valid).toBe(false);
    expect(validateValue('network.dmz.vlan', '0', property).valid).toBe(false);
    expect(validateValue('network.dmz.vlan', '5000', property).valid).toBe(false);
  });

  test('validates string pattern', () => {
    const property = { type: 'string', pattern: '^\\d{1,3}\\.\\d{1,3}\\.\\d{1,3}\\.\\d{1,3}$' };

    expect(validateValue('dns.primary', '1.1.1.1', property).valid).toBe(true);
    expect(validateValue('dns.primary', '192.168.0.1', property).valid).toBe(true);
    expect(validateValue('dns.primary', 'invalid', property).valid).toBe(false);
  });

  test('validates email format', () => {
    const property = { type: 'string', format: 'email' };

    expect(validateValue('admin.email', 'admin@example.com', property).valid).toBe(true);
    expect(validateValue('admin.email', 'not-an-email', property).valid).toBe(false);
  });
});
```

### Integration Tests

**File**: `test-integration/system-config/derivation.test.ts`

```typescript
describe('System Config Derivation Integration', () => {
  test('setting subnet derives gateway', async () => {
    const db = getTestDb();

    await runCli(['system', 'config', 'set', 'network.dmz.subnet', '10.0.10.0/24'], db);

    // Verify base value
    const subnet = await getSystemConfig('network.dmz.subnet', db);
    expect(subnet).toBe('10.0.10.0/24');

    // Verify derived value
    const gateway = await getSystemConfig('network.dmz.gateway', db);
    expect(gateway).toBe('10.0.10.1');
  });

  test('changing subnet re-derives gateway', async () => {
    const db = getTestDb();

    // Initial setup
    await runCli(['system', 'config', 'set', 'network.dmz.subnet', '10.0.10.0/24'], db);
    expect(await getSystemConfig('network.dmz.gateway', db)).toBe('10.0.10.1');

    // Change subnet
    await runCli(['system', 'config', 'set', 'network.dmz.subnet', '10.0.20.0/24'], db);
    expect(await getSystemConfig('network.dmz.gateway', db)).toBe('10.0.20.1');
  });

  test('all network zones derive correctly', async () => {
    const db = getTestDb();

    await runCli(['system', 'config', 'set', 'network.dmz.subnet', '10.0.10.0/24'], db);
    await runCli(['system', 'config', 'set', 'network.app.subnet', '10.0.20.0/24'], db);
    await runCli(['system', 'config', 'set', 'network.secure.subnet', '10.0.30.0/24'], db);
    await runCli(['system', 'config', 'set', 'network.internal.subnet', '192.168.0.0/24'], db);

    expect(await getSystemConfig('network.dmz.gateway', db)).toBe('10.0.10.1');
    expect(await getSystemConfig('network.app.gateway', db)).toBe('10.0.20.1');
    expect(await getSystemConfig('network.secure.gateway', db)).toBe('10.0.30.1');
    expect(await getSystemConfig('network.internal.gateway', db)).toBe('192.168.0.1');
  });

  test('manual override of derived value works', async () => {
    const db = getTestDb();

    // Set subnet (derives gateway)
    await runCli(['system', 'config', 'set', 'network.dmz.subnet', '10.0.10.0/24'], db);
    expect(await getSystemConfig('network.dmz.gateway', db)).toBe('10.0.10.1');

    // Manual override
    await runCli(['system', 'config', 'set', 'network.dmz.gateway', '10.0.10.254'], db);
    expect(await getSystemConfig('network.dmz.gateway', db)).toBe('10.0.10.254');
  });
});
```

## Implementation Checklist

### Phase 1: Schema Migration
- [ ] Create `conductor/schemas/system_config.yml` with all properties
- [ ] Add `base_value`, `derives`, `derived_from` metadata for network zones
- [ ] Add `default` values for all properties
- [ ] Define types, patterns, validation rules
- [ ] Remove old `system_config.json`

### Phase 2: Core Derivation
- [ ] Create `src/services/system-config-derivation.ts`
- [ ] Implement `first_usable_ip()` function
- [ ] Implement `resolveDerivedValue()`
- [ ] Implement `applyDerivations()`
- [ ] Unit tests for derivation logic

### Phase 3: Schema Validation
- [ ] Create `src/services/system-config-validator.ts`
- [ ] Implement `validateValue()` for types, patterns, ranges
- [ ] Implement `validateKey()` for key existence
- [ ] Unit tests for validation

### Phase 4: Integration
- [ ] Create YAML schema loader (`loadSystemConfigSchema()`)
- [ ] Modify `handleSystemConfigSet()` to use new validator and derivation
- [ ] Integration tests for end-to-end workflow
- [ ] Update existing code that references old JSON schema

### Phase 5: System Init Integration
- [ ] Update `system init` command to use schema defaults
- [ ] Apply derivations during initialization
- [ ] Test complete workflow

## Success Criteria

- [ ] YAML schema defines all system config properties
- [ ] User sets subnet, system derives gateway automatically
- [ ] Works for all 4 network zones (dmz, app, secure, internal)
- [ ] Changing subnet re-derives gateway
- [ ] Manual override possible (user can explicitly set gateway)
- [ ] Schema validation catches invalid values
- [ ] All unit tests pass (derivation + validation)
- [ ] All integration tests pass (end-to-end workflow)
- [ ] No references to old JSON schema remain

## Open Questions

1. **User override tracking:** Should we track which derived values were manually overridden?
   - **Decision:** Not for Phase 0 - always re-derive when base changes
   - Future: Add override tracking to preserve manual changes

2. **Validation order:** Should we validate derived values against schema?
   - **Decision:** YES - derived values must pass schema validation
   - Catches bugs in derivation functions

3. **Error recovery:** What if derivation fails partway through?
   - **Decision:** Rollback transaction, report error with context
   - Don't leave system in half-derived state

4. **Schema versioning:** How to handle schema evolution?
   - **Decision:** Defer - system config schema isn't versioned yet
   - When needed, add migration system

## Future Enhancements (Out of Scope)

- Derived-from-derived dependencies (requires topological sort)
- User override tracking and protection
- Derivation preview (`conductor system config preview network.dmz.subnet "10.0.20.0/24"`)
- Schema migration system for upgrades
- Additional derivation functions as needed
- Schema documentation generator
