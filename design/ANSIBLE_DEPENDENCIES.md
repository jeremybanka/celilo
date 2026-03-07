# Ansible Dependency Management

**Status:** Implementation Approved
**Author:** Claude & psbanka
**Date:** 2026-03-07
**Updated:** 2026-03-07 (unified implementation)

## Problem Statement

Ansible playbooks often depend on external collections (e.g., `community.general`, `ansible.posix`) for modules beyond Ansible's core. These collections are:

1. **Installed globally** - Per-user at `~/.ansible/collections/` or system-wide
2. **Not versioned side-by-side** - Only one version of a collection can be installed at a time
3. **Required for playbook execution** - Missing collections cause runtime failures
4. **Plugin-specific** - Different plugins may require different collections

### Example Problem Scenario

```yaml
# Plugin A (dns-external)
ansible:
  collections:
    - name: community.general
      version: ">=8.0.0"

# Plugin B (future-plugin)
ansible:
  collections:
    - name: community.general
      version: ">=9.0.0,<10.0.0"
```

**Without proper dependency management:**
- Plugin B's requirements might be incompatible with Plugin A
- Users discover conflicts only at playbook runtime
- Collections must be manually installed for each plugin
- No visibility into what's already installed

## Design Goals

1. **Automatic dependency resolution** - Conductor manages collection installation
2. **Early conflict detection** - Catch conflicts at plugin import time, not runtime
3. **No version conflicts** - Multiple plugins coexist with compatible versions
4. **Standard Ansible practices** - Use `requirements.yml` format and `ansible-galaxy` CLI
5. **Explicit over implicit** - Clear error messages explain what's needed and why
6. **Secure by default** - Verify checksums after installation

## Solution Architecture

### Unified Implementation (No Phases)

All dependency management features implemented together:

1. **Plugin manifest** declares Ansible collection dependencies
2. **Import-time validation** merges requirements and detects conflicts
3. **Automatic installation** via `ansible-galaxy collection install`
4. **Checksum verification** ensures integrity
5. **Caching** avoids redundant installations
6. **Generated documentation** (`requirements.yml`, `README.md`) for reference

### User Workflow

```bash
# 1. Import plugin - auto-checks conflicts and installs deps
conductor plugin import plugins/dns-external

# Conductor automatically:
# → Parses manifest: dns-external needs community.general >=8.0.0
# → Merges: with existing plugins' requirements
# → Conflict check: ✓ Compatible with existing plugins
# → Installing: ansible-galaxy collection install community.general
# → Verifying: checksum matches ansible-galaxy manifest
# → Caching: stores resolved version
# → Success: Plugin imported, dependencies installed

# 2. Import conflicting plugin - BLOCKED
conductor plugin import plugins/incompatible-plugin

# → Parses manifest: needs community.general >=10.0.0
# → Merges: with dns-external (>=8.0.0)
# → Conflict check: ✗ CONFLICT - dns-external requires <10.0.0
# ERROR: Cannot import plugin due to Ansible dependency conflict
#
#   Conflict: community.general
#     - dns-external requires: >=8.0.0,<10.0.0
#     - incompatible-plugin requires: >=10.0.0
#
#   No version satisfies both constraints.
#
#   Resolution:
#     1. Update dns-external to support newer versions
#     2. Use a different version of incompatible-plugin
#     3. Contact plugin authors about compatibility

# 3. Generate uses already-installed collections
conductor plugin generate dns-external
# → Collections already installed, generates playbook with requirements.yml reference
```

## Implementation Details

### 1. Plugin Manifest Declaration

Extend `manifest.yml` schema with `ansible.collections`:

```yaml
# plugins/dns-external/manifest.yml
name: DNS External
version: 1.0.0
description: External DNS server with WireGuard tunnel

ansible:
  collections:
    - name: community.general
      version: ">=8.0.0"
      modules_used:
        - timezone
      reason: "Required for system timezone configuration"

    - name: ansible.posix
      version: ">=1.5.0"
      modules_used:
        - firewalld
      reason: "Required for firewall management"

resources:
  - ansible/playbook.yml
  - ansible/inventory/
  # ...
```

**Schema fields:**
- `name` (required): Collection name (e.g., `community.general`)
- `version` (required): Version constraint using semver-style ranges
  - `>=8.0.0` - Minimum version (permissive, **recommended**)
  - `>=8.0.0,<10.0.0` - Range (use when compatibility breaks)
  - `==8.5.0` - Exact pin (avoid unless absolutely necessary)
- `modules_used` (optional): List of modules used from this collection
- `reason` (optional): Human-readable explanation for why this collection is needed

### 2. Version Constraint Guidelines

**For plugin authors:**

✅ **Good - Permissive minimum:**
```yaml
collections:
  - name: community.general
    version: ">=8.0.0"
    reason: "Uses timezone module (available since 8.0)"
```

✅ **Acceptable - Known breaking change:**
```yaml
collections:
  - name: community.general
    version: ">=8.0.0,<10.0.0"
    reason: "timezone module API changed incompatibly in 10.0"
```

❌ **Avoid - Unnecessary restriction:**
```yaml
collections:
  - name: community.general
    version: "==8.5.0"
    reason: "Works with this version"  # Too restrictive!
```

**Rationale:** Permissive constraints allow multiple plugins to coexist. Only add upper bounds when there are actual breaking changes.

### 3. Version Constraint Merging

When importing a plugin, Conductor merges all Ansible collection requirements:

**Example 1: Compatible constraints (✓ Success)**
```
Existing: dns-external requires community.general >=8.0.0
New:      homebridge requires community.general >=9.0.0

Merged:   community.general >=9.0.0
Result:   ✓ Compatible - version 9.0+ satisfies both
```

**Example 2: Range overlap (✓ Success)**
```
Existing: plugin-a requires community.general >=8.0.0,<10.0.0
New:      plugin-b requires community.general >=9.0.0,<11.0.0

Merged:   community.general >=9.0.0,<10.0.0
Result:   ✓ Compatible - versions 9.0-9.x satisfy both
```

**Example 3: Conflict (✗ Blocked)**
```
Existing: plugin-a requires community.general >=8.0.0,<9.0.0
New:      plugin-b requires community.general >=9.0.0

Merged:   CONFLICT - no intersection
Result:   ✗ Import blocked with clear error message
```

### 4. Import-Time Dependency Resolution

During `conductor plugin import`:

```typescript
async function importPlugin(pluginPath: string): Promise<void> {
  // 1. Parse and validate manifest
  const manifest = await parseManifest(pluginPath);

  // 2. Get all existing plugins' Ansible requirements
  const existingRequirements = await getAllAnsibleRequirements();

  // 3. Merge new plugin's requirements with existing
  const mergeResult = mergeAnsibleRequirements(
    [...existingRequirements, ...manifest.ansible?.collections || []]
  );

  // 4. Check for conflicts - HARD ERROR if any exist
  if (!mergeResult.success) {
    throw new DependencyConflictError(
      `Cannot import ${manifest.id}: Ansible dependency conflicts detected`,
      mergeResult.conflicts
    );
  }

  // 5. Install/update collections to satisfy merged requirements
  await installAnsibleCollections(mergeResult.resolved);

  // 6. Verify checksums
  await verifyCollectionChecksums(mergeResult.resolved);

  // 7. Update cache
  await updateDependencyCache(manifest.id, mergeResult.resolved);

  // 8. Complete plugin import
  await copyPluginFiles(pluginPath);
  await insertPluginToDb(manifest);
}
```

### 5. Automatic Collection Installation

```typescript
async function installAnsibleCollections(
  requirements: CollectionRequirement[]
): Promise<void> {
  // Check what's already installed
  const installed = await getInstalledCollections();

  // Determine what needs to be installed/upgraded
  const toInstall = requirements.filter(req => {
    const current = installed[req.name];
    if (!current) return true; // Not installed

    // Check if current version satisfies requirement
    return !satisfiesConstraint(current.version, req.versionConstraint);
  });

  if (toInstall.length === 0) {
    console.log('✓ All required Ansible collections already installed');
    return;
  }

  // Install/upgrade collections
  console.log(`Installing ${toInstall.length} Ansible collections...`);

  for (const req of toInstall) {
    console.log(`  - ${req.name} ${req.versionConstraint}`);

    // Run ansible-galaxy collection install
    await exec(
      `ansible-galaxy collection install "${req.name}:${req.versionConstraint}"`,
      { stdio: 'pipe' }
    );
  }

  console.log('✓ Ansible collections installed successfully');
}
```

### 6. Checksum Verification

After installing collections, verify integrity:

```typescript
async function verifyCollectionChecksums(
  requirements: CollectionRequirement[]
): Promise<void> {
  for (const req of requirements) {
    const installedPath = getCollectionPath(req.name);
    const manifestPath = join(installedPath, 'MANIFEST.json');

    // Read Ansible Galaxy manifest
    const manifest = JSON.parse(await readFile(manifestPath, 'utf-8'));

    // Verify files match checksums in manifest
    const files = manifest.file_manifest_file?.files || [];

    for (const file of files) {
      const filePath = join(installedPath, file.name);
      const actualChecksum = await sha256File(filePath);

      if (actualChecksum !== file.chksum_sha256) {
        throw new ChecksumMismatchError(
          `Collection ${req.name} checksum mismatch: ${file.name}`
        );
      }
    }
  }

  console.log('✓ Collection checksums verified');
}
```

### 7. Dependency Cache

Store resolved dependencies to avoid redundant work:

```typescript
interface DependencyCache {
  lastUpdated: string; // ISO timestamp
  plugins: Record<string, CollectionRequirement[]>; // plugin id → requirements
  installed: Record<string, InstalledCollection>; // collection name → installed info
}

interface InstalledCollection {
  version: string; // e.g., "9.2.0"
  installedAt: string; // ISO timestamp
  checksumVerified: boolean;
}

// Example cache:
{
  "lastUpdated": "2026-03-07T10:30:00Z",
  "plugins": {
    "dns-external": [
      {
        "name": "community.general",
        "version": ">=8.0.0",
        "reason": "Required for system timezone configuration"
      }
    ],
    "homebridge": []
  },
  "installed": {
    "community.general": {
      "version": "9.2.0",
      "installedAt": "2026-03-07T10:30:00Z",
      "checksumVerified": true
    }
  }
}
```

**Cache location:** `~/.conductor/ansible-deps-cache.json`

**Cache invalidation:**
- Plugin imported/removed
- Plugin manifest changed
- Collection manually removed from disk
- User runs `conductor ansible install-deps --force` (future enhancement)

### 8. Generated Documentation

Even though Conductor auto-installs collections, still generate reference documentation:

#### requirements.yml (per-plugin)

```yaml
# generated/<plugin-id>/ansible/requirements.yml
---
# Ansible collection dependencies for dns-external
# Generated by Conductor v1.0.0 on 2026-03-07
#
# NOTE: These collections are automatically installed by Conductor
# during plugin import. This file is provided for reference and
# for manual installation if needed.
#
# Manual install command:
#   ansible-galaxy collection install -r requirements.yml

collections:
  - name: community.general
    version: ">=8.0.0"

  - name: ansible.posix
    version: ">=1.5.0"
```

#### README.md (per-plugin)

```markdown
# DNS External - Ansible Configuration

## Prerequisites

This playbook requires Ansible collections that were automatically installed by Conductor:

- `community.general` (>=8.0.0) - System timezone configuration
- `ansible.posix` (>=1.5.0) - Firewall management

### Manual Installation (if needed)

If running this playbook outside of Conductor, install dependencies manually:

```bash
ansible-galaxy collection install -r requirements.yml
```

### Verify Installation

```bash
ansible-galaxy collection list
```

You should see:
- community.general (version 8.0.0 or higher)
- ansible.posix (version 1.5.0 or higher)

## Running the Playbook

```bash
# Check syntax
ansible-playbook --syntax-check -i inventory playbook.yml

# Run playbook
ansible-playbook -i inventory playbook.yml
```

## Troubleshooting

**Error: "couldn't resolve module/action 'community.general.timezone'"**

This means required collections are missing. Reinstall with:

```bash
ansible-galaxy collection install -r requirements.yml
```

**Checksum verification failed**

Collections may be corrupted. Remove and reinstall:

```bash
ansible-galaxy collection remove community.general
conductor plugin remove dns-external
conductor plugin import plugins/dns-external
```
```

## Error Handling

### Conflict Detection Errors

When a conflict is detected during import, provide clear actionable error:

```
ERROR: Cannot import plugin 'future-plugin'

Ansible dependency conflict detected:

  Collection: community.general
    - dns-external (v1.0.0) requires: >=8.0.0,<10.0.0
    - future-plugin (v2.0.0) requires: >=10.0.0

  No version of community.general satisfies both constraints.

Resolution options:

  1. Update dns-external plugin:
     Check if a newer version supports community.general 10.x:
       conductor plugin search dns-external
       conductor plugin update dns-external

  2. Use older version of future-plugin:
     Check if an older version has compatible dependencies:
       conductor plugin search future-plugin
       conductor plugin import future-plugin@1.0.0

  3. Contact plugin authors:
     Report compatibility issue so plugin authors can update
     dependencies to be more permissive.

  4. Run plugins separately (not recommended):
     Set up separate Conductor instances for incompatible plugins.

For more information, see:
  https://docs.conductor.example.com/ansible-dependencies
```

### Installation Errors

If `ansible-galaxy` command fails:

```
ERROR: Failed to install Ansible collection 'community.general'

ansible-galaxy output:
  ERROR! Unknown error when attempting to call Galaxy at 'https://galaxy.ansible.com/api/'

This could be caused by:
  - Network connectivity issues
  - ansible-galaxy.com is down
  - Ansible is not installed or not in PATH

Troubleshooting:
  1. Check network connectivity:
       curl https://galaxy.ansible.com/api/

  2. Verify Ansible is installed:
       ansible-galaxy --version

  3. Try manual installation:
       ansible-galaxy collection install community.general

  4. Check Ansible configuration:
       ansible-config dump | grep GALAXY

For more help, see:
  https://docs.conductor.example.com/troubleshooting/ansible-collections
```

### Checksum Verification Errors

If checksums don't match:

```
ERROR: Collection integrity check failed

Collection 'community.general' version 9.2.0 failed checksum verification:
  File: plugins/modules/timezone.py
  Expected: sha256:abc123...
  Actual:   sha256:def456...

This could indicate:
  - Corrupted download
  - Tampered collection files
  - Disk corruption

Recommended action:
  Remove and reinstall the collection:
    ansible-galaxy collection remove community.general
    conductor plugin remove dns-external
    conductor plugin import plugins/dns-external

If problem persists, report a security issue:
  https://github.com/ansible/ansible/security
```

## Implementation Checklist

### Core Implementation

- [ ] **Manifest schema extension**
  - [ ] Add `ansible.collections` schema definition
  - [ ] Validate collection name format (namespace.name)
  - [ ] Validate version constraints (semver syntax)
  - [ ] Update manifest validator

- [ ] **Version constraint parser**
  - [ ] Parse semver ranges: `>=X.Y.Z`, `>=X.Y.Z,<A.B.C`, `==X.Y.Z`
  - [ ] Implement constraint intersection algorithm
  - [ ] Handle edge cases (empty constraints, wildcards)

- [ ] **Dependency merger**
  - [ ] Collect requirements from all imported plugins
  - [ ] Merge constraints by collection name
  - [ ] Detect conflicts (no valid intersection)
  - [ ] Generate merged requirements list

- [ ] **Import-time validation**
  - [ ] Integrate dependency check into plugin import flow
  - [ ] Block import on conflicts (hard error, no --force)
  - [ ] Generate clear error messages with resolution steps
  - [ ] Update database only after successful dependency resolution

- [ ] **Automatic installation**
  - [ ] Execute `ansible-galaxy collection install` commands
  - [ ] Handle already-installed collections (check versions)
  - [ ] Parse ansible-galaxy output for errors
  - [ ] Show progress indicators for long installs

- [ ] **Checksum verification**
  - [ ] Read MANIFEST.json from installed collections
  - [ ] Verify SHA256 checksums for all files
  - [ ] Report which files failed verification
  - [ ] Fail import if verification fails

- [ ] **Dependency cache**
  - [ ] Create cache file structure
  - [ ] Store plugin requirements and installed collections
  - [ ] Update cache on import/remove
  - [ ] Use cache to skip redundant installs

- [ ] **Documentation generation**
  - [ ] Generate `requirements.yml` per plugin
  - [ ] Generate `ansible/README.md` per plugin
  - [ ] Include installation instructions
  - [ ] Reference auto-installed collections

### CLI Integration

- [ ] Update `conductor plugin import` output
  - [ ] Show "Checking Ansible dependencies..."
  - [ ] Show "Installing collections..." with progress
  - [ ] Show "Verifying checksums..."
  - [ ] Summary: "✓ Installed N collections"

- [ ] Update `conductor plugin remove`
  - [ ] Check if other plugins still need collections
  - [ ] Optionally clean up unused collections
  - [ ] Update dependency cache

- [ ] Update `conductor plugin list`
  - [ ] Show Ansible collection requirements per plugin
  - [ ] Indicate if collections are installed

### Testing

#### Unit Tests

- [ ] **Version constraint parser**
  - [ ] Parse `>=X.Y.Z` correctly
  - [ ] Parse ranges `>=X.Y.Z,<A.B.C`
  - [ ] Parse exact pins `==X.Y.Z`
  - [ ] Reject invalid formats
  - [ ] Handle edge cases (missing parts, wildcards)

- [ ] **Constraint intersection**
  - [ ] Merge compatible minimums (`>=8.0.0` + `>=9.0.0` → `>=9.0.0`)
  - [ ] Find range overlaps (`>=8.0.0,<10.0.0` + `>=9.0.0,<11.0.0` → `>=9.0.0,<10.0.0`)
  - [ ] Detect conflicts (`>=8.0.0,<9.0.0` + `>=9.0.0` → CONFLICT)
  - [ ] Handle exact pins (`==8.5.0` + `==9.0.0` → CONFLICT)

- [ ] **Dependency merger**
  - [ ] Group requirements by collection name
  - [ ] Merge multiple plugins' requirements
  - [ ] Detect multi-way conflicts (3+ plugins)
  - [ ] Preserve metadata (reason, modules_used)

- [ ] **Checksum verification**
  - [ ] Calculate SHA256 correctly
  - [ ] Match against MANIFEST.json
  - [ ] Handle missing manifest
  - [ ] Handle missing files

#### Integration Tests

- [ ] **Import with dependencies**
  - [ ] Import dns-external with community.general
  - [ ] Verify collections installed
  - [ ] Verify requirements.yml generated
  - [ ] Verify README.md generated
  - [ ] Verify cache updated

- [ ] **Conflict detection**
  - [ ] Import first plugin successfully
  - [ ] Import conflicting plugin (should fail)
  - [ ] Verify error message clarity
  - [ ] Verify first plugin unaffected
  - [ ] Verify database unchanged

- [ ] **Compatible plugins**
  - [ ] Import plugin A (>=8.0.0)
  - [ ] Import plugin B (>=9.0.0)
  - [ ] Verify merged to >=9.0.0
  - [ ] Verify single install (not duplicate)

- [ ] **Checksum verification**
  - [ ] Import plugin with valid collections
  - [ ] Verify checksums pass
  - [ ] Simulate corrupted file
  - [ ] Verify import fails with clear error

- [ ] **Cache behavior**
  - [ ] Import plugin, check cache created
  - [ ] Import same plugin again, verify no reinstall
  - [ ] Remove plugin, verify cache updated
  - [ ] Manually delete collection, verify reinstalls

- [ ] **Edge cases**
  - [ ] Import plugin with no Ansible dependencies
  - [ ] Import with missing ansible.collections in manifest
  - [ ] Import when ansible-galaxy not in PATH
  - [ ] Import when offline (no network)

#### Manual Testing

- [ ] Import dns-external and verify `ansible-galaxy collection list` shows community.general
- [ ] Generate dns-external and run `ansible-lint` (should pass with collections installed)
- [ ] Import second plugin requiring same collection (should skip reinstall)
- [ ] Import conflicting plugin (should block with clear error)
- [ ] Remove plugin and verify collections still present (if other plugins need them)

## Security Considerations

### 1. Supply Chain Attacks

**Risk:** Malicious collections from ansible-galaxy.com

**Mitigations:**
- ✅ Checksum verification after download (implemented)
- ✅ Use HTTPS for all galaxy.ansible.com requests
- 🔮 Future: Support private Ansible Galaxy servers
- 🔮 Future: Collection signature verification (if Ansible adds this)

**Best practices for users:**
- Review collection code before first use
- Pin exact versions in production (`==X.Y.Z`)
- Monitor Ansible security advisories

### 2. Arbitrary Code Execution

**Risk:** Collections contain Python code that executes during playbook runs

**Mitigations:**
- Plugin authors should review collection code
- Generated playbooks run with minimal privileges
- Ansible's built-in sandboxing (when enabled)

**Best practices:**
- Use well-known, widely-used collections (community.general, ansible.posix)
- Audit collection code before deploying to production
- Use Ansible's `--check` mode for testing

### 3. Privilege Escalation

**Risk:** Playbooks may require sudo/root access

**Mitigations:**
- Document required privileges clearly in README
- Use Ansible's `become` sparingly
- Principle of least privilege

**Not Conductor's responsibility:**
- Validating what privileges playbooks need
- Auditing collection module code
- Runtime sandboxing (Ansible's job)

## Migration Path

### For Existing Plugins

Plugins without `ansible.collections` in manifest:

1. **No breaking changes** - Existing plugins continue to work
2. **Add dependencies** - Plugin authors can add `ansible.collections` to manifest.yml
3. **Regenerate** - Run `conductor plugin generate` to get new requirements.yml/README.md
4. **Users reinstall** - Users can remove and re-import plugins to trigger dependency installation

### For Users

No action required:
- Existing plugins work as before
- New plugins auto-install dependencies
- Existing manually-installed collections are detected and reused

## Alternative Designs Considered

### 1. Generate requirements.yml only (no auto-install)

**Rejected because:**
- User friction - users must remember to run `ansible-galaxy` command
- Late conflict detection - conflicts discovered at runtime, not import time
- Inconsistent state - collections out of sync with plugins

### 2. Install collections per-plugin in isolated directories

**Rejected because:**
- Wastes disk space (duplicate collections)
- Non-standard Ansible practice
- Complex environment variable management (`ANSIBLE_COLLECTIONS_PATH`)
- Harder to debug

### 3. Support `--force` flag to override conflicts

**Rejected because:**
- Leads to broken state - plugins won't work correctly
- Hides underlying issues
- Users expect Conductor to "just work"

### 4. Defer conflict checking until playbook execution

**Rejected because:**
- Late error - waste user's time
- Unclear which plugin to blame
- Can't automatically resolve

## Future Enhancements

Items deferred to `FUTURE_IDEAS.md`:

### Lock Files

Generate `requirements-lock.yml` with exact resolved versions:

```yaml
# requirements-lock.yml
collections:
  - name: community.general
    version: "9.2.0"  # Exact version installed
    installed_at: "2026-03-07T10:30:00Z"
    checksum: "sha256:abc123..."
```

Benefits:
- Reproducible installations
- Detect unexpected version changes
- Rollback to known-good state

### Private Ansible Galaxy Servers

Support `ANSIBLE_GALAXY_SERVER_LIST` environment variable:

```bash
export ANSIBLE_GALAXY_SERVER_LIST="https://my-galaxy.example.com"
conductor plugin import plugins/internal-plugin
```

Benefits:
- Enterprise/internal collections
- Offline installations
- Collection proxying/caching

### Collection Signature Verification

If Ansible adds collection signing:
- Verify signatures in addition to checksums
- Require signatures for production deployments
- Maintain trusted publisher list

### Dependency Update Command

```bash
# Check for collection updates
conductor ansible check-updates

# Update all collections to latest compatible versions
conductor ansible update

# Update specific collection
conductor ansible update community.general
```

### Conflict Resolution UI

Interactive resolution of conflicts:

```bash
conductor plugin import plugins/future-plugin
# CONFLICT detected

? How would you like to resolve this conflict?
  1. Update dns-external to support newer versions (recommended)
  2. Use older version of future-plugin
  3. Cancel import
  > 1

Checking for dns-external updates...
Found dns-external v1.1.0 with compatible dependencies.
Update dns-external? (y/n) y
```

## Related Design Documents

- [TECHNICAL_DESIGN_ANSIBLE_GENERATION.md](./TECHNICAL_DESIGN_ANSIBLE_GENERATION.md) - Ansible generation architecture and variable resolution strategy
- [TECHNICAL_DESIGN_PLUGIN_LIFECYCLE.md](./TECHNICAL_DESIGN_PLUGIN_LIFECYCLE.md) - Plugin manifest format and lifecycle management
- [INTEGRATION_TESTS.md](../conductor/backend/INTEGRATION_TESTS.md) - Testing strategy including Ansible validation

## References

- [Ansible Galaxy Requirements](https://docs.ansible.com/ansible/latest/galaxy/user_guide.html#install-multiple-collections-with-a-requirements-file)
- [Ansible Collections](https://docs.ansible.com/ansible/latest/collections_guide/index.html)
- [Semantic Versioning](https://semver.org/)
- [npm semver ranges](https://docs.npmjs.com/cli/v6/using-npm/semver)

## Document History

- 2026-03-07: Initial design with three-phase approach
- 2026-03-07: Updated to unified implementation (all features in Phase 0)
