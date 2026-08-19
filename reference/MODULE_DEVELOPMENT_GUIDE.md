# Module Development Guide

## Status
🚧 **DRAFT** - Not yet reviewed

## Document Purpose

This is a comprehensive guide for developers creating Celilo modules.

Covers:
1. **Getting Started**: Module structure and minimal example
2. **Manifest Reference**: Complete manifest.yaml documentation
3. **Variable System**: How to declare and use variables
4. **Capability System**: Providing and requiring capabilities
5. **Function Calls**: Exposing and calling cross-module functions
6. **UI Development**: Creating module UIs
7. **Testing**: How to test your module
8. **Best Practices**: Common patterns and anti-patterns

## Related Documents
- [Module Lifecycle](./TECHNICAL_DESIGN_MODULE_LIFECYCLE.md) - How modules are installed
- [UI/Frontend Architecture](./TECHNICAL_DESIGN_UI_FRONTEND.md) - UI integration details
- [E2E Test Environment](../packages/e2e/README.md) - End-to-end testing setup

## Module Categories

Celilo modules fall into three categories based on how they interact with infrastructure:

| Category | Description | `resources` section | Terraform | Ansible | Examples |
|---|---|---|---|---|---|
| **Full Infrastructure** | Deploys a new LXC container via a container service (Proxmox, Digital Ocean, etc.) | `machine` + `terraform` + `ansible` | Yes | Yes | caddy, homebridge |
| **Earmarked Machine** | Configures a pre-existing machine from the machine pool | No `resources` section; uses `$machine:` variable derivation | No | No (hooks only) | iptables |
| **External Service** | Configures external APIs or devices without deploying infrastructure | No `resources` section | No | No (hooks only) | greenwave, namecheap |

**Full Infrastructure** modules are the most common. They declare machine resource requirements, Terraform templates for provisioning, and Ansible playbooks for configuration.

**Earmarked Machine** modules operate on machines already in the pool. They derive configuration from the machine record (IP address, zones) via `$machine:` variables and use hooks for validation and health checks.

**External Service** modules talk to APIs or devices outside the Celilo-managed network. They use hooks to validate credentials and check health, and may provide capabilities to other modules (e.g., namecheap provides `dns_registrar`).

## Quick Start

### Minimal Module Example

Let's create a "hello-world" module (full infrastructure category):

```
hello-world/
├── manifest.yml
├── terraform/
│   └── main.tf.tpl
└── ansible/
    └── playbook.yml.tpl
```

**manifest.yml**:
```yaml
# yaml-language-server: $schema=../../schemas/module-manifest.schema.json
celilo_contract: "1.0"
id: hello-world
name: Hello World
version: 1.0.0
description: "A simple hello world module"

requires:
  capabilities: []
  machine:
    cpu: 1
    memory: 512
    disk: 8
    zone: app

provides:
  capabilities: []

variables:
  owns: []
  imports: []

secrets:
  declares: []

hooks:
  health_check:
    script: ./scripts/health-check.ts
    timeout: 15000
```

Three things to notice:
- `# yaml-language-server: $schema=...` at the top — enables real-time validation in any editor with YAML language server support (see [IDE Validation Setup](#ide-validation-setup) below).
- `celilo_contract: "1.0"` — every manifest declares which Celilo contract version it complies with. Determines hook signatures and validation rules.
- `requires.machine` — infrastructure goes inside `requires`, alongside capability dependencies. There's no separate `resources:` top-level key. There's also no `resources.terraform`/`resources.ansible` file list — the generator auto-discovers templates in `terraform/`, `ansible/`, `celilo/terraform/`, and `celilo/ansible/`.

**terraform/main.tf**:
```hcl
variable "module_id" {
  type = string
}

resource "proxmox_lxc" "container" {
  hostname     = var.module_id
  ostemplate   = "local:vztmpl/ubuntu-22.04-standard_22.04-1_amd64.tar.zst"
  unprivileged = true
  cores        = 1
  memory       = 512
  rootfs {
    storage = "local-lvm"
    size    = "8G"
  }
  network {
    name   = "eth0"
    bridge = "vmbr2"
    ip     = "dhcp"
  }
}

output "container_id" {
  value = proxmox_lxc.container.vmid
}

output "ip_address" {
  value = proxmox_lxc.container.network[0].ip
}
```

**ansible/deploy.yml**:
```yaml
---
- name: Deploy Hello World
  hosts: all
  become: yes

  tasks:
    - name: Update apt cache
      apt:
        update_cache: yes

    - name: Install nginx
      apt:
        name: nginx
        state: present

    - name: Create index.html
      copy:
        content: |
          <html>
            <body>
              <h1>Hello from Celilo!</h1>
              <p>This is a simple module example.</p>
            </body>
          </html>
        dest: /var/www/html/index.html

    - name: Ensure nginx is running
      service:
        name: nginx
        state: started
        enabled: yes
```

**scripts/health-check.ts**:
```typescript
import { defineHook, probe } from '@celilo/capabilities';
import type { HealthCheckItem } from '@celilo/capabilities';
import type { HelloWorldConfig } from '../celilo/types';

export default defineHook<HelloWorldConfig, [], [], 'health_check'>({
  hook: 'health_check',
  requires: [],
  handler: async ({ logger, systems }) => {
    const checks: HealthCheckItem[] = [];
    const [system] = systems; // the deployed box; satisfies RemoteTarget

    logger.info('Checking nginx...');
    // `probe` is the read-only health primitive — NEVER a hand-built ssh string.
    // It runs `systemctl is-active nginx` on the box and returns { healthy, detail }.
    const nginx = probe(system, { kind: 'systemd', unit: 'nginx' });
    checks.push({
      name: 'nginx_running',
      status: nginx.healthy ? 'pass' : 'fail',
      message: nginx.detail,
    });

    const status = checks.some((c) => c.status === 'fail') ? 'unhealthy' : 'healthy';
    return { status, checks };
  },
});
```

Three things to notice in the script:
- **`defineHook` is the only supported pattern.** As of HOOK_API_V2 Phase 8, the executor brand-checks every hook script and rejects raw `async function(context)` exports with a clear migration error.
- **Reach the box through a primitive, never a raw ssh string.** `probe` (here),
  `serviceCtl`, `applyRenderedConfig`, `waitFor`, etc. — the full set is in
  `apps/celilo/MODULE_PRIMITIVES.md` (ships in `@celilo/cli`). A hand-built
  `execSync('ssh …')` in a module is a defect.
- **`hook: 'health_check'`** opts into typed return values from the v1 contract. The handler must return `HealthCheckOutput` or `void`. Other valid hook names: `container_created`, `on_install`, `on_uninstall`, `validate_config`, `health_check`, `on_backup`, `on_backup_analyze`, `on_restore`.
- **`HelloWorldConfig`** is generated from `manifest.yml` by `celilo module types generate` (and re-generated automatically on `celilo module import`). It lives at `<module>/celilo/types.d.ts` and gives you typed access to every variable declared in `variables.owns`.

That's it! This module:
1. Creates an LXC container in Proxmox
2. Installs nginx
3. Serves a simple HTML page
4. Checks its own health via the `probe` primitive

### Testing Your Module

```bash
# Package module
tar -czf hello-world.tar.gz hello-world/

# Import into Celilo
# (Use the web UI or API)
```

## Celilo Contract Version

Every manifest must declare which version of the Celilo module contract
it complies with via the `celilo_contract` field at the top:

```yaml
celilo_contract: "1.0"
id: my-module
# ...
```

The contract version is **separate from your module's `version`**.
- `version` is your module's own semver — it changes when you ship a new
  release.
- `celilo_contract` is the version of Celilo's manifest format and
  hook signatures your manifest targets — it changes only when Celilo
  introduces a new (potentially breaking) contract.

Currently there's one supported value: `"1.0"`. The validator rejects any
other value with a clear error listing the supported versions.

### What contract v1.0 promises

When you declare `celilo_contract: "1.0"`, you're committing to Celilo
that your manifest:

- Has the v1.0 manifest shape (the schema documented in this guide).
- Implements lifecycle hooks with the v1.0 canonical signatures (defined in
  `apps/celilo/src/manifest/contracts/v1.ts` and listed in the [Hooks
  table above](#hooks)). This means:
  - `on_backup` takes `backup_dir` as input and returns `artifact_count`,
    `size_bytes`, `schema_version`.
  - `on_restore` takes `restore_dir` and `schema_version`, returns
    `restored_items`.
  - The other canonical hooks have no required inputs or outputs.
- Does not declare hook names outside the canonical set.

In return, Celilo promises:

- The v1.0 contract is stable. The canonical hook signatures will not
  change without a new contract version.
- Manifests declaring `celilo_contract: "1.0"` will continue to validate
  even after future contract versions are added to the registry.

### Why contract versioning?

Before contract versioning, every module redeclared `inputs:` and
`outputs:` arrays for every hook in its manifest. That meant if Celilo
ever needed to change a hook's canonical signature (say, adding a required
input to `on_backup`), every module had to be hand-edited. Worse, modules
could declare any input/output they wanted, including ones that didn't
match what the executor actually expected — leading to silent contract
drift between modules.

The contract registry centralizes the canonical signatures so:
1. Modules don't repeat boilerplate.
2. The executor enforces the same signature for all modules implementing a
   given hook.
3. New contract versions can change the rules without breaking existing
   modules — old modules stay pinned to their declared version.

### Targeting multiple contract versions during a transition

Right now there's only one version, so this section is forward-looking.
When v2.0 lands, the registry will hold both `"1.0"` and `"2.0"`. You'll
have three options:

1. **Stay on v1.0** — keep your manifest as-is. Celilo continues to
   validate it against the v1.0 schema and run hooks with v1.0 signatures.
   Useful for stable modules you don't want to touch.
2. **Migrate to v2.0** — update your manifest to declare
   `celilo_contract: "2.0"`, adjust any fields the new version requires,
   and update your hook scripts to match the new signatures. The validator
   tells you what's missing or wrong.
3. **Ship two manifests** — keep `manifest.yml` on v1.0 and add a
   `manifest-v2.yml` for the new version (though this isn't currently
   wired into the import flow). Realistically you'll just pick one.

The contract version is **declared per-manifest**, so you can migrate
modules independently. There's no flag day.

## Module Versioning — bump `version:` for content changes

A published module version has two parts: **`X.Y.Z+N`**.

- **`X.Y.Z`** — the **payload version**, from `manifest.yml#version`. This is the
  version consumers see and can require. **You** own it: bump it whenever the
  module's *content or behavior* changes in a way users should get.
  - **patch** (`0.1.0 → 0.1.1`) — a **bug fix** or a behavior fix, no new surface.
  - **minor** (`0.1.0 → 0.2.0`) — new capability/config/behavior, backward-compatible.
  - **major** (`0.1.0 → 1.0.0`) — a breaking change to what the module provides.
- **`+N`** — the **recipe revision**, **auto-assigned** by `celilo module publish`
  (the next free slot for that `X.Y.Z` on the registry). It's a *build* revision
  (Debian `upstream+pkgrev` model), for a **packaging/recipe change with no
  behavior change** — e.g. a build tweak, or a dependency bump that doesn't alter
  the output. **You never write `+N` yourself, and it is NOT a content bump.**

**The trap:** if you fix a bug but leave `version: 0.1.0`, publish re-uses the
base version and ships `0.1.0+2`. That's *wrong* for a fix — consumers can't
require the fix, because `+N` isn't a semver bump. Edit `manifest.yml#version` to
`0.1.1` first; it then publishes as `0.1.1+1`.

> Rule of thumb: **did user-facing behavior change? → bump `X.Y.Z`.** Only a pure
> packaging/recipe change with identical behavior justifies letting `+N`
> increment on its own.

Full model: [openspec/changes/module-version-semantics/proposal.md](../openspec/changes/module-version-semantics/proposal.md).

## IDE Validation Setup

Celilo exports its Zod manifest schema as a JSON Schema file at
`schemas/module-manifest.schema.json` (committed at the repo root). Any
editor with a YAML language server can use this file to give you
**real-time validation, autocomplete, and hover docs** while editing
`manifest.yml` — red underlines for typos, missing fields, wrong types,
unknown hook names, etc.

### VSCode

1. Install the **YAML extension** by Red Hat (extension ID: `redhat.vscode-yaml`).
2. The repo's `.vscode/settings.json` already maps the schema to manifest
   files via:
   ```json
   {
     "yaml.schemas": {
       "./schemas/module-manifest.schema.json": "modules/*/manifest.yml"
     }
   }
   ```
3. Open any `modules/*/manifest.yml` file. You should see:
   - Hover docs on every field (from the Zod `.describe()` annotations).
   - Autocomplete for known field names.
   - Red underlines for invalid values, unknown keys, missing required fields.

### Per-file directive (works in any YAML LS-aware editor)

Every active manifest in the repo also has this comment at the very top:

```yaml
# yaml-language-server: $schema=../../schemas/module-manifest.schema.json
```

The `$schema` path is relative to the manifest file. For modules under
`modules/<id>/manifest.yml`, that's `../../schemas/module-manifest.schema.json`.
For external modules outside this repo (e.g.
`~/hobby/lunacycle/manifest.yml`), the path is
`../infra/schemas/module-manifest.schema.json`.

The directive works in:
- Neovim with `yamlls` from `nvim-lspconfig`
- JetBrains IDEs (IntelliJ, WebStorm, PyCharm) with the built-in YAML
  language server
- Vim with `vim-yaml-lsp`
- Any other editor that consumes the YAML language server protocol

### What the IDE catches vs what it doesn't

**Caught structurally** (the editor flags these in real time):
- Unknown top-level keys (e.g. `poop: 12`)
- Unknown hook names (e.g. `on_poop`)
- Wrong types (e.g. `version: 12345` instead of `"1.0.0"`)
- Missing required fields
- Invalid `id` format (must be kebab-case)
- Invalid enum values (e.g. `zone: invalid`)

**Caught only at `module import` time** (the editor doesn't see these):
- `derive_from` prefix mismatch (e.g. `source: capability` with
  `derive_from: "$system:..."`) — runs in `validateDeriveFromSources`.
- Capability data templates with cross-capability references — runs in
  `validateProvidesNoCrossCapabilityRefs`.
- Reference to a capability not in the system registry — runs in
  `validateCapabilityRequirements`.
- Hook name not in the manifest's contract version — runs in
  `validateHookContract`.
- Zone enforcement for well-known capabilities — runs in
  `validateZoneRequirements`.

The reason: Zod's `.refine()` callbacks and runtime registry lookups
can't be expressed as JSON Schema. The IDE catches structural problems;
the runtime validator catches semantic ones. Both are enforced.

### Regenerating the schema

If you change the Zod schema in `apps/celilo/src/manifest/schema.ts`, you
must regenerate the exported JSON Schema:

```bash
cd apps/celilo
bun run export:schema
```

The script writes `schemas/module-manifest.schema.json`. CI should run
`bun run check:schema` to verify the committed file is in sync with the
source — if it's stale, the check fails with "Schema is out of sync; run
`bun run export:schema`".

## Zero-Configuration Modules (Phase 0 Part 4)

**NEW**: Celilo now supports zero-configuration modules that automatically derive infrastructure settings during generation. This reduces configuration from 15+ manual commands to zero for standard modules.

### What Gets Auto-Configured

When you run `celilo module generate`, Celilo automatically assigns:

1. **Hostname & Zone** - From well-known capabilities
2. **VMID & Container IP** - From IPAM (IP Address Management)
3. **Network Configuration** - Gateway, VLAN, subnet, bridge from zone
4. **VM Resources** - CPU cores, memory, disk, storage from manifest defaults

### Before vs After

**Before** (Manual Configuration - 15+ commands):
```bash
celilo module import caddy
celilo module config set caddy vmid 2120
celilo module config set caddy hostname www
celilo module config set caddy container_ip "10.0.10.10/24"
celilo module config set caddy gateway "10.0.10.254"
celilo module config set caddy vlan 10
celilo module config set caddy subnet "10.0.10.0/24"
celilo module config set caddy bridge "vmbr0"
celilo module config set caddy cores 2
celilo module config set caddy memory 2048
celilo module config set caddy storage "datacenter"
celilo module config set caddy disk 20
# ... plus app-specific config
celilo module generate caddy
```

**After** (Zero-Config):
```bash
celilo module import caddy
celilo module generate caddy  # All infrastructure auto-configured!
```

### How to Enable Zero-Config

#### 1. Provide a Well-Known Capability

Well-known capabilities automatically assign hostname and zone:

```yaml
# manifest.yml
provides:
  capabilities:
    - name: public_web    # Well-known capability
      version: 1.0.0
      data:
        server:
          ip:
            primary: $self:container_ip
          port: 443
```

**Well-Known Capabilities:**
- `public_web` → hostname=`www`, zone=`dmz` (Public-facing services)
- `dns_external` → hostname=`dns-ext`, zone=`external` (VPS-hosted DNS)
- `dns_internal` → hostname=`dns-int`, zone=`internal` (Internal DNS resolver)
- `auth` → hostname=`auth`, zone=`secure` (Authentication/IdP)
- `database` → hostname=`db`, zone=`secure` (Database servers)

#### 2. Declare Container Variables (for IPAM)

Declare `vmid` and `container_ip` variables (with `source: infrastructure`) to enable automatic IPAM allocation:

```yaml
# manifest.yml
variables:
  owns:
    - name: vmid
      type: integer
      required: true
      source: infrastructure
      description: "Proxmox VM ID (auto-allocated from 2100+)"

    - name: container_ip
      type: string
      required: true
      source: infrastructure
      description: "Container IP address with CIDR (auto-allocated from zone subnet)"
```

Celilo will automatically:
- Allocate next available VMID (starting from 2100)
- Allocate next available IP from the zone's subnet
- Skip reserved VMIDs and IPs
- Ensure sequential allocation across modules

#### 3. Specify VM Resource Defaults

Add recommended VM resources via `requires.machine` in your manifest:

```yaml
# manifest.yml
requires:
  capabilities: []
  machine:
    cpu: 2          # Recommended CPU cores
    memory: 2048    # Recommended memory in MB
    disk: 20        # Recommended disk size in GB
    storage: "datacenter"  # Recommended Proxmox storage
    zone: dmz       # Required network zone
```

Celilo will automatically apply these defaults if not manually configured.

#### 4. Network Config from Zone

Network configuration is automatically derived from the module's zone:

```yaml
# System configuration (one-time setup)
network.dmz.gateway: 10.0.10.1
network.dmz.vlan: 10
network.dmz.subnet: 10.0.10.0/24
network.dmz.bridge: vmbr0

network.app.gateway: 10.0.20.1
network.app.vlan: 20
network.app.subnet: 10.0.20.0/24
network.app.bridge: vmbr0

network.secure.gateway: 10.0.30.1
network.secure.vlan: 30
network.secure.subnet: 10.0.30.0/24
network.secure.bridge: vmbr0
```

Modules automatically get gateway, VLAN, subnet, and bridge based on their zone.

### Complete Zero-Config Example

**manifest.yml**:
```yaml
celilo_contract: "1.0"
id: caddy
name: Caddy Reverse Proxy
version: 1.0.0
description: Automatic HTTPS reverse proxy with Caddy

requires:
  capabilities: []
  # VM resource defaults → auto-applied; zone drives network config
  machine:
    cpu: 2
    memory: 2048
    disk: 20
    storage: "datacenter"
    zone: dmz

# Well-known capability → auto-assigns hostname=www
provides:
  capabilities:
    - name: public_web
      version: 2.0.0
      data:
        server:
          ip:
            primary: $self:container_ip
          port: 443

variables:
  owns:
    # Declare container variables → enables IPAM auto-allocation
    - name: vmid
      type: integer
      required: true
      source: infrastructure

    - name: container_ip
      type: string
      required: true
      source: infrastructure

    # App-specific variables (user still configures these)
    - name: domain
      type: string
      required: true
      source: user
      description: "Primary domain name"
  imports: []
```

**Usage**:
```bash
# Import module
celilo module import ./modules/caddy

# Configure ONLY app-specific settings
celilo module config set caddy domain "example.com"

# Generate - everything else is automatic!
celilo module generate caddy
```

**Result**: Module has:
- ✅ hostname = `www` (from `public_web` capability)
- ✅ zone = `dmz` (from `public_web` capability)
- ✅ vmid = `2100` (auto-allocated by IPAM)
- ✅ container_ip = `10.0.10.10/24` (auto-allocated from dmz subnet)
- ✅ gateway = `10.0.10.1` (from dmz zone config)
- ✅ vlan = `10` (from dmz zone config)
- ✅ subnet = `10.0.10.0/24` (from dmz zone config)
- ✅ bridge = `vmbr0` (from dmz zone config)
- ✅ cores = `2` (from manifest defaults)
- ✅ memory = `2048` (from manifest defaults)
- ✅ disk = `20` (from manifest defaults)
- ✅ storage = `datacenter` (from manifest defaults)

### Manual Overrides

Users can still override any auto-configured value:

```bash
# Override hostname
celilo module config set caddy hostname custom-web

# Override VMID
celilo module config set caddy vmid 9999

# Override network config
celilo module config set caddy gateway "10.0.10.254"

celilo module generate caddy  # Uses overrides
```

**Rule**: Explicit configuration always wins over auto-configuration.

### Debugging Zero-Config

Use debugging commands to see what was auto-configured:

```bash
# Show all configuration (user + auto-derived)
celilo module show-config caddy

# Show zone and network configuration
celilo module show-zone caddy

# List all IPAM allocations
celilo ipam list-allocations
```

### IPAM Management

Reserve VMIDs and IPs for existing infrastructure:

```bash
# Reserve VMID for existing VM
celilo ipam vmid reserve 2100 --reason "Existing Proxmox VM"

# Reserve IP range for infrastructure
celilo ipam ip reserve 10.0.10.1-10.0.10.9 --zone dmz --reason "Infrastructure IPs"

# List reservations
celilo ipam vmid list-reservations
celilo ipam ip list-reservations
```

### VPS/External Modules

Modules in the `external` zone (VPS/cloud) skip network auto-derivation:

```yaml
requires:
  capabilities: []
  machine:
    zone: external  # VPS module — no VLAN/bridge needed

variables:
  owns:
    - name: vps_ip     # Manual IP instead of container_ip
      type: string
      required: true
      source: user
  imports: []
```

### Migration from Manual Config

Existing modules with manual configuration continue to work unchanged. To adopt zero-config:

1. **Add well-known capability** to manifest (if applicable)
2. **Add VM resource defaults** to manifest
3. **Remove manual config** (or keep as overrides)
4. **Regenerate** module

Backward compatibility: Modules without well-known capabilities or IPAM variables continue to work with manual configuration.

## Identifier Naming Conventions

**CRITICAL**: Celilo uses **kebab-case** for all user-facing identifiers.

### The Rule: Kebab-Case for Everything User-Facing

**Pattern**: `^[a-z0-9]+(-[a-z0-9]+)*$`

**What uses kebab-case**:
- ✅ Module IDs: `dns-external`, `homebridge`, `caddy`
- ✅ Module directory names: `modules/dns-external/`
- ✅ Package files: `dns-external.netapp`
- ✅ DNS hostnames: `dns-ext`, `iot`, `www`
- ✅ Ansible inventory names: `dns-ext`, `iot`
- ✅ Capability names: `dns-external`, `public-web`

**What uses camelCase**:
- Only code variables (TypeScript/JavaScript):
  ```typescript
  const moduleId = 'dns-external';      // Variable: camelCase, value: kebab-case
  const dnsExternal = loadModule(moduleId);
  ```

### Why Kebab-Case?

**1. DNS RFC Compliance** (RFC 952/1123):
- Hostnames CANNOT contain underscores
- Module IDs become hostnames
- `dns-external.example.com` ✅ Valid
- `dns-external.example.com` ❌ Invalid

**2. Ecosystem Alignment**:
- npm packages: `@celilo/dns-external`
- Docker images: `celilo/dns-external`
- Kubernetes resources: `name: dns-external`
- Git repositories: `github.com/celilo/dns-external`

**3. Single Consistent Rule**:
- Less cognitive load
- No "when do I use underscore vs hyphen?" confusion

### Examples

```yaml
# ✅ CORRECT manifest.yaml
metadata:
  name: dns-external          # Kebab-case module ID

provides:
  capabilities:
    - name: dns-external      # Kebab-case capability name

# ❌ WRONG - will be rejected
metadata:
  name: dns-external          # Underscores not allowed

provides:
  capabilities:
    - name: DNS-External      # Uppercase not allowed
```

### Validation

Celilo validates module IDs at import:

```typescript
// Validation regex
/^[a-z0-9]+(-[a-z0-9]+)*$/

// Valid examples
'homebridge'        ✅
'dns-external'      ✅
'my-app-v2'         ✅

// Invalid examples
'dns-external'      ❌ Underscore
'DNS-External'      ❌ Uppercase
'-dns'              ❌ Leading hyphen
'dns-'              ❌ Trailing hyphen
'myApp'             ❌ camelCase
```

**For complete details, see**: [IDENTIFIER_NAMING_CONVENTIONS.md](./IDENTIFIER_NAMING_CONVENTIONS.md)

---

## Manifest Reference

### Required Fields

```yaml
celilo_contract: "1.0"        # Contract version (see "Celilo Contract Version" below)
id: module-name                  # Unique identifier (kebab-case)
name: "Human-Readable Name"      # Display name
version: 1.0.0                   # Semantic version (your module's version)
description: "Short description" # Optional but recommended
```

`celilo_contract` and `version` are different things:
- `celilo_contract` says which version of Celilo's manifest format and hook signatures the manifest targets. There's currently one supported value: `"1.0"`.
- `version` is your module's own semantic version, independent of Celilo.

### Capabilities

```yaml
# What other modules' capabilities you need
requires:
  capabilities:
    - name: dns_registrar       # Capability name
      version: 2.0.0            # Required version

# What capabilities you provide to other modules
provides:
  capabilities:
    - name: public_web          # Capability name
      version: 2.0.0
      data:                     # Data exposed to consumers
        server:
          ip:
            primary: $self:container_ip
      functions:                # Functions other modules can call
        - register_route
        - unregister_route
```

> **Firm rule:** capability `data:` templates may only reference your own
> module's values (`$self:`, `$secret:`) or system config (`$system:`). They
> may **not** contain `$capability:` references to other capabilities. If
> your capability data depends on another capability, derive the value in
> your `variables.owns` first (using `source: capability`, `derive_from:
> "$capability:..."`) and then expose the resolved variable here. The
> validator enforces this — see `validateProvidesNoCrossCapabilityRefs`.

### Machine requirements

`requires.machine` is for full infrastructure modules — modules that deploy onto a container, VM, or machine. Config-only modules (e.g., `namecheap`, which just talks to an HTTP API) omit it entirely.

```yaml
requires:
  capabilities: [...]
  machine:
    cpu: 2                      # CPU cores
    memory: 2048                # Memory in MB
    disk: 20                    # Disk in GB
    storage: datacenter         # Proxmox storage pool name (optional)
    zone: dmz                   # Network zone — required when machine is present
```

The generator auto-discovers Terraform and Ansible templates by globbing
`terraform/`, `ansible/`, `celilo/terraform/`, and `celilo/ansible/`
under the module directory. There's no manifest field listing template files.

Available zones: `internal`, `dmz`, `app`, `secure`, `secure-mgmt`, `external`. See the
"Zero-Configuration Modules" section below for what gets auto-derived from
the zone.

### Variables

The `variables` section has two arrays: **`owns`** and **`imports`**. They
mean different things — see [What does it mean to declare a variable?](#what-does-it-mean-to-declare-a-variable) for the mental model.

```yaml
variables:
  # Variables your module owns — these become part of the module's config
  # surface. Each entry says what type the value is, where it comes from,
  # and optionally how to derive it.
  owns:
    - name: hostname
      type: string
      required: true
      description: "Container hostname"
      source: user              # User provides during interview

    - name: target_node
      type: string
      required: false
      description: "Proxmox node (auto-derived from container service)"
      source: infrastructure    # Auto-derived, not user input

    - name: primary_domain
      type: string
      required: false
      description: "Primary domain for HTTPS"
      source: capability        # Comes from another module's capability
      derive_from: "$capability:dns_registrar.primary_domain"

  # Variables imported from other modules' capability data, made available
  # in this module's templates as if they were $self: variables. Was called
  # `variables.uses` before MANIFEST_V2.
  imports:
    - name: dns_nameserver
      source: capability
      from: dns_external.nameserver
```

**Variable sources** (what `source:` accepts):
- `user` — User provides value during configuration interview. May still have a `derive_from` for an initial default; the user's value wins.
- `system` — Derived from system-wide config via `derive_from: "$system:..."`. The validator requires the prefix to match.
- `capability` — Derived from another module's capability data via `derive_from: "$capability:cap_name.path"`. The validator requires the prefix to match AND requires you to declare the capability in `requires.capabilities`.
- `infrastructure` — Auto-derived from the selected infrastructure (container service or machine pool). Used for `target_node`, `lxc_template`, `container_ip`, etc. — no `derive_from` needed.
- `terraform` — Reserved for future use; reads from a Terraform output. Not currently used by any active module.

For earmarked machine modules (firewall and similar), `derive_from` can use machine references like `"$machine:ipAddress"` or `"$machine:zones"`.

See [How `source` and `derive_from` interact](#how-source-and-derive_from-interact) below for the full template-string semantics.

### What does it mean to declare a variable?

The `variables` section has two arrays — `owns` and `imports` — and the
distinction confuses people the first time they see it. Here's the mental
model:

- **`owns`** is your module's *configuration surface*. Values listed here
  are what Celilo stores in the module's config table. They're the
  "knobs" your module exposes. Each entry says how the value is sourced
  (user input, capability derivation, infrastructure, etc.) and shows up in
  templates as `$self:<name>`. Think of `owns` as "values I own — I decide
  what they are, where they come from, and what they look like."

- **`imports`** is for *making other modules' capability data available in
  your Ansible host_vars*. Each entry pulls a value out of a capability
  your module declares in `requires.capabilities` and exposes it under a
  name of your choosing in your generated `host_vars/<host>.yml` file.
  Think of `imports` as "values from other modules I want piped into my
  templates."

Why is the distinction necessary? Because they're different operations
internally:
- `owns` entries get stored in `module_configs` and resolved by the
  variable resolver every time templates are rendered.
- `imports` entries get resolved once at generation time, written into
  host_vars as plain YAML values, and then consumed by Ansible at deploy
  time without any further Celilo involvement.

You can almost always express the same thing both ways. Use `imports` when:
1. The value is needed inside an Ansible Jinja2 template (`{{ var }}`),
   not a Celilo template (`$self:var`).
2. You want the value frozen at generation time, not re-resolved.

Use `owns` when:
1. You need the value via `$self:` in templates AND in Ansible host_vars.
2. The value depends on user input or has a `derive_from` template.
3. The value participates in CLI commands (`module config set`, etc.).

In practice, most modules use `owns` heavily and rarely need `imports`. The
authentik and lunacycle modules are good examples to study.

> **Naming history**: this section used to be called `variables.declares`
> and `variables.uses`. The names were renamed in MANIFEST_V2 because
> "declares" and "uses" were ambiguous — every module "declares" things and
> "uses" things. `owns` and `imports` are clearer about ownership.

### How `source` and `derive_from` interact

`source` and `derive_from` look redundant at first. Why does
`source: capability, derive_from: "$capability:dns_registrar.primary_domain"`
say "capability" twice?

The answer is that `derive_from` is a **template string**. It can interpolate
multiple references:

```yaml
- name: issuer_url
  type: string
  required: false
  source: capability
  derive_from: "https://auth.$capability:dns_registrar.primary_domain"
```

The `$capability:` token is one of several patterns the resolver
understands inside a derive_from template:

- `$system:<key>` — read a system config value
- `$capability:<cap_name>.<path>` — read a value from another module's capability
- `$self:<key>` — read another variable from this module (resolved iteratively)
- `{<other_var>}` — substitute another variable from this module by name

`source:` separately tells the validator and interview engine **what
category** the value belongs to. It's used for:

- Routing the variable in the configuration interview (e.g. `source: user`
  → prompt the user; `source: infrastructure` → skip the prompt)
- Determining whether the value should be re-derived on every generation
  pass (capability and infrastructure sources re-derive; user sources
  don't, so the user's value wins)
- Validating that the `derive_from` template matches the declared source

That last point is the **derive_from prefix rule**: if `source: capability`,
then `derive_from` may only contain `$capability:` references and `{var}`
substitutions — no `$system:` references. The validator
(`validateDeriveFromSources` in `apps/celilo/src/manifest/validate.ts`)
catches mismatches at import time. The original lunacycle bug that
motivated this rule was a manifest with
`source: capability, derive_from: "$system:primary_domain"` — the source
said "capability" but the derive_from read from system. That's caught now.

So when you write a variable, ask yourself two questions:
1. **What category does this value belong to?** → that's `source:`.
2. **How is the value computed?** → that's `derive_from:`.

The two are usually consistent (and the validator enforces it for the
restricted cases), but they're distinct concepts.

### Calling capability functions

There is no manifest field for declaring cross-module function calls.
Calling functions on another module's capability is done from within your
**hook script code**, not from the manifest.

For example, to register an OIDC client during installation:

```typescript
// scripts/setup-web.ts
export default async function (context: HookContext) {
  const idp = context.capabilities.idp as IdpCapability | undefined;
  if (!idp) {
    context.logger.warn('idp capability not available, skipping OIDC setup');
    return;
  }

  const result = await idp.create_oidc_client({
    client_name: 'my-module',
    redirect_uris: [`https://${context.config.hostname}/auth/callback`],
  });

  // Store the result wherever you need it (config, secrets, output)
  context.logger.success(`OIDC client registered: ${result.client_id}`);
}
```

The `context.capabilities` map is populated by Celilo's
`loadCapabilityFunctions` (`apps/celilo/src/hooks/capability-loader.ts`)
based on which capabilities your module declares in `requires.capabilities`
AND which provider modules are installed. If the capability isn't required
by your manifest, it won't appear in `context.capabilities`. If the
capability is required but no provider is installed, you need to handle the
absence in your hook code (the example above does so by checking for
`undefined`).

For uninstall cleanup, do the same thing in your `on_uninstall` hook script.

### Secrets

```yaml
secrets:
  declares:
    - name: api_key
      type: secret
      required: true
      description: "API key for external service"
    - name: admin_password
      type: secret
      required: true
      description: "Admin password"
```

Some modules also provide JSON Schema files in `schema/user_config.json` and `schema/secrets.json` for UI form generation, but the manifest `variables.owns` and `secrets.declares` sections are the primary source of truth.

### Hooks

Hooks are TypeScript scripts that run at specific points in the module
lifecycle. Each hook specifies a script path and timeout in milliseconds.
**Hooks no longer carry `inputs:` or `outputs:` arrays** — those are defined
once in the [Celilo contract version](#celilo-contract-version) the
manifest declares (e.g. `celilo_contract: "1.0"`), so all modules
implementing a given hook share the same canonical signature.

**Where hooks run.** Hook scripts execute **in-process on the host running
the `celilo` CLI** — the executor dynamically `import()`s the script
module and `await`s the exported handler. They do *not* run on the target
machine. Anything the hook needs to do *on* the target machine — install
packages, restart services, write files — must be initiated by the script
itself, typically via SSH (the `run` runner from `@celilo/capabilities`
wraps this; see existing hooks like `modules/lunacycle/celilo/scripts/health-check.ts`
for the pattern). This is why hook scripts can freely import npm packages,
make HTTP calls to external APIs, and read files on the operator's machine
— it's all just node/bun running locally. It also means anything the hook
process needs (chromium, system binaries, credentials) must be available on
the celilo CLI host, not the target.

**Canonical hooks in contract v1.0** (defined in `apps/celilo/src/manifest/contracts/v1.ts`):

| Hook | When it fires | Required inputs | Required outputs | Example use |
|---|---|---|---|---|
| `container_created` | After infrastructure provisioning, before Ansible | (none) | (none) | Initialize provider APIs for new container IP |
| `on_install` | After successful Ansible deployment | (none) | (none) | Register DNS, set up reverse proxy routes |
| `on_uninstall` | During module removal | (none) | (none) | Unregister routes, clean up cross-module state |
| `validate_config` | Before deployment, after user configuration | (none) | (none) | Test API credentials, verify SSH access |
| `health_check` | Status verification (post-deploy and on-demand) | (none) | (none) | Check service running, verify connectivity |
| `on_backup` | Backup creation | `backup_dir` | `artifact_count`, `size_bytes`, `schema_version` | Dump app state to `backup_dir` |
| `on_backup_analyze` | Backup metadata extraction | `artifact_path` | `artifact_count`, `size_bytes`, `schema_version` | Inspect an existing backup |
| `on_restore` | Backup restoration | `restore_dir`, `schema_version` | `restored_items` | Replay backup data into app state |

```yaml
hooks:
  validate_config:
    script: ./scripts/validate-config.ts
    timeout: 15000
  on_install:
    script: ./scripts/setup-network.ts
    timeout: 30000
  on_uninstall:
    script: ./scripts/teardown-web.ts
    timeout: 30000
  health_check:
    script: ./scripts/health-check.ts
    timeout: 30000
```

The schema's `hooks:` block is `.strict()` — declaring a hook name that
isn't in the canonical list (e.g. `on_poop`, or a typo like `on_isntall`) is
a validation error at `module import` time. The validator also rejects
declared hooks that aren't part of the manifest's `celilo_contract`
version.

**Capability functions are not hooks.** If your module provides functions
to other modules via `provides.capabilities[].functions`, those are
implemented with `defineCapabilityFunction` (see [Capability Functions](#capability-functions)
below). They are loaded and invoked via the capability function loading
mechanism, not the hook executor. See `modules/authentik/scripts/idp-functions.ts`
for a reference implementation. Do **not** add capability function names
to the `hooks:` block — strict validation will reject them.

**Hook context**: All hooks receive a `TypedHookContext<Config, Required, Optional>`
with access to `config` (typed from the module's generated config interface),
`secrets` (decrypted), `logger` (auto-logs every capability call —
HOOK_API_V2 D6), `capabilities` (typed by `requires`/`optional`), and
`debug` flag. Inputs declared by the contract version are accessible via
the context's index signature (e.g. `ctx.backup_dir`, `ctx.restore_dir`).

**Hook scripts MUST use `defineHook`.** As of HOOK_API_V2 Phase 8 (D8),
the hook executor brand-checks every imported default export against the
`CONDUCTOR_HOOK_BRAND` symbol that `defineHook` attaches. Raw
`async function(context: HookContext)` exports are rejected with a clear
error pointing at this section. The migration is mechanical:

```typescript
// ❌ Pre-Phase-8: rejected by the executor
export default async function onInstall(ctx: HookContext) {
  const config = ctx.config as Record<string, string>;
  // ...
}

// ✅ Post-Phase-8: defineHook with typed config and capabilities
import { defineHook } from '@celilo/capabilities';
import type { MyModuleConfig } from '../celilo/types';

export default defineHook<MyModuleConfig, ['public_web'], ['idp'], 'on_install'>({
  hook: 'on_install',
  requires: ['public_web'],
  optional: ['idp'],
  handler: async ({ config, capabilities, logger }) => {
    // config is MyModuleConfig
    // capabilities.public_web is non-null (in `requires`)
    // capabilities.idp is possibly undefined (in `optional`)
    // capability calls auto-log via the framework wrapper
  },
});
```

### Health Checks

Health checks are implemented as hook scripts (not a separate manifest section). The hook script has full control over what "healthy" means and returns structured pass/warn/fail results.

```yaml
# Health checks are just the health_check hook:
hooks:
  health_check:
    script: ./scripts/health-check.ts
    timeout: 30000
```

The health check script typically verifies service connectivity, API responsiveness, and configuration validity. See `modules/caddy/scripts/health-check.ts` for a reference implementation.

### Build

Only needed for modules that compile artifacts before deployment (e.g., frontend apps).

```yaml
build:
  script: ./scripts/build.sh
  artifacts:
    - dist/client
    - dist/server
```

Currently only `lunacycle` uses builds. The Nix-based build system documented elsewhere is planned but not yet implemented by any module.

### UI

```yaml
ui:
  module_path: ui/dist/remoteEntry.js  # Path to UI module
```

## Variable System

### Variable Syntax: Simple vs Braced

Celilo supports **two syntaxes** for variable references:

#### Simple Syntax: `$type:path`

Used for standalone variables that don't need concatenation.

```hcl
# Terraform examples
vmid = $self:vmid                    # Simple: standalone value
hostname = "$self:hostname"          # Simple: in quotes
cores = $self:requires.machine.cpu       # Simple: nested path
```

```yaml
# Ansible examples
app_port: $self:bridge_port
domain: "$system:primary_domain"
dns_server: "$capability:dns-external.server.ip.primary"
```

**When to use**: Variable stands alone, not concatenated with other text.

#### Braced Syntax: `${type:path}`

Used for concatenation, URL/path construction, and explicit delimiting.

```hcl
# Terraform examples
size = "${self:requires.machine.disk}G"                     # Disk size with unit
url = "${system:protocol}://${system:host}:${system:port}/api"
image = "${system:registry}/${self:app_name}:${self:version}"
```

```yaml
# Ansible examples
api_endpoint: "${system:base_url}/api/v1"
data_dir: "${system:base_path}/${self:app_name}/data"
```

**When to use**: Concatenating with suffixes, building URLs/paths, or avoiding ambiguity.

#### Coexistence with Terraform/Ansible

**Important**: Celilo uses **colon-based syntax** to avoid conflicts with Terraform.

```hcl
# Celilo variables (processed during generation)
vmid = $self:vmid                         # Celilo (colon after type)
size = "${self:requires.machine.disk}G"       # Celilo (colon after type)

# Terraform variables (Terraform processes during apply)
password = "${var.root_password}"         # Terraform (uses dot)
ssh_keys = "${var.ssh_public_key}"        # Terraform (uses dot)
ip = "${local.container_ip}"              # Terraform (uses dot)
```

**Celilo only matches patterns with colons.** Terraform variables use dots, so they coexist safely.

**For complete details, see**: [TEMPLATE_VARIABLE_SYNTAX.md](./TEMPLATE_VARIABLE_SYNTAX.md)

### Variable Types

**1. Self Variables** (`$self:<path>`):
- Reference your own module's data
- Examples:
  - `$self:config.domain` - From user config
  - `$self:server_ip` - From Terraform output
  - `$self:module_id` - Module identifier

**2. Capability Variables** (`$capability:<capability>.<path>`):
- Reference data from modules providing a capability
- Examples:
  - `$capability:dns-external.server.ip.primary`
  - `$capability:idp.oidc.issuer_url`

**3. Secret Variables** (`$secret:<name>`):
- Reference encrypted secrets
- Examples:
  - `$secret:db_password`
  - `$secret:oidc_client_secret`

**4. System Variables** (`$system:<path>`):
- Reference Celilo system configuration
- Examples:
  - `$system:networks.dmz.subnet`
  - `$system:proxmox.api_endpoint`

**5. System Secret Variables** (`$system_secret:<name>`):
- Reference system-wide encrypted secrets
- Examples:
  - `$system_secret:proxmox.root_password`
  - `$system_secret:backup.encryption_key`

### Using Variables in Templates

**Two-Stage Template Processing**:

**Stage 1**: Celilo resolves its variables (at generation time):
```hcl
# terraform/main.tf.tpl
resource "proxmox_lxc" "app" {
  # Celilo processes these
  vmid = $self:vmid
  hostname = "$self:hostname"
  cores = $self:requires.machine.cpu

  rootfs {
    size = "${self:requires.machine.disk}G"
  }

  # Terraform processes these (Celilo ignores them)
  password = "${var.root_password}"
  ssh_keys = "${var.ssh_public_key}"
}
```

**Stage 2**: Ansible/Terraform resolve their native syntax (at runtime):
```yaml
# ansible/playbook.yml.tpl (after Celilo processing)
- name: Configure DNS
  vars:
    dns_server: "192.168.0.1"          # Celilo already resolved
    primary_domain: "example.com"      # Celilo already resolved
    config_path: "{{ ansible_env.HOME }}"  # Ansible will resolve
```

### Variable Declaration Best Practices

**DO**: Declare derived values you want exposed in templates and host_vars
```yaml
variables:
  owns:
    - name: api_endpoint
      type: string
      required: false
      source: user
      derive_from: "https://$self:hostname.$capability:dns_registrar.primary_domain/api"
```

**DO**: Import capability data you want available in your Ansible host_vars
```yaml
requires:
  capabilities:
    - name: dns_registrar
      version: 2.0.0

variables:
  imports:
    - name: dns_nameserver
      source: capability
      from: dns_registrar.nameserver
```

**DON'T**: Hardcode values that might change
```yaml
# Bad
proxy_pass http://10.0.20.10:8080;

# Good — pull from the capability your module already requires
proxy_pass http://{{ backend_ip }}:8080;
```

…where `backend_ip` is brought into host_vars via:
```yaml
variables:
  imports:
    - name: backend_ip
      source: capability
      from: backend.server.ip.primary
```

### Generated Config Types (`celilo/types.d.ts`)

Every module ships a generated TypeScript interface for its config at
`<module>/celilo/types.d.ts`. Hook scripts import it via `defineHook`
so that `ctx.config` is fully typed — no more `as` casts, no drift between
the manifest and the hook contract.

**What's generated:**

- File path: `<module>/celilo/types.d.ts`
- Interface name: PascalCase of the module id + `Config`
  (e.g. `caddy` → `CaddyConfig`, `dns-external` → `DnsExternalConfig`)
- Fields: one per entry in `variables.owns` and `variables.imports`
- Optionality: a field is **required** (no `?`) if the manifest entry has
  `required: true` **or** a `default:` value. Otherwise it is optional.
- JSDoc: generated from each variable's `description`.
- Primitive types map as follows:
  - `string` → `string`
  - `number` → `number`
  - `boolean` → `boolean`
  - `array` → `unknown[]`
  - `object` → `Record<string, unknown>`

**Example** — for `modules/caddy/manifest.yml`:

```yaml
variables:
  owns:
    - name: acme_email
      type: string
      required: true
      description: Email address for Let's Encrypt notifications and ACME contact
    - name: hostname
      type: string
      required: false
      description: Container hostname (canonical hostname for public_web capability)
```

…Celilo generates `modules/caddy/celilo/types.d.ts`:

```typescript
// Generated from manifest.yml by `celilo module types generate`.
// Do not edit by hand. Run the command again after changing `variables.owns`.
// CI enforces this file stays in sync via `celilo module types check`.

export interface CaddyConfig {
  // Module-owned variables (from variables.owns)
  /** Email address for Let's Encrypt notifications and ACME contact */
  acme_email: string;
  /** Container hostname (canonical hostname for public_web capability) */
  hostname?: string;
}
```

Hook scripts consume it via `defineHook`:

```typescript
import type { CaddyConfig } from '../types';
import { defineHook } from '@celilo/capabilities';

export default defineHook<CaddyConfig, ['public_web'], [], void>({
  required: ['public_web'],
  optional: [],
  run: async (ctx) => {
    // ctx.config.acme_email is string
    // ctx.config.hostname is string | undefined
  },
});
```

**CLI commands:**

| Command | Purpose |
|---|---|
| `celilo module types generate <module-dir>` | Regenerate the types file after editing `variables.owns` / `variables.imports`. |
| `celilo module types check <module-dir>` | CI drift check — fails if the committed file is missing or does not match what would be generated now. |

**When types are regenerated automatically:**

- `celilo module import <path>` regenerates types for the imported
  module as a belt-and-suspenders step. If the import itself succeeds
  but codegen fails, the import is still considered successful (codegen
  errors are logged but non-fatal).

**CI enforcement:**

The drift check runs as part of `bun test` — see
`apps/celilo/src/services/module-types-drift.test.ts`. It iterates
every active `modules/*/manifest.yml`, regenerates the expected types
in-memory, and asserts byte-equality with the committed file. A stale
types file will fail this test with a message telling you which
`celilo module types generate` command to run.

**Workflow when you edit a manifest:**

1. Edit `variables.owns` / `variables.imports` in `manifest.yml`.
2. Run `celilo module types generate modules/<id>` — writes
   `modules/<id>/celilo/types.d.ts`.
3. Commit **both** files together.
4. Hook scripts that import the interface get an immediate type error
   on any field you renamed or removed.

## Capability System

### Providing a Capability

**Step 1**: Declare in manifest
```yaml
capabilities:
  provides:
    - name: web
      version: 1.0.0
```

**Step 2**: Register after deployment
```typescript
// In your module's post-install hook or API service
await celiloAPI.registerCapability('web', {
  name: 'web',
  version: '1.0.0',
  server: {
    ip: { primary: '10.0.20.20' }
  },
  api: {
    endpoint: 'http://10.0.20.20:8080'
  }
});
```

**Step 3**: Ensure schema compliance
Your registration data must match `schemas/capabilities/web-v1.0.0.json`

### Requiring a Capability

```yaml
requires:
  capabilities:
    - name: dns_registrar
      version: 2.0.0
```

Celilo will:
1. Check if any module provides `dns_registrar`
2. Block installation until dependency is met
3. Make capability data available via `$capability:dns_registrar.*`
4. **At hook invocation time:** verify the capability is loaded into
   `context.capabilities` and refuse to run the hook if it's missing.
   The error message names the missing capability and tells the user to
   install a provider.

### Required vs. Optional Capabilities (HOOK_API_V2 D3)

A module can declare two kinds of capability dependencies:

| Block | When to use | Runtime guarantee | TypeScript shape |
|---|---|---|---|
| `requires.capabilities` | The hook cannot run without this capability. | Celilo refuses to invoke the hook unless a provider is loaded. Hook code can assume non-null. | `capabilities.idp: IdpCapability` |
| `optional.capabilities` | The hook *uses* this capability if available, falls back if not. | Loaded into context if a provider is installed; otherwise `undefined`. Hook code must null-check. | `capabilities.monitoring?: MonitoringCapability` |

**Manifest example** — Caddy requires `public_web` (it *is* the web server)
and optionally uses `dns_registrar` for ACME DNS-01 challenges:

```yaml
celilo_contract: "1.0"
id: caddy
name: Caddy

requires:
  capabilities:
    - name: public_web
      version: 1.0.0

optional:
  capabilities:
    - name: dns_registrar
      version: 2.0.0
```

**Hook script** — `defineHook` mirrors the manifest split:

```typescript
import { defineHook } from '@celilo/capabilities';
import type { CaddyConfig } from '../types';

export default defineHook<CaddyConfig, ['public_web'], ['dns_registrar'], void>({
  required: ['public_web'],
  optional: ['dns_registrar'],
  run: async (ctx) => {
    // ctx.capabilities.public_web is PublicWebCapability — guaranteed
    ctx.capabilities.public_web.register_route({ path: '/', ... });

    // ctx.capabilities.dns_registrar is DnsRegistrarCapability | undefined
    if (ctx.capabilities.dns_registrar) {
      await ctx.capabilities.dns_registrar.registerHost({ host: 'www', ip });
    }
  },
});
```

**Why two blocks instead of a per-entry `optional: true` flag?** The
parallel `requires` / `optional` structure is more discoverable when
reading a manifest, matches the `requires` keyword users already learn,
and lets the schema validator and the codegen treat the two
fundamentally different categories of dependency separately.

**Runtime enforcement details:**
- The pre-flight check runs in the hook executor (`invokeHook`),
  immediately before the hook handler is called. It iterates the
  declared `requires.capabilities` list and verifies each name is
  present in `context.capabilities`. If any are missing, the hook fails
  with a clear error and the handler is never invoked.
- A capability is "missing" if no provider module is installed, OR if
  the provider's factory threw at load time. Either way, the hook fails
  fast with the same error.
- The validator (`validateCapabilityNames`) rejects unknown capability
  names in both `requires.capabilities` and `optional.capabilities` at
  module import time, so typos like `dns_register` get caught before
  the module is ever deployed.

### Designing a New Capability

**1. Define the schema** (`schemas/capabilities/mycap-v1.0.0.json`):
```json
{
  "$schema": "http://json-schema.org/draft-07/schema#",
  "type": "object",
  "required": ["name", "version", "server"],
  "properties": {
    "name": { "const": "mycap" },
    "version": { "pattern": "^1\\.0\\.\\d+$" },
    "server": {
      "type": "object",
      "required": ["ip"],
      "properties": {
        "ip": {
          "type": "object",
          "required": ["primary"],
          "properties": {
            "primary": { "type": "string", "format": "ipv4" }
          }
        }
      }
    }
  }
}
```

**2. Document what the capability means**:
- What service does this represent?
- What functions must be provided?
- What data must be registered?

**3. Implement a module that provides it**

**4. Implement a module that requires it** (to validate design)

## Capability Functions

Capability functions let one module call typed methods on another. They're
how, for example, lunacycle's `on_install` hook registers itself as an OIDC
client with authentik. Functions live in plain TypeScript files, get loaded
by Celilo's capability loader, and arrive at consumer hooks via
`HookContext.capabilities`.

### Providing functions

**Step 1**: Declare in your manifest

List the function names under `provides.capabilities[].functions`. This is
metadata — the actual implementation lives in code (next step).

```yaml
provides:
  capabilities:
    - name: idp
      version: 1.0.0
      data:
        auth_url: $self:auth_url
        api_url: "http://$self:container_ip:9000"
      functions:
        - create_oidc_client
        - revoke_oidc_client
```

**Step 2**: Implement a factory in `scripts/<capability>-functions.ts`
using `defineCapabilityFunction`

Convention: the file is named after the capability and default-exports a
`defineCapabilityFunction` call. The compiler infers the required method
signatures from the `capability` literal — missing or wrong-typed methods
are a TypeScript error at the call site.

```typescript
// modules/authentik/scripts/idp-functions.ts
import { defineCapabilityFunction } from '@celilo/capabilities';
import type { AuthentikConfig } from '../celilo/types';

interface AuthentikSecrets {
  authentik_bootstrap_token: string;
  [key: string]: string;
}

export default defineCapabilityFunction<'idp', AuthentikConfig, AuthentikSecrets>({
  capability: 'idp',
  handler: ({ config, secrets, logger }) => {
    const apiUrl = `http://${(config as Record<string, unknown>).container_ip}:9000`;
    const token = secrets.authentik_bootstrap_token;

    return {
      async create_oidc_client(request) {
        // request and return type are inferred from CapabilityRegistry['idp']
        const resp = await fetch(`${apiUrl}/api/v3/providers/oauth2/`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}` },
          body: JSON.stringify(request),
        });
        const data = await resp.json() as { pk: number; client_id: string; client_secret: string };
        return {
          client_id: data.client_id,
          client_secret: data.client_secret,
          provider_id: data.pk,
          application_slug: request.client_name,
        };
      },

      async revoke_oidc_client(_request) { /* ... */ },
      async create_user(_request) { /* ... */ return { user_id: 0, created: true }; },
    };
  },
});
```

Three things to notice:
- The first generic `'idp'` keys into `CapabilityRegistry`, which determines
  the required method signatures. Missing a method or typing one wrong is
  a TypeScript error at the call site.
- The `logger` injected via the factory context is the **hook's** logger
  (the consuming module's). The framework wraps every method on the
  returned object with `wrapWithLogging` (HOOK_API_V2 D6) so each call
  produces `→ idp.create_oidc_client` / `✓` / `✗` markers automatically.
- No registration step is needed beyond the manifest declaration. The
  capability-loader picks up branded `defineCapabilityFunction` outputs
  via the `CONDUCTOR_CAPABILITY_FACTORY_BRAND` symbol the helper attaches.

### Calling functions from a hook script

In any hook of a consuming module, the typed `capabilities` map contains
the loaded function interfaces, keyed by capability name. `requires`
capabilities are non-null; `optional` capabilities may be undefined.

```typescript
// modules/lunacycle/celilo/scripts/setup-web.ts
import { defineHook } from '@celilo/capabilities';
import type { LunacycleConfig } from '../types';

export default defineHook<LunacycleConfig, ['public_web'], ['idp'], 'on_install'>({
  hook: 'on_install',
  requires: ['public_web'],
  optional: ['idp'],
  handler: async ({ config, capabilities, logger }) => {
    // capabilities.public_web is PublicWebCapability — guaranteed non-null
    await capabilities.public_web.publishStaticSite({ ... });

    // capabilities.idp is IdpCapability | undefined — null-check required
    if (capabilities.idp) {
      const result = await capabilities.idp.create_oidc_client({
        client_name: 'lunacycle',
        redirect_uris: [`https://${config.primary_domain}/auth/callback`],
      });
      logger.success(`OIDC client registered: ${result.client_id}`);
    } else {
      logger.warn('idp capability not available, skipping OIDC setup');
    }
  },
});
```

A few things to note:

- `capabilities` only contains capabilities your manifest declares in
  `requires.capabilities` and `optional.capabilities`. Other capabilities
  are not loaded.
- If a `requires` capability has no installed provider, the executor
  refuses to run the hook (Phase 3 pre-flight check) — your handler is
  never invoked.
- If an `optional` capability has no provider, the entry is `undefined`.
  Handle that case explicitly.
- Function calls happen at hook execution time, not during template
  generation. They're not available in `.tpl` files; only the **data** from
  `provides.capabilities[].data` is available there via `$capability:` (and
  via `variables.imports` for piping into Ansible host_vars).

### Higher-level operations on `public_web` (HOOK_API_V2 D4)

The two primitives `register_route` and `upload_static_assets` are
unchanged, but most modules want to do *both at once*: register a route
for a frontend bundle and upload its files. The `public_web` capability
exposes two composed operations to make that the default path.

**`publishStaticSite`** — register + (optionally inject `config.js`) +
upload, in a single call:

```typescript
import { defineHook } from '@celilo/capabilities';
import type { LunacycleConfig } from '../types';

export default defineHook<LunacycleConfig, ['public_web', 'idp'], [], 'on_install'>({
  hook: 'on_install',
  requires: ['public_web', 'idp'],
  optional: [],
  handler: async (ctx) => {
    await ctx.capabilities.public_web.publishStaticSite({
      path: '/lunacycle',
      sourceDir: `${ctx.config.build_artifacts_dir}/dist/apps/lunacycle-web`,
      clientConfig: {
        AUTHENTIK_URL: `https://auth.${ctx.config.primary_domain}/application/o`,
        CLIENT_ID: 'lunacycle-web',
        APPLICATION_SLUG: ctx.config.idp_application,
        REDIRECT_URI: `https://www.${ctx.config.primary_domain}/lunacycle/auth/callback`,
      },
    });

    await ctx.capabilities.public_web.registerReverseProxy({
      path: '/lunacycle/api',
      targetHost: ctx.config.container_ip,
      targetPort: ctx.config.app_port,
      websocket: true,
    });
  },
});
```

**Where did `moduleId` and `slug` go?** As of HOOK_API_V2 Phase 5 (D5),
the framework captures the consuming module's ID inside `createPublicWeb`
when it builds the capability for your hook. Hook authors never see it
or pass it. The slug column on `web_routes` is still populated — the
framework derives it from the path (`/lunacycle` → `lunacycle`,
`/lunacycle/admin` → `lunacycle-admin`) so multiple static sites from
one module each get a distinct `/srv/www/<slug>` directory.

`unregister_routes()` likewise takes no arguments. It removes every
route owned by the calling module.

### `public_web` owns public reachability — wired authoritatively (#328)

When you register a route on a **new public hostname** (via
`register_route`, `publishStaticSite`, or `registerReverseProxy`),
`public_web` **owns making that hostname publicly reachable** — not just
served. On a route for a hostname other than caddy's default, it:

1. Registers the **public A record** via `dns_registrar.registerHost({ fqdn,
   ip: <caddy's firewall external IP> })` — idempotent (a DDNS upsert that
   overwrites a stale/placeholder record), pointed at the shared `:443`
   ingress caddy already opened, so **no per-hostname DNAT is needed**.
2. Registers the matching **internal split-horizon A record** via
   `dns_internal` when an internal resolver is deployed.

This is symmetric with the serving path (`web_routes` is the source of
truth; the provider reconciles from web_routes, celilo#104): registering a route makes the hostname *served*, *publicly
resolvable*, and *internally resolvable* from a single `celilo module
deploy`. You do **not** hand-wire DNS in your hook — publishing through
`public_web` is enough.

**This wiring is AUTHORITATIVE and LOUD, never best-effort (#328 / ce-phz).**
If the public path can't be wired, `register_route` **throws and fails the
deploy** with an actionable message rather than reporting a success that
never reached clients — the "served but silently unreachable" anti-pattern.
It fails loudly when:

- **no `dns_registrar` provider is deployed** → "Deploy a dns_registrar
  module (e.g. namecheap) so register_route can create the public A record."
- **caddy has no known external IP** (its `public_ip` from
  `firewall.exposeService` isn't available) → redeploy caddy, then retry.
- **the registrar write fails** → "the hostname will not be publicly
  reachable and its TLS certificate cannot validate. Fix the dns_registrar
  and redeploy."
- **an internal resolver is deployed but has no target IP** → the internal
  record is required too, and a missing IP fails the deploy.

A prior best-effort version swallowed these as warnings and returned
success; that is gone. A `register_route` that returns *means* the hostname
is wired end-to-end. (The `on_install` cert wait tolerates a hostname whose
certificate is still converging — that's reported distinctly from
"unhealthy" and does not relax this contract; see ce-qrn.)

**What `requires: dns_registrar` on a consumer buys you.** Nothing for
public reachability of your `public_web` routes — `public_web` reaches the
deployed `dns_registrar` provider on its own (the framework loads *all*
available capabilities, not only the ones you require), so a module that
publishes through `public_web` should require **only** `public_web`.
`requires: dns_registrar` is for a module that manages its **own** public
hostname or custom DNS records **directly** from its hooks — e.g.
authentik / forgejo / npm-cache-node call `dns_registrar.registerHost(...)`
themselves. Declaring it gives you the typed, guaranteed-non-null
`ctx.capabilities.dns_registrar`, resolvable `$capability:dns_registrar.*`
template vars, and a deploy-ordering dependency on the registrar. If all you
do is publish a static site or reverse proxy, don't require it.

### Capability call logging (HOOK_API_V2 D6)

Every capability method call is automatically logged by the framework.
You no longer need to wrap calls with `logger.info('Calling X...')`
boilerplate.

Each call produces three log lines:

```
→ public_web.register_route       (info, before the call)
✓ public_web.register_route       (info, after a successful call)
✗ public_web.register_route: ...  (error, on failure — message included, then re-thrown)
```

**The framework logs method names only.** No request parameters, no
result values, no field summaries. The reason is unconditional safety:
capability requests routinely carry secrets (`create_user({ password })`,
`create_oidc_client({ client_secret })`), and maintaining a per-method
allow-list of "fields safe to log" is fragile. The symmetry — never
log payload, never log result — means there's nothing to forget.

**What's still up to you:**
- **Semantic narrative**: "Creating default admin user if not exists",
  "OIDC client already exists, reusing", "Skipping static asset upload
  because no build_artifacts_dir is configured".
- **Warnings about unusual state**: "fall-back IP address detected",
  "no upstream firewall available, skipping NAT setup".
- **Debug-level payload logging when you really need it.** If you're
  debugging a specific capability call you can `logger.info` the
  payload yourself — but be conscious of secrets.

**Don't put secrets in error messages.** Error messages from capability
methods are propagated through the auto-logger as `✗ <cap>.<method>: <message>`.
If your capability function throws an error containing a secret
(`new Error(\`Failed for token ${secret}\`)`), that secret will end up
in the log. Fix the error at the source — never put secret material
into error message strings.

**How it's wired**: the framework's hook executor builds a
`PublicWebCapability` instance per hook invocation, passing in the
hook's logger. `createPublicWeb` calls `wrapWithLogging` on the returned
method table before handing it back. Module-side capability factories
that have migrated to `defineCapabilityFunction` get the same treatment
automatically; legacy factories are wrapped at the loader site until
they migrate. The implementation lives in
`packages/capabilities/src/logging.ts`.

### Typed hook return values (HOOK_API_V2 D7)

`defineHook` accepts an optional `hook` field that names the lifecycle
hook the script implements. When provided, TypeScript derives the
handler's required return type from the v1 contract registry — so
backup hooks are forced to return `{ artifact_count, size_bytes,
schema_version }`, restore hooks must return `{ restored_items }`,
and lifecycle hooks like `on_install` return `void`.

**Void hooks (most common)** — `on_install`, `on_uninstall`,
`container_created`, `health_check`, and `validate_config` return
nothing. The handler can omit the return statement entirely:

```typescript
import { defineHook } from '@celilo/capabilities';
import type { LunacycleConfig } from '../types';

export default defineHook<LunacycleConfig, ['public_web'], ['idp'], 'on_install'>({
  hook: 'on_install',
  requires: ['public_web'],
  optional: ['idp'],
  handler: async ({ config, capabilities }) => {
    await capabilities.public_web.publishStaticSite({ ... });
    if (capabilities.idp) {
      await capabilities.idp.create_oidc_client({ ... });
    }
    // No return needed — HookOutput<'on_install'> = void
  },
});
```

**Hooks with required outputs** — `on_backup`, `on_backup_analyze`,
and `on_restore` must return the contract's required fields, or
TypeScript errors at the `defineHook` call site:

```typescript
export default defineHook<AuthentikConfig, [], [], 'on_backup'>({
  hook: 'on_backup',
  requires: [],
  handler: async ({ config, secrets }) => {
    // ... actually run pg_dump or whatever ...
    return {
      artifact_count: 1,
      size_bytes: 12345,
      schema_version: '2024.10.5',
    };
    // Missing any field → TypeScript error before the hook ever runs
  },
});
```

The hook name uses TypeScript's `const` generic so you can write
`hook: 'on_backup'` without `as const` and the literal type still
flows through inference. The handler's return type is computed via
`HookOutput<'on_backup'>` from
`packages/capabilities/src/contracts.ts`.

**Backwards compat**: pre-Phase-7 callers that omit the `hook` field
still work — the default return type is `void` and any code that's
been working without the new field continues unchanged.

**Why type AND runtime checks?** The executor's `validateHookOutputs`
already enforces the contract at runtime by inspecting the returned
object. The type-level addition is purely for authoring ergonomics:
TypeScript catches the missing field at compile time, before the
hook ever runs. The two layers are complementary — runtime catches
JS code paths that bypass the type check, the type system catches
authoring mistakes earlier in the loop.

The runtime contract registry lives in
`apps/celilo/src/manifest/contracts/v1.ts`. The type-level mirror
lives in `packages/capabilities/src/contracts.ts`. The two MUST stay
in sync; adding a new required output field means updating both
files.

**The `clientConfig` convention** — when `clientConfig` is provided,
the framework writes a small `config.js` file into `sourceDir` *before*
uploading, containing:

```javascript
// Generated by Celilo publishStaticSite — do not edit.
window.__MODULE_CONFIG__ = {"AUTHENTIK_URL":"...","CLIENT_ID":"..."};
```

The frontend reads it from a global. The TypeScript ergonomic shape:

```typescript
declare global {
  interface Window {
    __MODULE_CONFIG__: {
      AUTHENTIK_URL: string;
      CLIENT_ID: string;
      APPLICATION_SLUG: string;
      REDIRECT_URI: string;
    };
  }
}

const config = window.__MODULE_CONFIG__;
```

`config.js` ships next to `index.html` in your `dist/`, gets cached
like any other static asset, and means your build can be environment-
agnostic — Celilo stamps the per-deployment values at upload time.

**When to drop down to the primitives:**

- You need a different filename than `config.js` (some bundlers expect
  e.g. `runtime-config.js`).
- You write the file yourself in your build pipeline and don't want
  Celilo to overwrite it.
- You're publishing assets for a server-rendered framework that has its
  own config-injection mechanism.

In any of those cases, call `register_route` + `upload_static_assets`
directly. The primitives are not deprecated — they're the escape hatch
for unusual layouts.

## User Configuration

### Schema Definition

**schema/user_config.json**:
```json
{
  "$schema": "http://json-schema.org/draft-07/schema#",
  "type": "object",
  "required": ["domain", "admin_email"],
  "properties": {
    "domain": {
      "type": "string",
      "format": "hostname",
      "title": "Domain Name",
      "description": "The domain name for this service (e.g., myapp.example.com)"
    },
    "admin_email": {
      "type": "string",
      "format": "email",
      "title": "Admin Email",
      "description": "Email address for the administrator"
    },
    "enable_feature_x": {
      "type": "boolean",
      "title": "Enable Feature X",
      "default": false
    }
  }
}
```

Celilo will:
1. Generate a form from this schema
2. Validate user input
3. Store in `module_installations.user_config`
4. Make available via `$self:config.*`

### Accessing User Config

```yaml
# In Ansible templates
domain: {{{ $self:config.domain }}}
admin_email: {{{ $self:config.admin_email }}}
```

## Secrets

### ⚠️ celilo generates them. A human never invents one.

**Default to `generate:`.** celilo is the fleet's password generator and manager
wherever it can be, and it both mints AND STORES the value:

```yaml
secrets:
  declares:
    - name: smoketest_bot_password
      type: string
      required: true
      sensitive: true
      generate:
        method: random     # 'random' or 'gpg'
        length: 32
```

Read it back with **`celilo module secret get <module-id> <key>`**. That is how
an operator, a hook, or an e2e fixture obtains the value — nobody needs to have
chosen it.

**`celilo module secret set` is for the exceptions**, not the default:
- a credential somebody ELSE issued — an ISP router login, a registrar API
  password. celilo cannot mint what it does not own.
- a value that must MATCH something outside the fleet.

**The trap:** *"a generated password nothing knows makes the account unusable,
so the operator must supply it."* Generated is only unusable when it is also
DISCARDED, and celilo does not discard it. `wireguard-manager`'s
`smoketest_bot_password` shipped as operator-supplied on exactly that reasoning
and was corrected — its e2e now reads the generated value back and signs in with
it, which proves both halves.

### Schema Definition

**schema/secrets.json**:
```json
{
  "$schema": "http://json-schema.org/draft-07/schema#",
  "type": "object",
  "required": ["db_password", "api_key"],
  "properties": {
    "db_password": {
      "type": "string",
      "format": "password",
      "source": "generated",
      "strength": "high",
      "description": "Database password (auto-generated)"
    },
    "api_key": {
      "type": "string",
      "source": "user",
      "description": "External API key (user must provide)"
    }
  }
}
```

**Sources**:
- `generated`: Celilo generates (high entropy)
- `user`: User must provide
- `module_generated`: From function call (see Function Calls section)

### Using Secrets

```yaml
# In Ansible templates
database:
  password: {{{ $secret:db_password }}}

external_api:
  key: {{{ $secret:api_key }}}
```

Secrets are:
- Encrypted at rest (AES-256-GCM)
- Never logged
- Namespaced per module

## Build System Integration

> **Note**: Currently only `lunacycle` uses the build system, with a simple shell script (`build.script` + `build.artifacts` in manifest). The Nix flakes integration described below is planned but not yet used by any module. The current working pattern is:
> ```yaml
> build:
>   script: ./scripts/build.sh
>   artifacts:
>     - dist/client
>     - dist/server
> ```

Some modules need to build artifacts (binaries, Docker images, etc.) before deployment. Celilo supports automated builds through **Nix flakes** and **Ansible build playbooks**.

### When to Use Builds

**Use builds when**:
- Module needs custom-compiled software (e.g., Caddy with DNS modules)
- Module packages application from source
- Module creates container images
- Module generates configuration files that require preprocessing

**Don't use builds when**:
- Module uses standard packages from distribution repositories
- Module only deploys pre-built Docker images
- Module configuration is simple template expansion

### Build Methods

#### Method 1: Nix Flakes (Recommended for Binaries)

**Best for**: Reproducible binary builds with complex dependencies.

**Structure**:
```
modules/caddy/
├── manifest.yml
├── flake.nix              # Nix build definition
├── flake.lock             # Locked dependencies
├── build/
│   └── caddy-builder.nix  # Build logic
└── terraform/
    └── main.tf.tpl
```

**Example flake.nix**:
```nix
{
  description = "Caddy web server with custom modules";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
  };

  outputs = { self, nixpkgs }: {
    packages.x86_64-linux.caddy = nixpkgs.legacyPackages.x86_64-linux.buildGo122Module {
      pname = "caddy";
      version = "2.7.6";

      src = nixpkgs.legacyPackages.x86_64-linux.fetchFromGitHub {
        owner = "caddyserver";
        repo = "caddy";
        rev = "v2.7.6";
        hash = "sha256-...";
      };

      # Custom modules via modules
      # ...
    };
  };
}
```

**Manifest integration**:
```yaml
build:
  required: true
  method: nix_flake
  flake_attribute: packages.x86_64-linux.caddy
  outputs:
    - result/bin/caddy        # Output artifact path
```

**Build command**:
```bash
# Celilo automatically runs
nix build .#packages.x86_64-linux.caddy
```

**Benefits**:
- Reproducible builds (same inputs → same output)
- Dependency isolation
- Binary caching (Nix store)
- Cross-platform support

#### Method 2: Ansible Build Playbooks

**Best for**: Simple compilation, Docker builds, or asset generation.

**Structure**:
```
modules/myapp/
├── manifest.yml
├── build/
│   ├── build.yml          # Ansible playbook
│   └── tasks/
│       └── compile.yml
└── terraform/
    └── main.tf.tpl
```

**Example build.yml**:
```yaml
---
- name: Build Application
  hosts: localhost
  gather_facts: no

  tasks:
    - name: Install build dependencies
      apt:
        name:
          - gcc
          - make
          - pkg-config
        state: present

    - name: Clone source
      git:
        repo: https://github.com/example/myapp.git
        dest: /tmp/myapp
        version: v1.2.3

    - name: Compile
      shell: |
        cd /tmp/myapp
        make build
      args:
        creates: /tmp/myapp/dist/myapp

    - name: Copy artifact
      copy:
        src: /tmp/myapp/dist/myapp
        dest: "{{ lookup('env', 'CELILO_BUILD_OUTPUT') }}/myapp"
        mode: '0755'
```

**Manifest integration**:
```yaml
build:
  required: true
  method: ansible_playbook
  playbook_path: build/build.yml
  outputs:
    - myapp                   # Artifact name
```

**Build command**:
```bash
# Celilo automatically runs
ansible-playbook build/build.yml
```

**Benefits**:
- Familiar Ansible syntax
- Easy to integrate with existing workflows
- Good for Docker builds (use `docker build` in tasks)

#### Nix Environment Detection and Fallback

**Automatic Nix Detection**:

Celilo automatically detects if a module uses Nix by checking for `flake.nix` in the module directory. If detected, builds run inside `nix develop` shell with all dependencies from the flake.

**Fallback Behavior**:

If `flake.nix` exists but the `nix` command is not available in PATH, Celilo will:
1. Log a warning: `⚠️  flake.nix detected but nix command not available - using system Ansible`
2. Fall back to running the build playbook with system Ansible
3. Continue the build (may succeed or fail depending on dependencies)

**Example** (Caddy module):
```yaml
# manifest.yml
build:
  script: build/playbook.yml
  artifacts:
    - build/caddy-linux-amd64
```

```bash
# With nix available:
$ celilo module build caddy
Building caddy...
ℹ Entering Nix environment (flake.nix detected)...
# Uses: nix develop --command ansible-playbook build/playbook.yml

# Without nix in PATH:
$ celilo module build caddy
Building caddy...
⚠️  flake.nix detected but nix command not available - using system Ansible
# Uses: ansible-playbook build/playbook.yml
```

**When Fallback Works**:
- Build playbook installs its own dependencies (Go, compilers, etc.)
- Dependencies are available system-wide
- Example: Caddy build installs `xcaddy` via Go, doesn't require Nix

**When Fallback Fails**:
- Build requires Nix-specific tools not available system-wide
- Build expects Nix-provided environment variables
- Dependency versions differ between Nix and system

**Best Practice**:

If your build absolutely requires Nix, add validation to your playbook:

```yaml
# build/playbook.yml
- name: Build with Nix dependencies
  hosts: localhost

  tasks:
    - name: Verify Nix environment
      ansible.builtin.command: nix --version
      register: nix_check
      failed_when: nix_check.rc != 0
      changed_when: false

    - name: Fail if Nix unavailable
      ansible.builtin.fail:
        msg: "This build requires Nix. Install from https://nixos.org/"
      when: nix_check.rc != 0
```

### Build Artifacts Storage

**After building**, Celilo stores artifacts in the module's build directory:

```
~/.modules/<module-id>/build/
├── caddy                   # Binary artifact
├── config.json             # Generated config
└── assets/                 # Asset directory
```

**Accessing artifacts in Terraform**:
```hcl
# terraform/main.tf.tpl
resource "null_resource" "upload_binary" {
  provisioner "file" {
    source      = "${path.module}/../build/caddy"
    destination = "/usr/local/bin/caddy"
    connection {
      host = $self:container_ip
    }
  }
}
```

**Accessing artifacts in Ansible**:
```yaml
# ansible/playbook.yml
- name: Deploy binary
  copy:
    src: "{{ lookup('env', 'CELILO_MODULE_DIR') }}/build/caddy"
    dest: /usr/local/bin/caddy
    mode: '0755'
```

### Build Caching

**Nix builds**:
- Automatically cached in Nix store
- Rebuilds only if inputs change
- Share cache across modules

**Ansible builds**:
- Use `creates:` parameter to skip if output exists
- Implement custom caching logic if needed

### Testing Builds

**Local testing**:
```bash
# Test Nix build
cd modules/caddy
nix build .#caddy

# Test Ansible build
ansible-playbook build/build.yml \
  -e "CELILO_BUILD_OUTPUT=$(pwd)/test-output"
```

**Integration tests**:
- Fast tests skip builds (use pre-built artifacts)
- Slow tests run full builds (`bun run test:integration-slow`)

**For testing strategy, see**: [TESTING_STRATEGY.md](./TESTING_STRATEGY.md)

### Build Best Practices

**DO**:
- ✅ Pin versions (Nix flake inputs, git tags, package versions)
- ✅ Validate artifacts (checksums, signatures)
- ✅ Keep builds deterministic (same inputs → same outputs)
- ✅ Document build dependencies in README

**DON'T**:
- ❌ Download random scripts and execute them
- ❌ Use `latest` tags or `main` branches
- ❌ Assume build environment has specific tools installed
- ❌ Hardcode paths in build scripts

### Common Build Patterns

**Pattern: Custom Binary with Modules**
```yaml
# Caddy with Cloudflare DNS module
build:
  method: nix_flake
  flake_attribute: packages.x86_64-linux.caddy
```

**Pattern: Docker Image Build**
```yaml
# Build and save Docker image as tar
build:
  method: ansible_playbook
  playbook_path: build/docker-build.yml
  outputs:
    - myapp-image.tar
```

**Pattern: Asset Compilation**
```yaml
# Compile frontend assets (webpack, vite, etc.)
build:
  method: ansible_playbook
  playbook_path: build/compile-assets.yml
  outputs:
    - assets/bundle.js
    - assets/styles.css
```

### Dependency Specs in a Module Build

`celilo package` runs your `build:` in an **isolated staging copy** of the
module, not in the monorepo. Which dependency spec is safe depends on where the
dep lives:

| Spec | Safe in a module build? | Why |
|------|-------------------------|-----|
| `^1.2.3` / `~1.2.3` (published npm) | ✅ | Resolves from npm during staging. |
| `workspace:^` / `workspace:*` (sibling monorepo package) | ✅ | The packager rewrites the `workspace:` spec to a `file:` path pointing at the live monorepo member before `bun install` runs, so the bundle reflects the **current** workspace source — always fresh, no published-version lag. |
| `file:../../some/path` (relative outside the module) | ❌ | The staging dir has no siblings; relative paths that escape the module don't resolve. |

So a module that bundles a sibling monorepo package (e.g. celilo-website's
`site/package.json` depends on `@celilo/visualizer: workspace:^`) can just build
naturally:

```yaml
build:
  command: cd site && bun install && bun run build
  artifacts:
    - site/dist/index.html
```

No `CELILO_MODULE_SOURCE_DIR` copy dance is needed — the packager resolves the
`workspace:` dep for you (packager breaks workspace: deps in isolated staging, celilo#216). If a `workspace:` dep can't be
matched to a monorepo member, `celilo package` fails loudly naming the offending
dep rather than emitting a cryptic `bun install` error.

## Health Checks

Health checks are implemented as `health_check` hook scripts. The script receives the full `HookContext` and returns structured results.

### Health Check Script Pattern

```typescript
// scripts/health-check.ts
import type { HookContext } from '@/hooks/types';

export default async function healthCheck(context: HookContext) {
  const checks = [];

  // Check service is reachable
  try {
    const response = await fetch(`http://${context.config.container_ip}:8080/health`);
    checks.push({
      name: 'http_service',
      status: response.ok ? 'pass' : 'fail',
      message: `HTTP ${response.status}`,
    });
  } catch (error) {
    checks.push({
      name: 'http_service',
      status: 'fail',
      message: error.message,
    });
  }

  return { checks };
}
```

### Reference Implementations

- **caddy** (`modules/caddy/scripts/health-check.ts`) - Checks Caddy service, HTTP response, DNS resolution
- **greenwave** (`modules/greenwave/scripts/health-check.ts`) - Checks router access, public IP, port forwards
- **iptables** (`modules/iptables/scripts/health-check.ts`) - Checks SSH access, iptables loaded, NAT rules

## Module UI Development

### Creating a Module UI

**1. Initialize UI project**:
```bash
cd modules/mymodule
mkdir -p ui/src
cd ui
bun init
```

**2. Install dependencies**:
```bash
bun add react react-dom
bun add -d vite @vitejs/module-react @originjs/vite-module-federation
```

**3. Create components**:
```typescript
// ui/src/Dashboard.tsx
import React from 'react';

interface ModuleUIProps {
  moduleId: string;
  api: any; // tRPC client
}

const Dashboard: React.FC<ModuleUIProps> = ({ moduleId, api }) => {
  const { data: config } = api.module.getConfig.useQuery({ id: moduleId });

  return (
    <div>
      <h1>My Module Dashboard</h1>
      <p>Domain: {config?.domain}</p>
    </div>
  );
};

export default Dashboard;

// ui/src/index.ts
export { default as dashboard } from './Dashboard';
```

**4. Configure Vite**:
```typescript
// ui/vite.config.ts
import { defineConfig } from 'vite';
import react from '@vitejs/module-react';
import federation from '@originjs/vite-module-federation';

export default defineConfig({
  modules: [
    react(),
    federation({
      name: 'mymodule_ui',
      filename: 'remoteEntry.js',
      exposes: {
        './ui': './src/index.ts',
      },
      shared: ['react', 'react-dom'],
    }),
  ],
});
```

**5. Build**:
```bash
bun run build
```

**6. Reference in manifest**:
```yaml
ui:
  module_path: ui/dist/remoteEntry.js
```

## Testing Your Module

Celilo uses a **three-tier testing strategy**: unit tests, fast integration tests, and slow integration tests. This section explains how to test your module at each level.

### Testing Overview

**Tier 1: Unit Tests** (< 1 second)
- Test manifest parsing and validation
- Test variable resolution logic
- No external dependencies (database, filesystem, network)
- Run on every code change

**Tier 2: Fast Integration Tests** (10-20 seconds)
- Test full module lifecycle (import, configure, generate)
- Uses real database (in-memory SQLite)
- Skips expensive builds (Nix, Docker)
- Run before every commit

**Tier 3: Slow Integration Tests** (3-5 minutes)
- Test complete workflows including builds
- Full builds, Docker builds, real deployments
- Run before releases and major merges

**Tier 4: E2E Tests** (5-15 minutes)
- Test full module deployment in a simulated network environment
- Real SSH, DNS, ACME, and iptables interactions via Docker containers
- Validates the complete lifecycle: import, configure, deploy, health check
- Run before releases; required when changing modules, deploy flow, or capability system
- See [E2E Test Environment](../packages/e2e/README.md) for setup and the `NetworkHandle` API
- Need to drive a real browser against the deployed app? See [Browser-driven tests](../packages/e2e/README.md#browser-driven-tests) — `net.browser()` routes a host-side Playwright browser into the simulated network via SOCKS5; consumers bring their own playwright (no celilo dep)

**For complete testing strategy, see**: [TESTING_STRATEGY.md](./TESTING_STRATEGY.md)

### Adding Your Module to Test Fixtures

**1. Create test configuration** (`test-fixtures/test-values.yml`):
```yaml
modules:
  my-module:                              # Use kebab-case!
    # User configuration
    hostname: "my-app"
    domain: "my-app.example.com"
    admin_email: "admin@example.com"

    # Infrastructure (for fast tests without IPAM)
    vmid: 2150
    container_ip: "10.0.20.150"
    target_node: "pve"

    # Secrets
    api_key: "test-api-key-12345"
    db_password: "test-db-password-67890"
```

**2. Generate golden files**:
```bash
cd apps/celilo

# Generate expected output
bun run src/cli/index.ts module generate my-module \
  --test-mode \
  --output test-fixtures/golden/my-module/

# This creates:
# test-fixtures/golden/my-module/
# ├── terraform/
# │   └── main.tf           # Expected Terraform output
# ├── ansible/
# │   ├── playbook.yml      # Expected Ansible playbook
# │   └── inventory/
# │       ├── hosts.ini
# │       └── host_vars/
# └── metadata.json          # Expected metadata
```

**3. Create integration test**:
```typescript
// test-integration/modules/my-module.test.ts
import { describe, test, expect, beforeEach, afterEach } from 'vitest';
import { setupTestDatabase, cleanupTestDatabase } from '../helpers/database';
import { importModule, generateModule } from '@/module';

describe('my-module', () => {
  let testDb: Database;

  beforeEach(async () => {
    testDb = await setupTestDatabase();
  });

  afterEach(async () => {
    await cleanupTestDatabase(testDb);
  });

  test('imports module successfully', async () => {
    const result = await importModule({
      modulePath: './modules/my-module',
      db: testDb,
    });

    expect(result.success).toBe(true);
    expect(result.module.id).toBe('my-module');
  });

  test('generates Terraform configuration', async () => {
    await importModule({ modulePath: './modules/my-module', db: testDb });

    const generated = await generateModule({
      moduleId: 'my-module',
      db: testDb,
    });

    // Compare against golden files
    const expected = await readGoldenFile('my-module/terraform/main.tf');
    expect(generated.terraform.main).toBe(expected);
  });
});
```

**4. Run tests**:
```bash
# Unit tests (if you added any)
bun test

# Fast integration tests (tests your module import/generate)
bun run test:integration

# Slow integration tests (tests your module build, if applicable)
bun run test:integration-slow
```

### Local Manual Testing

Before submitting to Celilo, test your module manually:

**1. Test Terraform**:
```bash
cd modules/my-module/terraform
terraform init
terraform plan -var="module_id=test-instance"
```

**2. Test Ansible**:
```bash
# Create test inventory
cat > test_inventory <<EOF
[test]
192.168.1.100 ansible_user=root
EOF

# Run playbook
ansible-playbook -i test_inventory ansible/deploy.yml
```

**3. Test manifest validation**:
```bash
cd apps/celilo
bun run src/cli/index.ts module validate ../modules/my-module
```

**4. Test full import**:
```bash
# Import to local Celilo instance
bun run src/cli/index.ts module import ../modules/my-module
```

### Testing with Paths Containing Spaces

**CRITICAL**: Always test with paths containing spaces (macOS default).

```typescript
// In your test fixtures
const testCases = [
  { name: 'simple path', modulePath: '/tmp/my-module' },
  { name: 'path with spaces', modulePath: '/tmp/test modules/my module' },
];

for (const { name, modulePath } of testCases) {
  test(`handles ${name}`, async () => {
    const result = await importModule({ modulePath, db: testDb });
    expect(result.success).toBe(true);
  });
}
```

### Testing Idempotency

**Critical for Ansible playbooks**: Ensure re-running doesn't break things.

**Test approach**:
1. Run playbook → Verify success
2. Run playbook again → Verify "ok" (no changes)
3. Manually modify managed file → Run playbook → Verify restored
4. Manually modify user-managed file → Run playbook → Verify NOT overwritten

**Example**:
```yaml
# Ansible playbook
- name: Deploy initial config
  template:
    src: config.json.j2
    dest: /var/lib/app/config.json
  args:
    creates: /var/lib/app/config.json    # Only run if doesn't exist

# Test:
# 1. Run playbook → config.json created
# 2. Modify config.json manually
# 3. Run playbook → config.json NOT overwritten (user-managed)
```

### Testing Build System

**If your module has builds** (has a `build:` section in manifest):

**Test build script locally**:
```bash
cd modules/my-module
CELILO_BUILD_OUTPUT=$(pwd)/test-output \
  ansible-playbook build/build.yml

# Verify artifact
ls test-output/myapp
```

**Integration test with build**:
```typescript
test('builds module artifacts', async () => {
  const result = await buildModule({
    moduleId: 'my-module',
    skipCache: true,
  });

  expect(result.success).toBe(true);
  expect(result.artifacts).toContain('myapp');
}, 300000); // 5 minute timeout for builds
```

### Common Test Failures

**"Manifest validation failed"**:
- Check YAML syntax with `yamllint manifest.yml`
- Ensure module ID is kebab-case
- Verify all required fields present

**"Variable resolution failed"**:
- Check colon syntax: `$self:config.domain` not `$self.config.domain`
- Verify variable exists in test-values.yml
- Check for typos in variable paths

**"Path not found" (works on Linux, fails on macOS)**:
- Quote all paths in shell commands: `cd "${path}"` not `cd ${path}`
- Test with `test-fixtures/paths-with-spaces/`

**"Test passes alone, fails in suite"**:
- State leakage! Ensure cleanup in `afterEach()`
- Database not reset between tests
- Temporary files not deleted

### Integration Testing Checklist

Before submitting your module:

- [ ] Module ID uses kebab-case (validated)
- [ ] Test values added to `test-fixtures/test-values.yml`
- [ ] Golden files generated and committed
- [ ] Integration test created (imports successfully)
- [ ] Integration test verifies generated output
- [ ] Unit tests pass (`bun test`)
- [ ] Fast integration tests pass (`bun run test:integration`)
- [ ] Slow integration tests pass (if build required: `bun run test:integration-slow`)
- [ ] Tested with paths containing spaces
- [ ] Ansible playbook is idempotent (safe to re-run)
- [ ] Manual testing in dev Celilo instance successful

### N ≥ 2 Coverage Checklist (array / object / map fields)

A test that only ever uses N=1 will pass even when the multi-element path is
broken. Anywhere the framework's public API admits "more than one of X,"
make sure you exercise it with at least two meaningfully different values.

For each field in your manifest whose type is `array`, `object`, or `map`:

- [ ] At least one e2e or integration test exercises it with **N ≥ 2**.
- [ ] The N values are **meaningfully different** (different domains,
      different ports, different zones — not just two copies of the same
      kind of thing).
- [ ] The test asserts behavior that would be **wrong if only the first
      element worked** (e.g. probes the second hostname, not just the first).
- [ ] Add a row to `packages/e2e/COVERAGE.md` describing what's covered
      and what's deferred.

This rule applies equally to capability `data` blocks and `provides /
requires` shapes that admit multiple values. The bug fixed by
`dns_registrar` 4.0.0 escaped the e2e suite for exactly this reason
— see `apps/celilo/designs/DNS_REGISTRAR_MULTI_DOMAIN.md`.

## Best Practices

### DO

✅ **Use variables, not hardcoded values**
```yaml
# Good
server_name {{{ $self:config.domain }}};

# Bad
server_name myapp.example.com;
```

✅ **Make operations idempotent**
```yaml
- name: Install package
  apt:
    name: nginx
    state: present  # Idempotent
```

✅ **Provide clear descriptions**
```yaml
metadata:
  description: "Grafana monitoring and visualization platform"
  # Not: "Grafana"
```

✅ **Use health checks**
```yaml
hooks:
  health_check:
    script: ./scripts/health-check.ts
    timeout: 30000
```

✅ **Document your capability schema**
```json
{
  "description": "Web capability provides reverse proxy services",
  "properties": {
    "server": {
      "description": "Server connection information"
    }
  }
}
```

### DON'T

❌ **Don't use absolute paths**
```yaml
# Bad
command: /usr/bin/mycommand

# Good
command: mycommand
```

❌ **Don't assume network configuration**
```yaml
# Bad
ip: 10.0.20.10  # This might not be available

# Good
ip: dhcp
# Or: Get from Celilo's network config
```

❌ **Don't store secrets in manifest or code**
```yaml
# Bad
password: "hardcoded123"

# Good
password: {{{ $secret:db_password }}}
```

❌ **Don't make modules too complex**
- One module = one service
- Don't try to do everything in one module

❌ **Don't break idempotency**
```yaml
# Bad
- name: Initialize
  shell: "echo 'init' >> /var/log/init.log"
  # This appends every time!

# Good
- name: Initialize
  shell: "echo 'init' > /var/log/init.log"
  args:
    creates: /var/log/init.log
```

## Base-Module Aspects

A module can declare a `base_module_aspect`: an Ansible role celilo applies to
every system in the zones the aspect names, not just to the module's own host.
`knot-unbound-internal`'s `dns-client-config` is the shipping example — it points
every system's `/etc/resolv.conf` at the internal resolver.

Two things to know when writing one.

**It runs on systems created later, not only on the ones that existed when your
module deployed.** celilo applies approved aspects to each newly provisioned
system before that system's own module configures it, so your role must be
idempotent and must not assume it runs once. Eligibility comes from
`applicable_zones` plus the operator's import-time approval; you do not need to
declare `on_new_system_in_zone` to get this.

**Write it out of Ansible modules that support check mode, or the operator
cannot see whether it worked.** `celilo system doctor --deep` verifies coverage
by evaluating your role against each host WITHOUT changing it, and reports
applied / missing / not-measurable. A task that cannot run in check mode is
skipped rather than evaluated, so a role built from `command:` or `shell:`
reports "not measurable" forever — celilo will not claim it is applied, because
nothing was measured, but the operator gets no answer either.

- Prefer: `copy`, `template`, `lineinfile`, `file`, `package`, `service`.
- If a `command:`/`shell:` is unavoidable, give it an honest `changed_when:`
  (and `check_mode:` where the command is genuinely read-only) so its evaluation
  means something.

See `openspec/specs/base-module-aspects/spec.md` for the full contract.

## Common Patterns

> **Note:** The patterns below are illustrative sketches showing how the
> pieces compose. They reference real V2 fields but may omit boilerplate
> (e.g. `celilo_contract`, `secrets`, `hooks`) for brevity. For complete
> working manifests, look at the active modules in `modules/` —
> `caddy`, `authentik`, `homebridge`, `namecheap`, `iptables`, and `greenwave`
> all have full V2-shape manifests you can read.

### Pattern: Web Application + OIDC

A web app that needs DNS, public HTTPS ingress, and OIDC. The app's
`on_install` hook calls into the IDP capability to register itself as an
OIDC client.

```yaml
celilo_contract: "1.0"
id: my-web-app
name: My Web App
version: 1.0.0

requires:
  capabilities:
    - name: dns_registrar
      version: 2.0.0
    - name: public_web
      version: 2.0.0
    - name: idp
      version: 1.0.0
  machine:
    cpu: 1
    memory: 512
    disk: 10
    zone: app

variables:
  owns:
    - name: hostname
      type: string
      required: true
      source: user
    - name: primary_domain
      type: string
      required: false
      source: capability
      derive_from: "$capability:dns_registrar.primary_domain"
  imports: []

hooks:
  on_install:
    script: ./scripts/setup-web.ts
    timeout: 60000
```

The OIDC client registration happens inside `setup-web.ts` (a hook script),
not in the manifest. See [Calling functions from a hook script](#calling-functions-from-a-hook-script).

### Pattern: Database Module

A module that provisions a database container and exposes a `database`
capability so other modules can connect to it.

```yaml
celilo_contract: "1.0"
id: postgres
name: PostgreSQL
version: 1.0.0

requires:
  capabilities: []
  machine:
    cpu: 2
    memory: 2048
    disk: 50
    zone: secure

provides:
  capabilities:
    - name: database
      version: 1.0.0
      data:
        host: "$self:container_ip"
        port: 5432
        engine: postgres

variables:
  owns:
    - name: container_ip
      type: string
      required: true
      source: infrastructure
  imports: []

secrets:
  declares:
    - name: postgres_password
      type: string
      required: true
      generate:
        method: random
        length: 32
        encoding: base64
```

### Pattern: Config-only module (no infrastructure)

A module that only talks to an external HTTP API and exposes a capability,
without deploying any container or VM. Omits `requires.machine` entirely.

```yaml
celilo_contract: "1.0"
id: namecheap
name: Namecheap Dynamic DNS
version: 2.0.0

requires:
  capabilities: []

provides:
  capabilities:
    - name: dns_registrar
      version: 2.0.0
      data:
        provider: namecheap
        primary_domain: $self:primary_domain

variables:
  owns:
    - name: primary_domain
      type: string
      required: true
      source: user
  imports: []

secrets:
  declares:
    - name: ddns_password
      type: string
      required: true
      sensitive: true
```

## Troubleshooting

### Module Won't Import

**Error**: "Manifest validation failed"
- Check manifest.yaml syntax (valid YAML?)
- Ensure all required fields present
- Validate against schema

### Module Stuck in GENERATING

**Error**: Variable resolution failed
- Check logs: `celilo logs <module-id> --phase generating`
- Verify all required variables are available
- Check variable syntax (`:` vs `.`)

### Terraform Apply Failed

**Error**: "Resource creation failed"
- Check Terraform logs
- SSH to Proxmox and check manually
- Verify Proxmox has resources available (storage, network)

### Ansible Failed

**Error**: "Task failed"
- Check Ansible logs
- SSH to container: `celilo ssh <module-id>`
- Run Ansible in verbose mode

### Health Checks Failing

**Error**: "Health checks timed out"
- SSH to container and test manually:
  - `curl http://localhost:8080/health`
  - `systemctl status myservice`
- Check firewall rules
- Increase timeout in health check definition

## Example Modules

### Complete Examples

1. **hello-world**: Minimal module (see Quick Start)
2. **grafana**: Complex module with OIDC, database, web UI
3. **dns-external**: Provides capability, no requirements
4. **authentik**: IDP with function APIs

### Where to Find Them

```bash
# Clone module examples repo
git clone https://github.com/yourusername/celilo-modules.git
cd celilo-modules/examples
```

## Next Steps

1. Study the example modules
2. Create a simple module following Quick Start
3. Test in a development Celilo instance
4. Join the community: https://discord.gg/celilo
5. Share your module!

## Getting Help

- **Documentation**: https://celilo.dev/docs
- **Discord**: https://discord.gg/celilo
- **GitHub Issues**: https://github.com/yourusername/celilo/issues
- **Module Registry**: https://modules.celilo.dev
