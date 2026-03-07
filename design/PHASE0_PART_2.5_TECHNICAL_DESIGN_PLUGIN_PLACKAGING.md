# Phase 0 Part 2.5: Plugin Packaging and Integrity System

## Status
- **Created:** 2026-03-06
- **Implemented:** 2026-03-06
- **Phase:** Phase 0 Part 2.5 ✅ **COMPLETE**
- **Status:** ✅ **IMPLEMENTED**

### Implementation Summary

This specification has been fully implemented and integrated into the main design documents:

- **Plugin Lifecycle**: Section 2.5 in [TECHNICAL_DESIGN_PLUGIN_LIFECYCLE.md](./TECHNICAL_DESIGN_PLUGIN_LIFECYCLE.md)
  - Package format (.netapp)
  - Build, import, and audit workflows
  - Database schema extensions
  - Design decisions and trade-offs

- **Security Model**: Section 1 (subsection) in [TECHNICAL_DESIGN_SECURITY_MODEL.md](./TECHNICAL_DESIGN_SECURITY_MODEL.md)
  - Plugin integrity verification
  - Package signing and verification
  - Runtime auditing
  - Key management

### Implementation Verification

- ✅ All 226 unit tests passing
- ✅ 138/139 integration tests passing (1 unrelated failure)
- ✅ Commands implemented:
  - `conductor plugin build <dir>` - Create signed packages
  - `conductor plugin import <file.netapp>` - Import with verification
  - `conductor plugin audit <id>` - Runtime integrity checks
- ✅ Database migration created (0002_lying_nova.sql)
- ✅ Full test coverage for packaging workflow

---

## Original Specification

This document remains as the original detailed specification. For current documentation, refer to the integrated sections in the lifecycle and security design documents above.

---

## Document Purpose

This document specifies the design and implementation of Conductor's plugin packaging, distribution, and integrity verification system. This system ensures plugins cannot be tampered with, are complete (no missing files), and are clean (no unexpected files).

---

## Requirements

### Functional Requirements
1. **Package plugins** into distributable `.netapp` files with checksums and signatures
2. **Verify integrity** on import (signature validation, checksum verification)
3. **Audit continuously** during runtime (detect tampering, missing files, extra files)
4. **Support customization** via allow-list for "ejector button" scenario
5. **Fail gracefully** with warnings rather than hard failures

### Non-Functional Requirements
1. **Simple signing** - Don't over-engineer, use HMAC not GPG
2. **File-based distribution** - No registry required for Phase 0
3. **Developer-friendly** - Clear error messages, easy to debug
4. **Future-proof** - Design supports registry later if needed

---

## Package Format: `.netapp` (Network Application Package)

### File Structure

**Note:** The plugin ID is chosen by the plugin author and declared in `manifest.yaml` (e.g., `id: "dns-external"`). Conductor does not generate or modify plugin IDs.

```
dns-external.netapp (tarball)
├── manifest.yaml           # Plugin metadata (NO checksums here)
├── checksums.json          # Separate checksums file (xxHash of every file)
├── signature.sig           # Simple signature (HMAC with conductor key)
└── <plugin files>          # All plugin source files
    ├── terraform/
    │   ├── main.tf
    │   ├── variables.tf
    │   └── outputs.tf
    ├── ansible/
    │   ├── playbook.yaml
    │   └── roles/
    └── schema/
        ├── user_config.json
        └── secrets.json
```

### checksums.json Format

```json
{
  "version": "1.0",
  "generated": "2026-03-06T10:30:00Z",
  "files": {
    "manifest.yaml": "a1b2c3d4e5f6...",
    "terraform/main.tf": "1234567890ab...",
    "terraform/variables.tf": "abcdef123456...",
    "terraform/outputs.tf": "fedcba654321...",
    "ansible/playbook.yaml": "9876543210fe...",
    "ansible/roles/dns_server/tasks/main.yaml": "5a5a5a5a5a5a...",
    "schema/user_config.json": "b1b1b1b1b1b1...",
    "schema/secrets.json": "c2c2c2c2c2c2..."
  }
}
```

### signature.sig Format

```
HMAC-SHA256 signature of checksums.json using Conductor's master key
```

**Security Note:** The signature itself is verified by recomputing the HMAC-SHA256 of checksums.json using the master key. If signature.sig is tampered with, the computed signature won't match, and import fails. No need to store signature checksum separately.

---

## Build Process

### Command

```bash
conductor plugin build <source-directory>

# Examples:
conductor plugin build ./plugins/dns-external/
conductor plugin build ~/projects/my-custom-plugin/
```

### Algorithm

```
1. Validate source directory exists and contains manifest.yaml
2. Read manifest.yaml and validate structure
3. Scan directory recursively for all files
4. Compute xxHash of every file (excluding .git, node_modules, etc.)
5. Generate checksums.json with file paths (relative to plugin root) and hashes
6. Compute HMAC-SHA256 signature of checksums.json using master key
7. Write signature.sig
8. Create tarball: <plugin-id>.netapp containing all files
9. Output success message with package location
```

### Implementation Pseudocode

```typescript
async function buildPlugin(sourceDir: string): Promise<string> {
  // 1. Validate
  const manifestPath = path.join(sourceDir, 'manifest.yaml');
  if (!fs.existsSync(manifestPath)) {
    throw new Error('manifest.yaml not found in source directory');
  }

  // 2. Read manifest
  const manifest = await loadManifest(manifestPath);
  const pluginId = manifest.id;  // Plugin author chooses ID in manifest.yaml

  // 3. Scan files
  const files = await scanDirectory(sourceDir, {
    exclude: ['.git', 'node_modules', '.DS_Store', '*.netapp']
  });

  // 4. Compute checksums using xxHash (fast, collision-resistant)
  const checksums: Record<string, string> = {};
  for (const file of files) {
    const relativePath = path.relative(sourceDir, file);
    const hash = await computeXXHash(file);
    checksums[relativePath] = hash;
  }

  // 5. Generate checksums.json
  const checksumsData = {
    version: '1.0',
    generated: new Date().toISOString(),
    files: checksums
  };
  const checksumsJson = JSON.stringify(checksumsData, null, 2);
  const checksumsPath = path.join(sourceDir, 'checksums.json');
  await fs.writeFile(checksumsPath, checksumsJson);

  // 6. Sign checksums.json
  const signature = computeHMAC(checksumsJson, masterKey);
  const signaturePath = path.join(sourceDir, 'signature.sig');
  await fs.writeFile(signaturePath, signature);

  // 7. Create tarball
  const outputPath = path.join(process.cwd(), `${pluginId}.netapp`);
  await createTarball(sourceDir, outputPath);

  // 8. Clean up temporary files
  await fs.unlink(checksumsPath);
  await fs.unlink(signaturePath);

  return outputPath;
}
```

---

## Import Process

### Command

```bash
conductor plugin import <plugin.netapp>

# Examples:
conductor plugin import ./dns-external.netapp
conductor plugin import ~/downloads/custom-plugin.netapp
```

### Algorithm

```
1. Extract .netapp to temporary location
2. Read signature.sig
3. Read checksums.json
4. Verify signature IMMEDIATELY (HMAC-SHA256 of checksums.json) - fail fast if invalid
5. Validate every file in checksums.json:
   a. File exists
   b. xxHash matches recorded hash
6. Scan directory for extra files (not in checksums.json)
7. If violations found, report and abort
8. Copy to plugin storage location
9. Record checksums in database (plugin_integrity table)
10. Clean up temporary extraction location
11. Output success message
```

### Implementation Pseudocode

```typescript
async function importPlugin(cplPath: string): Promise<void> {
  // 1. Extract
  const tempDir = await createTempDirectory();
  await extractTarball(cplPath, tempDir);

  try {
    // 2. Read signature first
    const signaturePath = path.join(tempDir, 'signature.sig');
    const signature = await fs.readFile(signaturePath, 'utf-8');

    // 3. Read checksums
    const checksumsPath = path.join(tempDir, 'checksums.json');
    const checksumsJson = await fs.readFile(checksumsPath, 'utf-8');

    // 4. Verify signature IMMEDIATELY - fail fast before heavy work
    const expectedSignature = computeHMAC(checksumsJson, masterKey);
    if (signature !== expectedSignature) {
      throw new Error('Signature verification failed - package may be tampered');
    }

    // Parse checksums only after signature verified
    const checksums = JSON.parse(checksumsJson);

    // 5. Validate all files using xxHash
    const violations: string[] = [];
    for (const [filePath, expectedHash] of Object.entries(checksums.files)) {
      const fullPath = path.join(tempDir, filePath);

      if (!fs.existsSync(fullPath)) {
        violations.push(`Missing file: ${filePath}`);
        continue;
      }

      const actualHash = await computeXXHash(fullPath);
      if (actualHash !== expectedHash) {
        violations.push(`Checksum mismatch: ${filePath}`);
      }
    }

    // 6. Check for extra files
    const allFiles = await scanDirectory(tempDir, {
      exclude: ['checksums.json', 'signature.sig']
    });
    const expectedFiles = new Set(Object.keys(checksums.files));

    for (const file of allFiles) {
      const relativePath = path.relative(tempDir, file);
      if (!expectedFiles.has(relativePath)) {
        violations.push(`Unexpected file: ${relativePath}`);
      }
    }

    // 7. Handle violations
    if (violations.length > 0) {
      throw new Error(`Integrity violations:\n${violations.join('\n')}`);
    }

    // 8. Copy to plugin storage
    const manifest = await loadManifest(path.join(tempDir, 'manifest.yaml'));
    const pluginId = manifest.id;
    const pluginDir = getPluginStoragePath(pluginId);

    await fs.mkdir(pluginDir, { recursive: true });
    await fs.cp(tempDir, pluginDir, { recursive: true });

    // 9. Record in database
    await db.insert(pluginIntegrityTable).values({
      pluginId,
      checksums: checksums.files,
      signature,
      importedAt: new Date()
    });

    console.log(`✓ Plugin ${pluginId} imported successfully`);

  } finally {
    // 10. Cleanup
    await fs.rm(tempDir, { recursive: true });
  }
}
```

---

## Runtime Auditing

### When to Audit

Run integrity audit on **every CLI invocation** to detect tampering early.

```bash
# Every command triggers audit
conductor plugin list        # Audits before listing
conductor plugin generate    # Audits before generating
conductor config set         # Audits before config changes
```

### Algorithm

```
1. Load checksums from database for all imported plugins
2. For each plugin:
   a. Scan plugin directory
   b. Check for extra files (in directory, not in checksums)
   c. Check for missing files (in checksums, not in directory)
   d. Check for modified files (xxHash mismatch)
3. If violations found:
   a. Check integrity_allowlist.yaml for exceptions
   b. If not allowed, log warning with details
   c. Continue operation (don't fail hard)
4. Return audit results
```

### Implementation Pseudocode

```typescript
async function auditPluginIntegrity(pluginId: string): Promise<AuditResult> {
  // 1. Load checksums from database
  const integrity = await db
    .select()
    .from(pluginIntegrityTable)
    .where(eq(pluginIntegrityTable.pluginId, pluginId))
    .get();

  if (!integrity) {
    return { status: 'unknown', message: 'No integrity record found' };
  }

  const pluginDir = getPluginStoragePath(pluginId);
  const violations: Violation[] = [];

  // 2. Scan directory
  const actualFiles = await scanDirectory(pluginDir);
  const expectedFiles = new Set(Object.keys(integrity.checksums));

  // Check for extra files
  for (const file of actualFiles) {
    const relativePath = path.relative(pluginDir, file);
    if (!expectedFiles.has(relativePath)) {
      violations.push({
        type: 'extra',
        path: relativePath,
        message: `Unexpected file found: ${relativePath}`
      });
    }
  }

  // Check for missing and modified files
  for (const [filePath, expectedHash] of Object.entries(integrity.checksums)) {
    const fullPath = path.join(pluginDir, filePath);

    if (!fs.existsSync(fullPath)) {
      violations.push({
        type: 'missing',
        path: filePath,
        message: `Missing file: ${filePath}`
      });
      continue;
    }

    const actualHash = await computeXXHash(fullPath);
    if (actualHash !== expectedHash) {
      violations.push({
        type: 'modified',
        path: filePath,
        message: `File modified: ${filePath}`
      });
    }
  }

  // 3. Check allowlist (with wildcard support)
  if (violations.length > 0) {
    const allowedViolations = await loadIntegrityAllowlist(pluginId);
    const filtered = violations.filter(v =>
      !isAllowed(v, allowedViolations)
    );

    if (filtered.length > 0) {
      console.warn(`⚠️  Plugin ${pluginId} integrity violations:`);
      for (const violation of filtered) {
        console.warn(`   ${violation.type}: ${violation.path}`);
      }
    }
  }

  return {
    status: violations.length > 0 ? 'violated' : 'valid',
    violations
  };
}
```

**Note:** Code can be refactored to share checksum validation logic between import and audit processes.

---

## Integrity Allow-List (Ejector Button Support)

### Location

```
~/.conductor/integrity_allowlist.yaml
```

Or in development mode:
```
./conductor-data/integrity_allowlist.yaml
```

### Format

YAML format with wildcard support (similar to `.gitignore` patterns):

```yaml
dns-external:
  modified:
    - ansible/playbook.yaml
    - terraform/*.tf              # Single-level wildcard
    - ansible/**/*.yaml           # Recursive wildcard
  extra:
    - terraform/custom.tf
    - ansible/roles/custom_*/     # Wildcard in directory name
  reason: "User customization for local testing"

homebridge:
  modified:
    - ansible/config.j2
    - config/**/*                 # Allow all modifications in config/
  reason: "Added custom homebridge plugins"
```

**Wildcard Patterns Supported:**
- `*` - Matches any characters except path separator (single level)
- `**` - Matches any characters including path separators (recursive)
- `?` - Matches single character
- `[abc]` - Matches any character in brackets

**Examples:**
- `terraform/*.tf` - Matches `terraform/main.tf`, `terraform/vars.tf`
- `ansible/**/*.yaml` - Matches `ansible/roles/dns/tasks/main.yaml`, `ansible/playbook.yaml`
- `config/**/*` - Matches all files recursively under `config/`
- `test_*.sh` - Matches `test_backup.sh`, `test_restore.sh`

### Behavior

- Violations in allowlist are **not logged** as warnings
- Users can add entries manually (hand-edit YAML) or via CLI command
- Supports "ejector button" philosophy - users can customize plugins

### CLI Commands

```bash
# Add to allowlist (supports wildcard patterns)
conductor plugin allowlist add <plugin-id> --modified <path> [--reason <text>]
conductor plugin allowlist add <plugin-id> --extra <path> [--reason <text>]

# Examples with wildcards:
conductor plugin allowlist add dns-external --modified "terraform/*.tf" --reason "Custom vars"
conductor plugin allowlist add dns-external --extra "ansible/**/*.yaml" --reason "Custom roles"

# Remove from allowlist
conductor plugin allowlist remove <plugin-id> --path <path>

# View allowlist
conductor plugin allowlist show <plugin-id>
conductor plugin allowlist show --all

# Clear allowlist for plugin
conductor plugin allowlist clear <plugin-id>
```

---

## Hashing and Signing

### File Hashing: xxHash

Use xxHash for file checksums - **10x faster than MD5** with excellent collision resistance.

```typescript
import { xxhash64 } from 'xxhash-wasm';  // or native Bun implementation if available

async function computeXXHash(filePath: string): Promise<string> {
  const data = await fs.readFile(filePath);
  return xxhash64(data).toString(16);  // Return as hex string
}
```

**Why xxHash:**
- **Extremely fast** - ~10x faster than MD5, crucial for large plugins
- **Collision-resistant** - Excellent for file integrity verification
- **Non-cryptographic** - We don't need cryptographic security for checksums (signature provides that)
- **Widely used** - Standard for fast hashing (used by npm, cargo, etc.)

### Signature: HMAC-SHA256

Use HMAC-SHA256 with Conductor's master key for signing checksums.json.

```typescript
function computeHMAC(data: string, key: string): string {
  const hmac = crypto.createHmac('sha256', key);
  hmac.update(data);
  return hmac.digest('hex');
}
```

**Why HMAC-SHA256:**
- **Simple:** No external dependencies, built into Node.js/Bun crypto
- **Sufficient:** Detects tampering, prevents accidental corruption
- **Future-proof:** Can upgrade to GPG later if ecosystem requires it

### Key Management

- Use Conductor's existing master key from `~/.conductor/master.key`
- Same key used for database encryption and Ansible Vault
- Security boundary: anyone with master key can sign/verify plugins

---

## Distribution Model

### Phase 0: File-Based

Users distribute plugins as `.netapp` files:
- Share via GitHub releases
- Email/Slack/file sharing services
- Local filesystem for testing

```bash
# Author builds and shares
conductor plugin build ./my-plugin/
# Produces: my-plugin.netapp

# User downloads and imports
conductor plugin import ~/downloads/my-plugin.netapp
```

### Future: Registry-Based

If ecosystem grows, can add centralized registry:

```bash
# Install from registry
conductor plugin install @lunacycle/dns-external@1.2.0

# Publish to registry
conductor plugin publish ./dns-external.netapp --registry https://registry.lunacycle.io
```

The `.netapp` format supports both models - no format changes needed.

---

## Database Schema

### plugin_integrity Table

```typescript
export const pluginIntegrityTable = sqliteTable('plugin_integrity', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  pluginId: text('plugin_id').notNull().unique(),
  checksums: text('checksums').notNull(), // JSON: { "path/to/file": "xxhash", ... }
  signature: text('signature').notNull(),
  importedAt: integer('imported_at', { mode: 'timestamp' }).notNull(),
  updatedAt: integer('updated_at', { mode: 'timestamp' })
    .notNull()
    .$onUpdate(() => new Date()),
});
```

---

## CLI Commands

### Build Plugin Package

```bash
conductor plugin build <source-directory>

# Options:
#   --output <path>    Custom output path (default: ./<plugin-id>.netapp)
#   --no-signature     Skip signing (for testing only)

# Examples:
conductor plugin build ./plugins/dns-external/
conductor plugin build ~/projects/my-plugin/ --output /tmp/test.netapp
```

### Import Plugin Package

```bash
conductor plugin import <plugin.netapp>

# Options:
#   --force            Overwrite existing plugin
#   --no-verify        Skip signature verification (dangerous!)

# Examples:
conductor plugin import ./dns-external.netapp
conductor plugin import ~/downloads/custom-plugin.netapp --force
```

### Audit Plugin Integrity

```bash
# Audit specific plugin
conductor plugin audit <plugin-id>

# Audit all plugins
conductor plugin audit --all

# Show violations only
conductor plugin audit --show-violations

# Examples:
conductor plugin audit dns-external
conductor plugin audit --all --show-violations
```

### Manage Integrity Allowlist

<!-- COMMENT
Skip
-->

```bash
# Add to allowlist
conductor plugin allowlist add <plugin-id> --modified <path> [--reason <text>]
conductor plugin allowlist add <plugin-id> --extra <path> [--reason <text>]

# Remove from allowlist
conductor plugin allowlist remove <plugin-id> --path <path>

# View allowlist
conductor plugin allowlist show <plugin-id>
conductor plugin allowlist show --all

# Clear allowlist for plugin
conductor plugin allowlist clear <plugin-id>

# Examples:
conductor plugin allowlist add dns-external --modified ansible/playbook.yaml --reason "Custom configuration"
conductor plugin allowlist remove dns-external --path ansible/playbook.yaml
conductor plugin allowlist show dns-external
```

---

## Error Handling

### Build Errors

| Error | Message | Recovery |
|-------|---------|----------|
| Missing manifest | `manifest.yaml not found in source directory` | Check source directory path |
| Invalid manifest | `Invalid manifest.yaml: <details>` | Fix manifest schema violations |
| Master key not found | `Master key not found. Run: conductor init` | Initialize Conductor |

### Import Errors

| Error | Message | Recovery |
|-------|---------|----------|
| Invalid package | `Not a valid .netapp file` | Check file format |
| Signature verification failed | `Signature verification failed - package may be tampered` | Verify source, rebuild package |
| Checksum mismatch | `Checksum mismatch: <file>` | Package corrupted, re-download |
| Missing files | `Missing files: <list>` | Package incomplete, re-download |
| Extra files | `Unexpected files: <list>` | Package contaminated, rebuild |

### Audit Warnings

```
⚠️  Plugin dns-external integrity violations:
   modified: ansible/playbook.yaml
   extra: terraform/custom.tf

Hint: If these modifications are intentional, add to allowlist:
   conductor plugin allowlist add dns-external --modified ansible/playbook.yaml
```

---

## Testing Strategy

### Unit Tests

```typescript
describe('Plugin Packaging', () => {
  it('builds package with valid xxHash checksums');
  it('signs package with HMAC-SHA256');
  it('verifies signature on import');
  it('detects modified files (xxHash mismatch)');
  it('detects missing files');
  it('detects extra files');
  it('respects integrity allowlist with wildcard patterns');
});
```

### Integration Tests

```bash
# Build and import workflow
conductor plugin build ./test-fixtures/sample-plugin/
conductor plugin import ./sample-plugin.netapp
conductor plugin audit sample-plugin

# Tampering detection
# (modify file after import, verify audit detects it)

# Allowlist workflow
conductor plugin allowlist add sample-plugin --modified test.yaml
conductor plugin audit sample-plugin  # Should not warn
```

---

## Benefits

1. **Tamper Detection** - Catch accidental or malicious modifications
2. **Completeness Verification** - Ensure no missing files after distribution
3. **Cleanliness Verification** - Detect unexpected files that shouldn't be there
4. **Ejector Button Support** - Allow users to customize via allowlist
5. **Foundation for Registry** - Package format supports future centralized distribution

---

## Future Enhancements (Post-Phase 0)

1. **GPG Signing** - Upgrade from HMAC to GPG for public key verification
2. **Plugin Registry** - Centralized distribution with version management
3. **Dependency Resolution** - Declare and auto-install plugin dependencies
4. **Version Pinning** - Lock plugins to specific versions
5. **Automated Updates** - Check for and apply plugin updates

---

## Implementation Priority

**HIGH PRIORITY** - Must implement before Phase 0 Part 3 (DNS External)

### Rationale
- Plugin integrity is foundational security feature
- Without it, no way to verify plugin authenticity
- Needed before distributing first "real" plugin (dns-external)
- Builds trust in plugin ecosystem from day one

### Estimated Scope
- 2-3 days implementation
- Database schema updates
- New CLI commands (build, import, audit, allowlist)
- Documentation updates

---

## Document History
- **2026-03-06:** Created - Extracted from POST_PHASE0_DESIGN_REVIEW.md
