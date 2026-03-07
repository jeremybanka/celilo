# Conductor Backend

Phase 0 implementation of Conductor's backend services.

## Phase 0 Scope

CLI-only interface for:
- Plugin import and validation
- Manifest validation
- Variable resolution
- Template generation
- Secret management

## Project Structure

```
conductor/backend/
├── src/
│   ├── db/
│   │   ├── schema.ts          # Drizzle ORM schema
│   │   ├── schema.test.ts     # Schema tests
│   │   ├── client.ts          # Database connection
│   │   └── migrate.ts         # Migration runner
│   ├── manifest/
│   │   ├── schema.ts          # Zod schemas for manifest validation
│   │   ├── validate.ts        # Manifest validation logic
│   │   └── validate.test.ts   # Validation tests
│   ├── plugin/
│   │   ├── import.ts          # Plugin import logic
│   │   └── import.test.ts     # Import tests
│   ├── variables/
│   │   ├── types.ts           # Variable resolution types
│   │   ├── parser.ts          # Variable parsing logic
│   │   ├── parser.test.ts     # Parser tests
│   │   ├── resolver.ts        # Variable resolution logic
│   │   ├── resolver.test.ts   # Resolver tests
│   │   ├── context.ts         # Resolution context builder
│   │   └── context.test.ts    # Context tests
│   ├── secrets/
│   │   ├── master-key.ts      # Master key generation and management
│   │   ├── master-key.test.ts # Master key tests
│   │   ├── encryption.ts      # AES-256-GCM encryption/decryption
│   │   └── encryption.test.ts # Encryption tests
│   ├── templates/
│   │   ├── types.ts           # Template generation types
│   │   ├── generator.ts       # Template generation logic
│   │   └── generator.test.ts  # Generation tests
│   └── index.ts               # Entry point
├── drizzle/                   # Generated migrations
├── package.json
├── tsconfig.json
├── biome.json                 # Linting/formatting config
└── drizzle.config.ts          # Drizzle Kit config
```

## Database Schema

### Tables

**`plugins`** - Plugin metadata and manifest data
- `id` (TEXT, PK) - Plugin identifier
- `name` (TEXT) - Display name
- `version` (TEXT) - Semantic version
- `description` (TEXT) - Optional description
- `state` (TEXT) - Lifecycle state (IMPORTED, VALIDATED, CONFIGURED, etc.)
- `manifest_data` (JSON) - Full manifest content
- `source_path` (TEXT) - Original import path
- `imported_at` (TIMESTAMP) - Import timestamp
- `updated_at` (TIMESTAMP) - Last update timestamp
- `error_message` (TEXT) - Error details if state is ERROR

**`plugin_configs`** - User configuration key-value pairs
- `id` (INTEGER, PK, AUTO)
- `plugin_id` (TEXT, FK → plugins.id) - Plugin reference
- `key` (TEXT) - Configuration key
- `value` (TEXT) - Configuration value
- `created_at` (TIMESTAMP)
- `updated_at` (TIMESTAMP)

**`capabilities`** - Registered capabilities from plugins
- `id` (INTEGER, PK, AUTO)
- `plugin_id` (TEXT, FK → plugins.id) - Provider plugin
- `capability_name` (TEXT) - Capability identifier (e.g., dns_external)
- `version` (TEXT) - Capability version
- `data` (JSON) - Capability data (nameserver, zone, etc.)
- `registered_at` (TIMESTAMP)

**`secrets`** - Encrypted secrets per plugin
- `id` (INTEGER, PK, AUTO)
- `plugin_id` (TEXT, FK → plugins.id) - Plugin reference
- `name` (TEXT) - Secret name
- `encrypted_value` (TEXT) - AES-256-GCM encrypted value
- `iv` (TEXT) - Initialization vector
- `auth_tag` (TEXT) - Authentication tag
- `created_at` (TIMESTAMP)
- `updated_at` (TIMESTAMP)

All tables use CASCADE DELETE when plugin is removed.

## Dependencies

### Required

- **Bun** (v1.0+) - JavaScript runtime
- **Ansible** (v2.9+) - Required for Ansible Vault secret encryption
- **Terraform** (v1.0+) - Required for validating generated Terraform code

See [../SETUP.md](../SETUP.md) for installation instructions.

## Setup

```bash
# Install dependencies
bun install

# Generate migrations (if schema changed)
bunx drizzle-kit generate

# Run migrations
bun run db:migrate

# Run tests
bun test                    # Unit tests (216 tests)
bun run test:integration    # Integration tests (56 tests)

# Lint and format
bun run lint:fix
bun run format
```

## Development

### Database Location

- Development: `./conductor.db`
- Production: `/data/conductor/conductor.db`

Override with `CONDUCTOR_DB_PATH` environment variable.

### Running Tests

```bash
bun test                    # Run all tests
bun test schema.test.ts     # Run specific test
```

### Database Studio

View database contents with Drizzle Studio:

```bash
bun run db:studio
```

Opens web interface at http://localhost:4983

## Architecture Decisions

### Why Drizzle ORM?

- Type-safe schema-first approach
- Excellent TypeScript inference
- Lightweight (no heavy runtime)
- SQL-like API (easier for developers familiar with SQL)

### Why SQLite?

- Single-file database (easy backup/restore)
- No separate server process needed
- Sufficient for home lab scale
- ACID compliant with WAL mode

### Foreign Key Cascades

All child tables (configs, capabilities, secrets) cascade delete when parent plugin is removed. This ensures no orphaned data.

### JSON Columns

`manifest_data` and capability `data` use JSON columns for flexibility. These are validated with Zod schemas in application code.

## Manifest Validation

### Schema (`src/manifest/schema.ts`)

Zod schemas for validating plugin manifest structure:

- **PluginManifestSchema** - Complete manifest validation
- **VariableDeclareSchema** - Variable declarations
- **VariableUseSchema** - Variable usage from capabilities
- **CapabilityRequirementSchema** - Required capabilities
- **CapabilityProviderSchema** - Provided capabilities
- **LifecycleHookSchema** - Lifecycle hooks (on_install, health_check, etc.)

### Validation Functions (`src/manifest/validate.ts`)

**`validateManifest(yamlContent: string): ValidationResult`**
- Parses YAML and validates against schema
- Returns success with typed manifest or errors with path/message
- Policy function - no side effects

**`validateCapabilityRequirements(manifest, availableCapabilities): ValidationError | null`**
- Checks that all required capabilities exist in system
- Caller provides list of available capabilities (from database)

**`validateVariableSources(manifest): ValidationError | null`**
- Validates that capability references in variables match required capabilities
- Ensures consistency between `requires.capabilities` and `variables.uses`

### Example Usage

```typescript
import { validateManifest } from './manifest/validate';

const yamlContent = await readFile('./plugins/homebridge/manifest.yml', 'utf-8');
const result = validateManifest(yamlContent);

if (!result.success) {
  console.error('Validation errors:', result.errors);
  return;
}

const manifest = result.data;
console.log(`Plugin: ${manifest.name} v${manifest.version}`);
```

## Plugin Import

### Import Functions (`src/plugin/import.ts`)

Following Rule 10.1, functions are separated by responsibility:

**Policy Functions** (validation, no side effects):
- **`validatePluginDirectory(sourcePath)`** - Checks directory exists and has manifest.yml
- **`readPluginManifest(sourcePath)`** - Reads and validates manifest from YAML

**Execution Functions** (perform I/O):
- **`copyPluginFiles(sourcePath, targetPath)`** - Recursively copies all plugin files
- **`insertPluginToDb(manifest, targetPath, db?)`** - Inserts plugin record to database
- **`pluginExists(pluginId, db?)`** - Checks if plugin already exists

**Orchestration Function**:
- **`importPlugin(options)`** - Main entry point, coordinates all steps

### Import Process

1. **Validate** directory structure and manifest
2. **Check** plugin doesn't already exist
3. **Copy** files to target location (`/tmp/conductor/plugins/{plugin-id}/`)
4. **Insert** plugin record to database with state `IMPORTED`

### Example Usage

```typescript
import { importPlugin } from './plugin/import';

const result = await importPlugin({
  sourcePath: './plugins/homebridge',
  targetBasePath: '/data/conductor/plugins',
});

if (!result.success) {
  console.error('Import failed:', result.error);
  return;
}

console.log(`Imported plugin: ${result.pluginId}`);
console.log(`Files copied to: ${result.targetPath}`);
```

### Dependency Injection

Functions accept optional `db` parameter for testing (Rule 2.3):

```typescript
// Production - uses global singleton
const exists = pluginExists('homebridge');

// Testing - inject test database
const testDb = createDbClient({ path: './test.db' });
const exists = pluginExists('homebridge', testDb);
```

## Variable Resolution

### System Overview (`src/variables/`)

The variable resolution system follows Rule 10.1 with clear separation of concerns:

**Parser** (`parser.ts`) - Policy function:
- Extracts variable references from template strings
- Pattern: `$type:path.to.value`
- Validates variable format

**Resolver** (`resolver.ts`) - Policy + Orchestration:
- `resolveVariable()` - Resolves single variable from context
- `resolveTemplate()` - Resolves all variables in template

**Context** (`context.ts`) - Execution function:
- `buildResolutionContext()` - Fetches data from database
- `buildContextFromData()` - Creates context from explicit data (testing)

### Variable Types

**`$self:path`** - Plugin's own configuration
- Example: `$self:container_ip` → `192.168.0.50`
- Source: `plugin_configs` table

**`$system:path`** - System-wide configuration
- Example: `$system:management.ip` → `192.168.0.10`
- Source: Hardcoded defaults (Phase 0), database (Phase 1+)

**`$secret:name`** - Encrypted secrets
- Example: `$secret:api_key` → `decrypted_value`
- Source: `secrets` table (Phase 0: plaintext, Phase 0.5: encrypted)

**`$capability:name.path`** - Capability provider data
- Example: `$capability:dns_external.nameserver` → `ns1.example.com`
- Source: `capabilities` table
- Format: `capability_name.data.path`

### Example Usage

```typescript
import { buildResolutionContext, resolveTemplate } from './variables';

// Build context from database
const context = await buildResolutionContext('homebridge');

// Resolve template
const template = `
hostname: $self:hostname
ip: $self:container_ip
gateway: $system:management.ip
dns: $capability:dns_external.nameserver
api_key: $secret:api_key
`;

const result = resolveTemplate(template, context);

if (result.success) {
  console.log(result.content);
  // hostname: homebridge
  // ip: 192.168.0.50
  // gateway: 192.168.0.10
  // dns: ns1.example.com
  // api_key: secret123
} else {
  console.error('Resolution errors:', result.errors);
}
```

### Resolution Process

1. **Parse** - Extract all variable references from template
2. **Resolve** - For each variable:
   - Determine type (`self`, `system`, `secret`, `capability`)
   - Lookup value from appropriate data source in context
   - Handle nested paths for capabilities
3. **Replace** - Substitute all variables with resolved values
4. **Return** - Success with content or errors with details

### Testing

All functions are testable without database:

```typescript
import { buildContextFromData, resolveTemplate } from './variables';

const context = buildContextFromData('test-plugin', {
  selfConfig: { ip: '192.168.0.50' },
  secrets: { key: 'secret' },
  capabilities: { dns: { server: 'ns1' } },
});

const result = resolveTemplate('ip: $self:ip', context);
// result.success === true
// result.content === 'ip: 192.168.0.50'
```

## Secret Encryption

### System Overview (`src/secrets/`)

AES-256-GCM encryption for plugin secrets following Rule 10.1 separation:

**Master Key** (`master-key.ts`):
- `generateMasterKey()` - Policy: Generates 32-byte key
- `isValidMasterKey()` - Policy: Validates key format
- `writeMasterKey()` - Execution: Writes to file with 0600 permissions
- `readMasterKey()` - Execution: Reads from file
- `getOrCreateMasterKey()` - Orchestration: Ensures key exists
- `masterKeyExists()` - Check if key file exists

**Encryption** (`encryption.ts`):
- `encryptSecret()` - Policy: AES-256-GCM encryption with random IV
- `decryptSecret()` - Policy: Decrypts with key verification
- `isValidEncryptedSecret()` - Policy: Validates encrypted data format

### Encryption Details

**Algorithm**: AES-256-GCM (Authenticated Encryption with Associated Data)
- **Key**: 256 bits (32 bytes)
- **IV**: 128 bits (16 bytes) - randomly generated per encryption
- **Auth Tag**: 128 bits (16 bytes) - ensures integrity

**Storage Format**:
```typescript
{
  encryptedValue: string,  // Hex-encoded ciphertext
  iv: string,              // Hex-encoded initialization vector
  authTag: string          // Hex-encoded authentication tag
}
```

### Master Key Management

**Location**:
- Development: `/tmp/conductor/master.key` (configurable via `CONDUCTOR_MASTER_KEY_PATH`)
- Production: `/etc/conductor/master.key`

**Generation**:
```typescript
import { getOrCreateMasterKey } from './secrets/master-key';

// Automatically generates if missing
const masterKey = await getOrCreateMasterKey();
```

**File Permissions**: 0600 (owner read/write only)

### Example Usage

```typescript
import { getOrCreateMasterKey } from './secrets/master-key';
import { encryptSecret, decryptSecret } from './secrets/encryption';

// Get master key (generates if missing)
const masterKey = await getOrCreateMasterKey();

// Encrypt a secret
const encrypted = encryptSecret('my-api-key-12345', masterKey);
console.log(encrypted);
// {
//   encryptedValue: '4a3b2c1d...',
//   iv: 'f1e2d3c4...',
//   authTag: 'a9b8c7d6...'
// }

// Decrypt the secret
const plaintext = decryptSecret(encrypted, masterKey);
console.log(plaintext); // 'my-api-key-12345'
```

### Security Features

1. **Authenticated Encryption**: GCM mode provides both confidentiality and integrity
2. **Random IVs**: Each encryption uses unique IV, same plaintext → different ciphertext
3. **Key Validation**: Master key length enforced (32 bytes)
4. **Tamper Detection**: Auth tag verification prevents corrupted/modified ciphertext
5. **Fail-Fast**: Invalid keys or corrupted data throw clear errors

### Error Handling

```typescript
try {
  const decrypted = decryptSecret(encrypted, masterKey);
} catch (error) {
  // Possible errors:
  // - "Master key must be 32 bytes"
  // - "Invalid encrypted secret: missing required fields"
  // - "Invalid IV length: expected 16, got N"
  // - "Failed to decrypt secret: [reason]" (wrong key, corrupted data)
}
```

### Testing

All functions are pure (no global state):

```typescript
import { generateMasterKey, encryptSecret, decryptSecret } from './secrets';

const masterKey = generateMasterKey();
const encrypted = encryptSecret('test-secret', masterKey);
const decrypted = decryptSecret(encrypted, masterKey);
// decrypted === 'test-secret'
```

## Ansible Vault Integration

### System Overview (`src/ansible/`, `src/secrets/vault.ts`)

Conductor uses Ansible Vault to encrypt secrets in generated Ansible configurations, ensuring no plaintext secrets are written to disk.

**Key Components**:
- **`vault.ts`** - Derives vault password from master key (deterministic)
- **`ansible/secrets.ts`** - Generates and encrypts secrets.yml file
- **`ansible-resolver.ts`** - Converts `$secret:` variables to Jinja2 `{{ }}` syntax

### Encryption Flow

1. **Decrypt secrets** from database (using master key)
2. **Format as YAML** with all plugin secrets
3. **Derive vault password** from master key (SHA-256)
4. **Encrypt with ansible-vault** (AES-256)
5. **Write encrypted file** to `ansible/inventory/secrets.yml`

### Vault Password Derivation

```typescript
import { deriveVaultPassword, getVaultPassword } from './secrets/vault';

// Deterministic derivation from master key
const masterKey = await getOrCreateMasterKey();
const vaultPassword = deriveVaultPassword(masterKey);
// Same master key always produces same vault password

// Or use orchestration function
const vaultPassword = await getVaultPassword();
```

**Algorithm**: `SHA-256(concat("ansible-vault:", masterKey))`

**Properties**:
- Deterministic (same master key → same vault password)
- Domain-separated (prevents key reuse attacks)
- Standard hash output (64 hex characters)

### Generated Ansible Structure

**Playbook** (`playbook.yml`):
```yaml
---
- name: Deploy Plugin
  hosts: plugin-host
  become: true

  vars_files:
    - inventory/secrets.yml  # Encrypted with ansible-vault

  roles:
    - plugin-role
```

**Secrets File** (`inventory/secrets.yml`):
```
$ANSIBLE_VAULT;1.1;AES256
35646166616130633832363334383234306139626264373935623630393937313639623334356138
6561383035303565323364373934306632336461626562630a386237663365633039396631623639
...
```

**Templates** (e.g., `templates/config.json`):
```json
{
  "api_key": "{{ api_key }}",
  "password": "{{ db_password }}"
}
```

### Variable Resolution

Ansible templates use different resolution from Terraform:

**Terraform** (resolved at generation time):
- `$self:hostname` → `"myhost"`
- `$system:dns.primary` → `"192.168.0.1"`
- `$secret:api_key` → `"actual_secret_value"` (**plaintext in file!**)

**Ansible** (resolved at runtime):
- `$self:hostname` → `"myhost"` (resolved at generation)
- `$system:dns.primary` → `"192.168.0.1"` (resolved at generation)
- `$secret:api_key` → `{{ api_key }}` (Jinja2 variable, resolved from encrypted secrets.yml)

### CLI Usage

**Get vault password**:
```bash
# Display vault password
conductor system vault-password

# Use with ansible-vault
ansible-vault view inventory/secrets.yml \
  --vault-password-file=<(conductor system vault-password)

# Edit encrypted secrets
ansible-vault edit inventory/secrets.yml \
  --vault-password-file=<(conductor system vault-password)
```

**Run Ansible playbook**:
```bash
cd /tmp/conductor/plugins/homebridge/generated/ansible

# Option 1: Process substitution (recommended)
ansible-playbook playbook.yml \
  --vault-password-file=<(conductor system vault-password)

# Option 2: Environment variable
export ANSIBLE_VAULT_PASSWORD=$(conductor system vault-password)
echo "$ANSIBLE_VAULT_PASSWORD" | ansible-playbook playbook.yml --vault-password-file=/dev/stdin
```

### Security Considerations

**Benefits**:
- ✅ No plaintext secrets on disk
- ✅ Industry-standard encryption (Ansible Vault AES-256)
- ✅ Deterministic (same master key → same vault password)
- ✅ Works with standard Ansible tooling
- ✅ Secrets encrypted independently from conductor database

**Requirements**:
- ⚠️ **Ansible must be installed** - Generation fails without ansible-vault
- ⚠️ Master key must be protected (file permissions 0600)
- ⚠️ Vault password derivation is deterministic (anyone with master key can decrypt)

**Threat Model**:
- **Protects against**: Accidental secret exposure (logs, commits, backups)
- **Does NOT protect against**: Attacker with master key access
- **Assumption**: Master key is stored securely with restricted file permissions

### Implementation Details

**Files**:
- `src/secrets/vault.ts` - Vault password derivation
- `src/ansible/secrets.ts` - Secrets file generation and encryption
- `src/variables/ansible-resolver.ts` - Jinja2 variable conversion
- `src/templates/generator.ts` - Integration with template generation

**Functions**:
- `deriveVaultPassword(masterKey)` - Deterministic password derivation
- `generateAnsibleSecrets(pluginId, outputPath, db)` - Full generation pipeline
- `encryptWithAnsibleVault(yamlContent, password)` - Ansible Vault wrapper
- `convertSecretsToJinja(content, context)` - Variable conversion for Ansible

### Testing

**Unit Tests** (13 tests):
```bash
bun test src/secrets/vault.test.ts
bun test src/variables/ansible-resolver.test.ts
```

**Integration Tests**:
```bash
bun run test:integration
# Validates:
# - Secrets encrypted with ansible-vault
# - Ansible templates use Jinja2 variables
# - Vault password command works
# - Generated secrets can be decrypted
```

**Manual Verification**:
```bash
# 1. Generate plugin
conductor plugin generate homebridge

# 2. Check secrets file is encrypted
head /tmp/conductor/plugins/homebridge/generated/ansible/inventory/secrets.yml
# Should start with: $ANSIBLE_VAULT;1.1;AES256

# 3. Decrypt and verify
ansible-vault view /tmp/conductor/plugins/homebridge/generated/ansible/inventory/secrets.yml \
  --vault-password-file=<(conductor system vault-password)
# Should show YAML with secret values

# 4. Check templates use Jinja2
cat /tmp/conductor/plugins/homebridge/generated/ansible/roles/homebridge/templates/config.json
# Should contain {{ variable_name }}, not plaintext secrets
```

## Template Generation

### System Overview (`src/templates/`)

Template generation following Rule 10.1 separation:

**Policy Functions**:
- `isTemplateFile(filename)` - Checks if file has template extension (`.tpl`, `.j2`)
- `getOutputFilename(template)` - Removes template extension from filename

**Execution Functions**:
- `discoverTemplateFiles(baseDir)` - Recursively finds template files
- `readTemplateFiles(pluginPath, paths)` - Reads template content from disk
- `writeGeneratedFiles(outputPath, files)` - Writes generated files to disk

**Orchestration Function**:
- `generateTemplates(options)` - Main entry point, coordinates entire generation process

### Template Directories

Conductor looks for templates in:
- `terraform/` - Terraform configuration templates
- `ansible/` - Ansible playbook templates

Both directories are searched recursively.

### Template Extensions

- **`.tpl`** - Generic template files (Terraform style)
- **`.j2`** - Jinja2 template files (Ansible style)

Output files have extension removed:
- `main.tf.tpl` → `main.tf`
- `playbook.yml.j2` → `playbook.yml`

### Generation Process

1. **Discover** - Find all template files in `terraform/` and `ansible/` directories
2. **Build Context** - Load plugin config, secrets, and capabilities from database
3. **Read** - Load template content from files
4. **Resolve** - Replace variables using variable resolution system
5. **Write** - Save generated files to output directory
6. **Return** - Success with file list or detailed error messages

### Example Usage

```typescript
import { generateTemplates } from './templates/generator';

const result = await generateTemplates({
  pluginId: 'homebridge',
  pluginPath: '/data/plugins/homebridge',
  outputPath: '/data/plugins/homebridge/generated',
});

if (result.success) {
  console.log(`Generated ${result.files.length} files:`);
  for (const file of result.files) {
    console.log(`  - ${file.path}`);
  }
} else {
  console.error('Generation failed:', result.error);
}
```

### Plugin Structure

```
plugins/homebridge/
├── manifest.yml
├── terraform/
│   ├── main.tf.tpl          # → generated/terraform/main.tf
│   ├── variables.tf.tpl     # → generated/terraform/variables.tf
│   └── outputs.tf.tpl       # → generated/terraform/outputs.tf
└── ansible/
    ├── playbook.yml.tpl     # → generated/ansible/playbook.yml
    └── roles/
        └── homebridge/
            └── tasks/
                └── main.yml.tpl  # → generated/ansible/roles/homebridge/tasks/main.yml
```

### Template Example

**Input** (`terraform/main.tf.tpl`):
```hcl
resource "proxmox_lxc" "container" {
  hostname = "$self:hostname"
  cores    = $self:cores
  memory   = $self:memory

  network {
    name   = "eth0"
    bridge = "vmbr0"
    ip     = "$self:container_ip/24"
    gw     = "$system:management.ip"
  }

  provisioner "ansible" {
    playbook = "./ansible/playbook.yml"
  }
}
```

**Output** (`generated/terraform/main.tf`):
```hcl
resource "proxmox_lxc" "container" {
  hostname = "homebridge"
  cores    = 2
  memory   = 2048

  network {
    name   = "eth0"
    bridge = "vmbr0"
    ip     = "192.168.0.50/24"
    gw     = "192.168.0.10"
  }

  provisioner "ansible" {
    playbook = "./ansible/playbook.yml"
  }
}
```

### Error Handling

Clear error messages for common failures:

```typescript
// Plugin path doesn't exist
{ success: false, error: "Plugin path does not exist: /path" }

// No templates found
{ success: false, error: "No template files found in plugin" }

// Variable resolution failed
{
  success: false,
  error: "Failed to resolve variables in templates:\n" +
         "terraform/main.tf:\n" +
         "  $self:missing_var: Self variable 'missing_var' not found in plugin configuration"
}

// File write failed
{ success: false, error: "Failed to write generated files", details: Error }
```

### Integration

Template generation integrates with:
- **Variable Resolution** - Resolves all `$self:`, `$system:`, `$secret:`, `$capability:` variables
- **Database** - Loads plugin configuration and capability data
- **File System** - Reads templates and writes generated code

## Next Steps

Phase 0 Part 1.7:
1. ✅ Database layer
2. ✅ Manifest validation
3. ✅ Plugin import logic
4. ✅ Variable resolution system
5. ✅ Secret encryption (AES-256-GCM)
6. ✅ Template generation (File I/O + variable resolution)
7. CLI interface (Commands + user interaction)

## CLI Interface

### System Overview (`src/cli/`)

The CLI interface provides command-line tools for all Phase 0 operations following Rule 10.1 separation:

**Parser** (`parser.ts`) - Policy functions:
- `parseArguments()` - Parses command-line arguments into structured format
- `validateRequiredArgs()` - Validates argument count
- `getArg()`, `getFlag()`, `hasFlag()` - Type-safe accessors

**Commands** (`commands/`) - Orchestration functions:
- `plugin-import.ts` - Import plugins from directory
- `plugin-list.ts` - List installed plugins
- `plugin-config.ts` - Get/set plugin configuration
- `plugin-generate.ts` - Generate templates for plugins
- `secret-set.ts` - Set encrypted secrets

**Entry Point** (`index.ts`) - Main orchestrator:
- `runCli()` - Routes commands to handlers
- `main()` - Entry point with error handling and exit codes

### Commands

**Plugin Import**
```bash
conductor plugin import <path> [--target <path>]

# Example
conductor plugin import ./plugins/homebridge
conductor plugin import ./plugins/homebridge --target /data/conductor/plugins
```

**Plugin List**
```bash
conductor plugin list

# Output
Installed plugins:

homebridge (v1.0.0) - IMPORTED
  Bridge for HomeKit accessories

pihole (v2.1.0) - CONFIGURED
```

**Plugin Configuration**
```bash
# Set configuration value
conductor plugin config set <plugin-id> <key> <value>

# Get specific value
conductor plugin config get <plugin-id> [key]

# Examples
conductor plugin config set homebridge hostname mybridge
conductor plugin config set homebridge container_ip 192.168.0.50
conductor plugin config get homebridge hostname
conductor plugin config get homebridge  # Get all config
```

**Plugin Generate**
```bash
conductor plugin generate <plugin-id> [--output <path>]

# Examples
conductor plugin generate homebridge
conductor plugin generate homebridge --output ./generated
```

**Secret Management**
```bash
conductor secret set <plugin-id> <name> <value>

# Example
conductor secret set homebridge api_key mykey123
```

**System Configuration**
```bash
# Set system-wide config
conductor system config set <key> <value>
conductor system config get [key]

# Get Ansible Vault password
conductor system vault-password

# Examples
conductor system config set dns.primary 192.168.0.1
conductor system config get dns.primary
ansible-vault view secrets.yml --vault-password-file=<(conductor system vault-password)
```

**Help**
```bash
conductor help
conductor --help
conductor -h
conductor plugin --help  # Command-specific help
```

### Argument Parsing

The CLI uses a simple argument parser without external dependencies:

**Format**: `conductor <command> [subcommand] [args...] [--flags]`

**Parsing Rules**:
- First argument is the command (`plugin`, `secret`, `help`)
- Second argument is the subcommand if it doesn't start with `--`
- Remaining arguments are positional args or flags
- Flags start with `--` and can be boolean (`--verbose`) or string (`--target /path`)

**Examples**:
```bash
# Command only
conductor help

# Command + subcommand
conductor plugin list

# Command + subcommand + args
conductor plugin import ./path

# Command + subcommand + args + flags
conductor plugin generate homebridge --output ./out

# Nested subcommand
conductor plugin config set homebridge hostname myhost
```

### Error Handling

All commands return structured results:
```typescript
interface CommandSuccess {
  success: true;
  message: string;
  data?: unknown;
}

interface CommandError {
  success: false;
  error: string;
  details?: unknown;
}
```

**Exit Codes**:
- `0` - Success
- `1` - Error (validation, not found, etc.)

**Error Messages** include usage hints:
```
Error: Missing required arguments. Expected 1, got 0

Usage: conductor plugin import <path> [--target <path>]
```

### Testing

All CLI components have comprehensive tests:
- **`parser.test.ts`** - Argument parsing (28 tests)
- **`cli.test.ts`** - Integration tests (23 tests)

Tests use environment variables to configure database and master key paths for isolation.

### Entry Point

The main entry point is `src/cli/index.ts`, which exports `main()`:
```typescript
export async function main(): Promise<void> {
  const result = await runCli(process.argv);
  // Handle output and exit codes
}
```

**Recommended:** Use the top-level wrapper script (from anywhere):
```bash
/path/to/conductor/conductor plugin list
/path/to/conductor/conductor system config get
```

Or run directly from backend directory:
```bash
bun run src/cli/index.ts plugin list
bun run src/cli/index.ts plugin import ./path
```

Or build a binary:
```bash
bun build src/cli/index.ts --compile --outfile conductor
./conductor plugin list
```

### Architecture

**CLI Orchestration**:
```
User Input
   ↓
parseArguments()   [Policy - parse and validate]
   ↓
runCli()          [Orchestration - route to handler]
   ↓
handlePluginXxx()  [Orchestration - coordinate operations]
   ↓
importPlugin()     [Execution - database, filesystem]
generateTemplates()
etc.
```

**Separation of Concerns**:
- **Parser** - Pure policy functions, no side effects
- **Handlers** - Orchestrate multiple operations
- **Core modules** - Execute actual work (import, generate, etc.)
- **Entry point** - Handle errors and exit codes

All commands integrate with existing modules:
- **Database** - Plugin metadata, configuration, secrets
- **Manifest validation** - Parse and validate manifests
- **Plugin import** - Copy files and insert to database
- **Variable resolution** - Resolve template variables
- **Secret encryption** - Encrypt/decrypt with master key
- **Template generation** - Generate Terraform/Ansible code

## Next Steps

Phase 0 Part 1.7:
1. ✅ Database layer
2. ✅ Manifest validation
3. ✅ Plugin import logic
4. ✅ Variable resolution system
5. ✅ Secret encryption (AES-256-GCM)
6. ✅ Template generation (File I/O + variable resolution)
7. ✅ CLI interface (Commands + user interaction)

**Phase 0 Part 1 is complete!**

Next: Phase 0 Part 2 - Web UI (React + tRPC)
