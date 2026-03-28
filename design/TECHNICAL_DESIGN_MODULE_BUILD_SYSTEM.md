# Module Build System Design

**Status:** 📝 Planning
**Created:** 2026-03-07
**Context:** Phase 0 Part 4 - Caddy module requires custom binary compilation

---

## Problem Statement

Some modules require building custom software binaries before deployment. Example: **Caddy Web Server** needs to be compiled with custom DNS provider modules (RFC2136 for ACME DNS-01 challenges).

**Requirements:**
- Build on management server (where Conductor runs)
- Cross-compile for target architecture (typically amd64)
- Reproducible builds (deterministic environment)
- Module-specific build instructions
- Build artifacts must be available for Ansible deployment

---

## Design Principles

### 1. Nix-Based Build Environment

Modules can provide a `flake.nix` file to define their build environment. Conductor detects this and uses Nix to create isolated, reproducible build environments.

**Why Nix:**
- Fully reproducible builds
- Isolated environments (no system dependency conflicts)
- Declarative dependencies (Go toolchain, build tools)
- Works across platforms (macOS, Linux)
- Same environment for development and production

### 2. Ansible Performs the Build

Once Nix provides the environment, **Ansible playbooks execute the actual build steps**. This keeps build logic in familiar infrastructure-as-code format.

**Why Ansible:**
- Existing infrastructure automation tool
- Idempotent operations (skip builds if artifact exists)
- Clear task sequencing
- Platform detection (detect architecture, OS)
- Error handling and validation

### 3. Build Artifacts Managed by Module

Build artifacts (compiled binaries, packages) are stored in a well-known location and referenced by the deployment playbook.

---

## Architecture

### Module Structure with Build System

```
modules/caddy/
├── manifest.yml              # Module metadata (includes build: section)
├── flake.nix                 # Nix environment definition (optional)
├── build/
│   ├── playbook.yml          # Ansible playbook to execute build
│   └── files/
│       └── build.sh          # Optional: Complex build scripts
├── terraform/
│   └── main.tf.tpl
└── ansible/
    ├── playbook.yml          # Deployment playbook
    └── roles/
        └── caddy/
            └── tasks/main.yml  # References build artifact
```

### Manifest Build Section

```yaml
id: caddy
name: Caddy Web Server
version: 1.0.0

build:
  required: true
  environment: nix  # Use Nix flake for environment
  playbook: build/playbook.yml
  artifacts:
    - path: ~/caddy-build/caddy-linux-amd64
      arch: amd64
      os: linux
```

**Fields:**
- `required`: Boolean - whether build is mandatory
- `environment`: `"nix"` | `"system"` - Use Nix flake or system environment
- `playbook`: Path to Ansible playbook for build steps
- `artifacts`: List of expected build outputs with target platform

---

## Caddy Build System Example

### 1. flake.nix (Nix Environment)

```nix
{
  description = "Caddy build environment with Go toolchain";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
  };

  outputs = { self, nixpkgs }:
    let
      system = "x86_64-linux";  # Management server architecture
      pkgs = import nixpkgs { inherit system; };
    in
    {
      devShells.${system}.default = pkgs.mkShell {
        buildInputs = with pkgs; [
          go_1_23
          git
          curl
        ];

        shellHook = ''
          echo "Caddy build environment ready"
          echo "Go version: $(go version)"
          export GOPATH=$HOME/go
          export PATH=$GOPATH/bin:$PATH
        '';
      };
    };
}
```

### 2. build/playbook.yml (Build Steps)

```yaml
---
- name: Build Caddy with RFC2136 DNS provider
  hosts: localhost
  connection: local
  gather_facts: true

  vars:
    go_install_dir: "{{ lookup('env', 'HOME') }}/.local/go"
    caddy_build_dir: "{{ lookup('env', 'HOME') }}/caddy-build"
    xcaddy_path: "{{ lookup('env', 'HOME') }}/go/bin/xcaddy"

  tasks:
    - name: Ensure build directory exists
      ansible.builtin.file:
        path: "{{ caddy_build_dir }}"
        state: directory
        mode: "0755"

    - name: Check if xcaddy is installed
      ansible.builtin.stat:
        path: "{{ xcaddy_path }}"
      register: xcaddy_binary

    - name: Install xcaddy
      ansible.builtin.shell:
        cmd: "go install github.com/caddyserver/xcaddy/cmd/xcaddy@latest"
        creates: "{{ xcaddy_path }}"
      environment:
        GOPATH: "{{ lookup('env', 'HOME') }}/go"
        PATH: "{{ go_install_dir }}/bin:{{ lookup('env', 'PATH') }}"
      when: not xcaddy_binary.stat.exists

    - name: Build Caddy for Linux amd64 (server deployment)
      ansible.builtin.shell:
        cmd: >
          {{ xcaddy_path }} build
          --with github.com/caddy-dns/rfc2136
          --output {{ caddy_build_dir }}/caddy-linux-amd64
        creates: "{{ caddy_build_dir }}/caddy-linux-amd64"
      environment:
        GOPATH: "{{ lookup('env', 'HOME') }}/go"
        PATH: "{{ go_install_dir }}/bin:{{ lookup('env', 'PATH') }}"
        GOOS: linux
        GOARCH: amd64

    - name: Verify Caddy binary was built
      ansible.builtin.stat:
        path: "{{ caddy_build_dir }}/caddy-linux-amd64"
      register: caddy_binary

    - name: Fail if Caddy binary not found
      ansible.builtin.fail:
        msg: "Caddy binary was not built successfully"
      when: not caddy_binary.stat.exists

    - name: Display build completion
      ansible.builtin.debug:
        msg: "Caddy built successfully at {{ caddy_build_dir }}/caddy-linux-amd64"
```

### 3. ansible/roles/caddy/tasks/main.yml (Deployment References Artifact)

```yaml
---
- name: Deploy custom Caddy binary with RFC2136 support
  ansible.builtin.copy:
    src: "{{ lookup('env', 'HOME') }}/caddy-build/caddy-linux-amd64"
    dest: /usr/bin/caddy
    owner: root
    group: root
    mode: "0755"
  notify: Restart caddy
```

---

## Build Workflow

### 1. Module Import

When user imports a module with `build.required: true`:

```bash
conductor module import /path/to/modules/caddy
```

**Conductor checks:**
1. Does `flake.nix` exist?
2. Does `build/playbook.yml` exist?
3. Are build requirements specified in manifest?

**Output:**
```
✓ Imported module: caddy
ℹ Module requires build step before deployment
  Run: conductor module build caddy
```

### 2. Module Build

User triggers build explicitly:

```bash
conductor module build caddy
```

**Conductor executes:**

1. **Enter Nix environment** (if `environment: nix`):
   ```bash
   cd modules/caddy
   nix develop
   ```

2. **Run build playbook**:
   ```bash
   ansible-playbook build/playbook.yml
   ```

3. **Verify artifacts**:
   - Check that all `build.artifacts` exist
   - Validate file permissions, architecture

4. **Record build metadata**:
   ```sql
   INSERT INTO module_builds (
     module_id, version, built_at, artifacts, status
   ) VALUES (
     'caddy', '1.0.0', unixepoch(), '["~/caddy-build/caddy-linux-amd64"]', 'success'
   );
   ```

**Output:**
```
Building caddy module...
✓ Nix environment initialized
✓ Build playbook completed
✓ Artifact verified: ~/caddy-build/caddy-linux-amd64 (amd64/linux)
✓ Build successful
```

### 3. Module Generation

When generating deployment artifacts:

```bash
conductor module generate caddy
```

**Conductor checks:**
1. Has module been built? (query `module_builds` table)
2. Are all required artifacts present?
3. If not: error with message to run `conductor module build caddy`

### 4. Module Deployment

Ansible playbook copies build artifact to target server:

```bash
conductor module deploy caddy
```

Deployment playbook references `~/caddy-build/caddy-linux-amd64` and copies it to `/usr/bin/caddy` on target container.

---

## Database Schema

### module_builds Table

```sql
CREATE TABLE module_builds (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  module_id TEXT NOT NULL,
  version TEXT NOT NULL,
  built_at INTEGER NOT NULL DEFAULT (unixepoch()),
  artifacts TEXT NOT NULL,  -- JSON array of artifact paths
  environment TEXT,         -- 'nix' or 'system'
  status TEXT NOT NULL,     -- 'success', 'failed', 'in_progress'
  build_log TEXT,           -- Build output for debugging
  FOREIGN KEY (module_id) REFERENCES modules(id) ON DELETE CASCADE
);

CREATE INDEX idx_module_builds_module_id ON module_builds(module_id);
```

---

## Implementation Tasks

### Task 1: Extend Manifest Schema

**File:** `src/manifest/schema.ts`

**Add:**
```typescript
export const BuildConfigSchema = z.object({
  required: z.boolean(),
  environment: z.enum(['nix', 'system']).optional(),
  playbook: z.string(),  // Path to build playbook
  artifacts: z.array(z.object({
    path: z.string(),
    arch: z.string(),
    os: z.string(),
  })),
});

export const ModuleManifestSchema = z.object({
  // ... existing fields
  build: BuildConfigSchema.optional(),
});
```

### Task 2: Database Migration

**File:** `src/db/migrations/NNNN_add_module_builds.ts`

```typescript
export async function up(db: Database): Promise<void> {
  db.exec(`
    CREATE TABLE module_builds (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      module_id TEXT NOT NULL,
      version TEXT NOT NULL,
      built_at INTEGER NOT NULL DEFAULT (unixepoch()),
      artifacts TEXT NOT NULL,
      environment TEXT,
      status TEXT NOT NULL,
      build_log TEXT,
      FOREIGN KEY (module_id) REFERENCES modules(id) ON DELETE CASCADE
    );

    CREATE INDEX idx_module_builds_module_id ON module_builds(module_id);
  `);
}
```

### Task 3: Build Service

**File:** `src/services/module-build.ts` (new)

**Functions:**
```typescript
export interface BuildResult {
  success: boolean;
  artifacts: string[];
  buildLog: string;
  error?: string;
}

export async function buildModule(
  moduleId: string,
  db: Database
): Promise<BuildResult>;

export async function verifyBuildArtifacts(
  moduleId: string,
  expectedArtifacts: BuildArtifact[]
): Promise<boolean>;

export async function getModuleBuildStatus(
  moduleId: string,
  db: Database
): Promise<BuildStatus | null>;
```

**Implementation:**
1. Check if module has `build` section in manifest
2. Change to module directory
3. If `environment: nix`, run build inside `nix develop`
4. Execute `ansible-playbook build/playbook.yml`
5. Verify artifacts exist
6. Record build metadata in database

### Task 4: CLI Command

**File:** `src/cli/commands/module-build.ts` (new)

```typescript
export const moduleBuildCommand = new Command()
  .name('build')
  .description('Build module from source (if required)')
  .argument('<module-id>', 'Module identifier')
  .action(async (moduleId: string) => {
    const db = await getDatabase();
    const module = await getModule(moduleId, db);

    if (!module.manifest.build?.required) {
      console.log(`Module ${moduleId} does not require build step`);
      return;
    }

    console.log(`Building ${moduleId}...`);
    const result = await buildModule(moduleId, db);

    if (result.success) {
      console.log(`✓ Build successful`);
      console.log(`Artifacts:`);
      result.artifacts.forEach(a => console.log(`  - ${a}`));
    } else {
      console.error(`✗ Build failed: ${result.error}`);
      console.error(result.buildLog);
      process.exit(1);
    }
  });
```

### Task 5: Update Generation Command

**File:** `src/cli/commands/module-generate.ts`

**Add check before generation:**
```typescript
const manifest = await readManifest(modulePath);

if (manifest.build?.required) {
  const buildStatus = await getModuleBuildStatus(moduleId, db);

  if (!buildStatus || buildStatus.status !== 'success') {
    throw new Error(
      `Module ${moduleId} requires build step. Run: conductor module build ${moduleId}`
    );
  }

  // Verify artifacts still exist
  const artifactsValid = await verifyBuildArtifacts(
    moduleId,
    manifest.build.artifacts
  );

  if (!artifactsValid) {
    throw new Error(
      `Build artifacts missing or invalid. Rebuild: conductor module build ${moduleId}`
    );
  }
}
```

---

## User Experience

### First-Time Module Installation

```bash
# Import module with build requirement
$ conductor module import /path/to/modules/caddy

✓ Imported module: caddy
ℹ Module requires build step before deployment
  Run: conductor module build caddy

# Build module
$ conductor module build caddy

Building caddy module...
ℹ Entering Nix environment (flake.nix detected)...
✓ Nix environment initialized
Running build playbook...
  → Installing xcaddy...
  → Building Caddy with RFC2136 provider...
  → Cross-compiling for Linux amd64...
✓ Build playbook completed
✓ Artifact verified: ~/caddy-build/caddy-linux-amd64 (48.2 MB)
✓ Build successful

# Configure module (zero config with Phase 0 Part 4 simplifications!)
$ conductor module configure caddy

✓ Auto-allocated VMID: 2110
✓ Auto-allocated IP: 10.0.10.10/24
✓ Hostname set: www (from public_web capability)
✓ Zone set: dmz (required by public_web)
✓ Configuration complete

# Generate deployment artifacts
$ conductor module generate caddy

✓ Build artifacts validated
Generating Terraform...
Generating Ansible...
✓ Generation complete

# Deploy
$ conductor module deploy caddy
```

### Rebuild After Code Change

```bash
# Update module
$ git -C modules/caddy pull

# Rebuild
$ conductor module build caddy

Building caddy module...
ℹ Existing build artifacts found, rebuilding...
✓ Build successful

# Regenerate and redeploy
$ conductor module generate caddy
$ conductor module deploy caddy
```

---

## Benefits

### For Module Authors

- **Standard build pattern** - Nix + Ansible workflow
- **Reproducible** - Same environment every time
- **Cross-platform** - Works on developer Mac, management Linux server
- **Testable** - Can run builds locally before distribution

### For Users

- **Automated** - One command builds everything
- **Verifiable** - Clear artifacts and build logs
- **Safe** - Isolated Nix environment prevents system pollution
- **Transparent** - Build playbook shows exactly what's happening

---

## Limitations and Future Enhancements

### Phase 0 Limitations

- **Single architecture target** - Only builds for Linux amd64
- **No caching** - Rebuilds from scratch each time
- **No distributed builds** - Must run on management server
- **Manual rebuild** - User must trigger rebuild after module updates

### Phase 1 Enhancements

- **Build cache** - Store intermediate build artifacts
- **Multi-arch builds** - ARM64, other architectures
- **Remote builds** - Offload to build servers
- **Auto-rebuild detection** - Rebuild when source changes
- **Build artifact registry** - Share pre-built binaries

---

## Security Considerations

### 1. Build Environment Isolation

**Risk:** Malicious build scripts could compromise management server

**Mitigation:**
- Nix provides isolated environment (no access to system)
- Build playbooks run with limited privileges
- Artifacts stored in user home directory (not system paths)

### 2. Artifact Integrity

**Risk:** Build artifacts could be tampered with

**Mitigation:**
- Record SHA256 checksums in `module_builds` table
- Verify checksums before deployment
- Phase 1: Add digital signatures to build artifacts

### 3. Source Trust

**Risk:** Module source code could contain malicious build instructions

**Mitigation:**
- Users must trust module source (same as any IaC)
- Phase 1: Module signing and verification
- Phase 1: Community review for public modules

---

## Related Documents

- [PHASE0_PART4_IMPLEMENTATION_PLAN.md](./PHASE0_PART4_IMPLEMENTATION_PLAN.md) - Caddy module implementation
- [TECHNICAL_DESIGN_MODULE_LIFECYCLE.md](./TECHNICAL_DESIGN_MODULE_LIFECYCLE.md) - Module lifecycle management
- [MODULE_DEVELOPMENT_GUIDE.md](./MODULE_DEVELOPMENT_GUIDE.md) - Module authoring guide

---

## Document History

- **2026-03-07:** Created - Module build system design for Caddy and future modules
