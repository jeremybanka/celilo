# Module Development Guide

## Status
🚧 **DRAFT** - Not yet reviewed

## Document Purpose

This is a comprehensive guide for developers creating Conductor modules.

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
- [E2E Test Environment](../conductor/e2e/README.md) - End-to-end testing setup

## Module Categories

Conductor modules fall into three categories based on how they interact with infrastructure:

| Category | Description | `resources` section | Terraform | Ansible | Examples |
|---|---|---|---|---|---|
| **Full Infrastructure** | Deploys a new LXC container via a container service (Proxmox, Digital Ocean, etc.) | `machine` + `terraform` + `ansible` | Yes | Yes | caddy, homebridge |
| **Earmarked Machine** | Configures a pre-existing machine from the machine pool | No `resources` section; uses `$machine:` variable derivation | No | No (hooks only) | iptables |
| **External Service** | Configures external APIs or devices without deploying infrastructure | No `resources` section | No | No (hooks only) | greenwave, namecheap |

**Full Infrastructure** modules are the most common. They declare machine resource requirements, Terraform templates for provisioning, and Ansible playbooks for configuration.

**Earmarked Machine** modules operate on machines already in the pool. They derive configuration from the machine record (IP address, zones) via `$machine:` variables and use hooks for validation and health checks.

**External Service** modules talk to APIs or devices outside the Conductor-managed network. They use hooks to validate credentials and check health, and may provide capabilities to other modules (e.g., namecheap provides `dns_registrar`).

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
id: hello-world
name: Hello World
version: 1.0.0
description: "A simple hello world module"

requires:
  capabilities: []

provides:
  capabilities: []

resources:
  machine:
    cpu: 1
    memory: 512
    disk: 8
    zone: app
  terraform:
    - main.tf.tpl
  ansible:
    - playbook.yml.tpl

variables:
  declares: []
  uses: []

secrets:
  declares: []

hooks:
  health_check:
    script: ./scripts/health-check.ts
    timeout: 15000
```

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
              <h1>Hello from Conductor!</h1>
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

That's it! This module:
1. Creates an LXC container in Proxmox
2. Installs nginx
3. Serves a simple HTML page

### Testing Your Module

```bash
# Package module
tar -czf hello-world.tar.gz hello-world/

# Import into Conductor
# (Use the web UI or API)
```

## Zero-Configuration Modules (Phase 0 Part 4)

**NEW**: Conductor now supports zero-configuration modules that automatically derive infrastructure settings during generation. This reduces configuration from 15+ manual commands to zero for standard modules.

### What Gets Auto-Configured

When you run `conductor module generate`, Conductor automatically assigns:

1. **Hostname & Zone** - From well-known capabilities
2. **VMID & Container IP** - From IPAM (IP Address Management)
3. **Network Configuration** - Gateway, VLAN, subnet, bridge from zone
4. **VM Resources** - CPU cores, memory, disk, storage from manifest defaults

### Before vs After

**Before** (Manual Configuration - 15+ commands):
```bash
conductor module import caddy
conductor module config set caddy vmid 2120
conductor module config set caddy hostname www
conductor module config set caddy container_ip "10.0.10.10/24"
conductor module config set caddy gateway "10.0.10.254"
conductor module config set caddy vlan 10
conductor module config set caddy subnet "10.0.10.0/24"
conductor module config set caddy bridge "vmbr0"
conductor module config set caddy cores 2
conductor module config set caddy memory 2048
conductor module config set caddy storage "datacenter"
conductor module config set caddy disk 20
# ... plus app-specific config
conductor module generate caddy
```

**After** (Zero-Config):
```bash
conductor module import caddy
conductor module generate caddy  # All infrastructure auto-configured!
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
- `dns_internal` → hostname=`dns-int`, zone=`app` (Internal DNS resolver)
- `auth` → hostname=`auth`, zone=`secure` (Authentication/IdP)
- `database` → hostname=`db`, zone=`secure` (Database servers)

#### 2. Declare Container Variables (for IPAM)

Declare `vmid` and `container_ip` variables to enable automatic IPAM allocation:

```yaml
# manifest.yml
variables:
  declares:
    - name: vmid
      type: integer
      required: true
      source: user
      description: "Proxmox VM ID (auto-allocated from 2100+)"

    - name: container_ip
      type: string
      required: true
      source: user
      description: "Container IP address with CIDR (auto-allocated from zone subnet)"
```

Conductor will automatically:
- Allocate next available VMID (starting from 2100)
- Allocate next available IP from the zone's subnet
- Skip reserved VMIDs and IPs
- Ensure sequential allocation across modules

#### 3. Specify VM Resource Defaults

Add recommended VM resources in your manifest:

```yaml
# manifest.yml
resources:
  vm:
    cpu: 2          # Recommended CPU cores
    memory: 2048    # Recommended memory in MB
    disk: 20        # Recommended disk size in GB
    storage: "datacenter"  # Recommended Proxmox storage
    zone: dmz       # Required network zone
```

Conductor will automatically apply these defaults if not manually configured.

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
id: caddy
name: Caddy Reverse Proxy
version: 1.0.0
description: Automatic HTTPS reverse proxy with Caddy

# Well-known capability → auto-assigns hostname=www, zone=dmz
provides:
  capabilities:
    - name: public_web
      version: 1.0.0
      data:
        server:
          ip:
            primary: $self:container_ip
          port: 443

# Declare container variables → enables IPAM auto-allocation
variables:
  declares:
    - name: vmid
      type: integer
      required: true
      source: user

    - name: container_ip
      type: string
      required: true
      source: user

    # App-specific variables (user still configures these)
    - name: domain
      type: string
      required: true
      source: user
      description: "Primary domain name"

# VM resource defaults → auto-applied if not configured
resources:
  vm:
    cpu: 2
    memory: 2048
    disk: 20
    storage: "datacenter"
```

**Usage**:
```bash
# Import module
conductor module import ./modules/caddy

# Configure ONLY app-specific settings
conductor module config set caddy domain "example.com"

# Generate - everything else is automatic!
conductor module generate caddy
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
conductor module config set caddy hostname custom-web

# Override VMID
conductor module config set caddy vmid 9999

# Override network config
conductor module config set caddy gateway "10.0.10.254"

conductor module generate caddy  # Uses overrides
```

**Rule**: Explicit configuration always wins over auto-configuration.

### Debugging Zero-Config

Use debugging commands to see what was auto-configured:

```bash
# Show all configuration (user + auto-derived)
conductor module show-config caddy

# Show zone and network configuration
conductor module show-zone caddy

# List all IPAM allocations
conductor ipam list-allocations
```

### IPAM Management

Reserve VMIDs and IPs for existing infrastructure:

```bash
# Reserve VMID for existing VM
conductor ipam vmid reserve 2100 --reason "Existing Proxmox VM"

# Reserve IP range for infrastructure
conductor ipam ip reserve 10.0.10.1-10.0.10.9 --zone dmz --reason "Infrastructure IPs"

# List reservations
conductor ipam vmid list-reservations
conductor ipam ip list-reservations
```

### VPS/External Modules

Modules in the `external` zone (VPS/cloud) skip network auto-derivation:

```yaml
resources:
  vm:
    zone: external  # VPS module - no VLAN/bridge needed

variables:
  declares:
    - name: vps_ip     # Manual IP instead of container_ip
      type: string
      required: true
      source: user
```

### Migration from Manual Config

Existing modules with manual configuration continue to work unchanged. To adopt zero-config:

1. **Add well-known capability** to manifest (if applicable)
2. **Add VM resource defaults** to manifest
3. **Remove manual config** (or keep as overrides)
4. **Regenerate** module

Backward compatibility: Modules without well-known capabilities or IPAM variables continue to work with manual configuration.

## Identifier Naming Conventions

**CRITICAL**: Conductor uses **kebab-case** for all user-facing identifiers.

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
- npm packages: `@conductor/dns-external`
- Docker images: `conductor/dns-external`
- Kubernetes resources: `name: dns-external`
- Git repositories: `github.com/conductor/dns-external`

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

Conductor validates module IDs at import:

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
id: module-name                  # Unique identifier (kebab-case)
name: "Human-Readable Name"     # Display name
version: 1.0.0                  # Semantic version
description: "Short description"
```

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

### Resources

Resources are only required for full infrastructure modules. Earmarked machine and external service modules omit this section entirely.

```yaml
resources:
  machine:
    cpu: 2                      # CPU cores
    memory: 2048                # Memory in MB
    disk: 20                    # Disk in GB
    storage: datacenter         # Storage pool name (optional)
    zone: dmz                   # Network zone
  terraform:
    - main.tf.tpl               # Terraform templates (.tpl extension)
    - variables.tf.tpl
    - outputs.tf.tpl
  ansible:
    - playbook.yml.tpl          # Ansible playbook templates
```

### Variables

```yaml
variables:
  # Variables your module declares
  declares:
    - name: primary_domain
      type: string
      required: true
      description: "Domain name for the service"
      source: user              # User provides during interview

    - name: target_node
      type: string
      required: false
      description: "Proxmox node (auto-derived from container service)"
      source: infrastructure    # Auto-derived, not user input

    - name: hostname
      type: string
      required: true
      description: "Container hostname"
      source: system            # Derived from system config
      derive_from: "$system:primary_domain"

  # Variables consumed from other modules via capabilities
  uses: []
```

**Variable sources:**
- `user` - User provides value during configuration interview
- `system` - Derived from system-wide config via `derive_from: "$system:..."`
- `infrastructure` - Auto-derived from container service (target_node, lxc_template)
- For earmarked machine modules, use `derive_from: "$machine:ipAddress"` or `"$machine:zones"`

### Function Calls

```yaml
requires_function_calls:
  # Functions to call during installation
  - capability: idp
    function: create_oidc_client
    phase: configuration        # When to call: configuration, pre_deploy, post_deploy
    parameters:
      client_name: "$self:module_id"
      redirect_uris:
        - "https://$self:config.domain/callback"
    returns:
      oidc_client_id:
        store_as: oidc_client_id
        type: string
      oidc_client_secret:
        store_as: oidc_client_secret
        type: secret

lifecycle:
  # Cleanup functions when module is uninstalled
  on_uninstall:
    - capability: idp
      function: revoke_oidc_client
      parameters:
        client_id: "$self:oidc_client_id"
```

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

Some modules also provide JSON Schema files in `schema/user_config.json` and `schema/secrets.json` for UI form generation, but the manifest `variables.declares` and `secrets.declares` sections are the primary source of truth.

### Hooks

Hooks are TypeScript scripts that run at specific points in the module lifecycle. Each hook specifies a script path and timeout in milliseconds.

**Lifecycle hooks** (5 types defined in `src/hooks/types.ts`):

| Hook | When it fires | Example use |
|---|---|---|
| `validate_config` | Before deployment, after user configuration | Test API credentials, verify SSH access |
| `container_created` | After infrastructure provisioning, before Ansible | Initialize provider APIs for new container IP |
| `on_install` | After successful Ansible deployment | Register DNS, set up reverse proxy routes |
| `on_uninstall` | During module removal | Unregister routes, clean up cross-module state |
| `health_check` | Status verification (post-deploy and on-demand) | Check service running, verify connectivity |

```yaml
hooks:
  validate_config:
    script: ./scripts/validate-config.ts
    timeout: 15000
  on_install:
    script: ./scripts/setup-network.ts
    timeout: 30000
    outputs:
      - public_ip               # Stored as module secret after execution
  on_uninstall:
    script: ./scripts/teardown-web.ts
    timeout: 30000
  health_check:
    script: ./scripts/health-check.ts
    timeout: 30000
```

**Capability function hooks** can also appear in the `hooks:` section. These are invoked by other modules via cross-module function calls, not by lifecycle events:

```yaml
hooks:
  register_host:                # Called by other modules via dns_registrar capability
    script: ./scripts/register-host.ts
    timeout: 30000
    inputs:
      - host
      - ip
    outputs:
      - registered_ip
```

**Hook context**: All hooks receive a `HookContext` with access to `config` (module configuration), `secrets` (decrypted), `logger`, `capabilities` (functions from provider modules), and `debug` flag.

### Health Checks

Health checks are implemented as hook scripts (not a separate manifest section). The hook script has full control over what "healthy" means and returns structured pass/warn/fail results.

```yaml
# Health checks are just the health_check hook:
hooks:
  health_check:
    script: ./scripts/health-check.ts
    timeout: 30000
```

The health check script typically verifies service connectivity, API responsiveness, and configuration validity. See `conductor/modules/caddy/scripts/health-check.ts` for a reference implementation.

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

Conductor supports **two syntaxes** for variable references:

#### Simple Syntax: `$type:path`

Used for standalone variables that don't need concatenation.

```hcl
# Terraform examples
vmid = $self:vmid                    # Simple: standalone value
hostname = "$self:hostname"          # Simple: in quotes
cores = $self:resources.vm.cpu       # Simple: nested path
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
size = "${self:resources.vm.disk}G"                     # Disk size with unit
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

**Important**: Conductor uses **colon-based syntax** to avoid conflicts with Terraform.

```hcl
# Conductor variables (processed during generation)
vmid = $self:vmid                         # Conductor (colon after type)
size = "${self:resources.vm.disk}G"       # Conductor (colon after type)

# Terraform variables (Terraform processes during apply)
password = "${var.root_password}"         # Terraform (uses dot)
ssh_keys = "${var.ssh_public_key}"        # Terraform (uses dot)
ip = "${local.container_ip}"              # Terraform (uses dot)
```

**Conductor only matches patterns with colons.** Terraform variables use dots, so they coexist safely.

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
- Reference Conductor system configuration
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

**Stage 1**: Conductor resolves its variables (at generation time):
```hcl
# terraform/main.tf.tpl
resource "proxmox_lxc" "app" {
  # Conductor processes these
  vmid = $self:vmid
  hostname = "$self:hostname"
  cores = $self:resources.vm.cpu

  rootfs {
    size = "${self:resources.vm.disk}G"
  }

  # Terraform processes these (Conductor ignores them)
  password = "${var.root_password}"
  ssh_keys = "${var.ssh_public_key}"
}
```

**Stage 2**: Ansible/Terraform resolve their native syntax (at runtime):
```yaml
# ansible/playbook.yml.tpl (after Conductor processing)
- name: Configure DNS
  vars:
    dns_server: "192.168.0.1"          # Conductor already resolved
    primary_domain: "example.com"      # Conductor already resolved
    config_path: "{{ ansible_env.HOME }}"  # Ansible will resolve
```

### Variable Declaration Best Practices

**DO**: Declare what you export
```yaml
variables:
  declares:
    - name: api_endpoint
      source: computed
      value: "https://$self:config.domain/api"
```

**DO**: Declare what you need from others
```yaml
variables:
  requires:
    - name: dns_server
      source: capability
      capability: dns-external
      path: server.ip.primary
```

**DON'T**: Hardcode values that might change
```yaml
# Bad
proxy_pass http://10.0.20.10:8080;

# Good
proxy_pass http://{{{ $capability:backend.server.ip.primary }}}:8080;
```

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
await conductorAPI.registerCapability('web', {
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
capabilities:
  requires:
    - name: dns-external
      version: 1.0.0
```

Conductor will:
1. Check if any module provides `dns-external`
2. Block installation until dependency is met
3. Make capability data available via `$capability:dns-external.*`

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

## Function Calls

### Providing Functions

**Step 1**: Declare in manifest
```yaml
capabilities:
  provides:
    - name: idp
      version: 1.0.0
```

**Step 2**: Create API service with functions
```typescript
// modules/mymodule/api/functions.ts

import { router, publicProcedure } from './trpc';
import { z } from 'zod';

export const functionsRouter = router({
  my_function: publicProcedure
    .input(z.object({
      param1: z.string(),
      param2: z.number(),
    }))
    .mutation(async ({ input }) => {
      // Do something
      const result = await doSomething(input.param1, input.param2);

      return {
        output1: result.value,
        output2: result.secret, // Will be encrypted if marked type: secret
      };
    }),
});
```

**Step 3**: Register capability with functions
```typescript
await conductorAPI.registerCapability('idp', {
  name: 'idp',
  version: '1.0.0',
  functions: {
    api_endpoint: 'http://localhost:8080',
    available_functions: ['my_function', 'another_function'],
  },
});
```

### Calling Functions

```yaml
requires_function_calls:
  - capability: idp
    function: my_function
    phase: configuration
    parameters:
      param1: "$self:config.some_value"
      param2: 42
    returns:
      output1:
        store_as: my_output
        type: string
      output2:
        store_as: my_secret
        type: secret  # Will be encrypted
```

Access returned data:
- `$self:my_output` - Plaintext
- `$secret:my_secret` - Encrypted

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

Conductor will:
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
- `generated`: Conductor generates (high entropy)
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

Some modules need to build artifacts (binaries, Docker images, etc.) before deployment. Conductor supports automated builds through **Nix flakes** and **Ansible build playbooks**.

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
# Conductor automatically runs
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
        dest: "{{ lookup('env', 'CONDUCTOR_BUILD_OUTPUT') }}/myapp"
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
# Conductor automatically runs
ansible-playbook build/build.yml
```

**Benefits**:
- Familiar Ansible syntax
- Easy to integrate with existing workflows
- Good for Docker builds (use `docker build` in tasks)

#### Nix Environment Detection and Fallback

**Automatic Nix Detection**:

Conductor automatically detects if a module uses Nix by checking for `flake.nix` in the module directory. If detected, builds run inside `nix develop` shell with all dependencies from the flake.

**Fallback Behavior**:

If `flake.nix` exists but the `nix` command is not available in PATH, Conductor will:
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
$ conductor module build caddy
Building caddy...
ℹ Entering Nix environment (flake.nix detected)...
# Uses: nix develop --command ansible-playbook build/playbook.yml

# Without nix in PATH:
$ conductor module build caddy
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

**After building**, Conductor stores artifacts in the module's build directory:

```
~/.conductor/modules/<module-id>/build/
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
    src: "{{ lookup('env', 'CONDUCTOR_MODULE_DIR') }}/build/caddy"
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
  -e "CONDUCTOR_BUILD_OUTPUT=$(pwd)/test-output"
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

Conductor uses a **three-tier testing strategy**: unit tests, fast integration tests, and slow integration tests. This section explains how to test your module at each level.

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
- See [E2E Test Environment](../conductor/e2e/README.md) for setup and the `NetworkHandle` API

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
cd conductor/backend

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

Before submitting to Conductor, test your module manually:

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
cd conductor/backend
bun run src/cli/index.ts module validate ../modules/my-module
```

**4. Test full import**:
```bash
# Import to local Conductor instance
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
CONDUCTOR_BUILD_OUTPUT=$(pwd)/test-output \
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
- [ ] Manual testing in dev Conductor instance successful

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
# Or: Get from Conductor's network config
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

## Common Patterns

### Pattern: Web Application + OIDC

```yaml
capabilities:
  requires:
    - name: dns-external
    - name: web
    - name: idp

requires_function_calls:
  - capability: idp
    function: create_oidc_client
    phase: configuration
    parameters:
      client_name: "$self:module_id"
      redirect_uris: ["https://$self:config.domain/callback"]
    returns:
      oidc_client_id: { store_as: oidc_client_id, type: string }
      oidc_client_secret: { store_as: oidc_client_secret, type: secret }
```

### Pattern: Database Module

```yaml
resources:
  - type: lxc
    name: db-container

secrets:
  postgres_password:
    source: generated
    strength: high

variables:
  declares:
    - name: db_host
      source: terraform_output
      output_name: ip_address
    - name: db_port
      source: config
      value: "5432"
```

### Pattern: Background Worker

```yaml
resources:
  - type: lxc
    name: worker-container

capabilities:
  requires:
    - name: message-queue  # Requires a queue service

variables:
  requires:
    - name: queue_url
      source: capability
      capability: message-queue
      path: connection.url
```

## Troubleshooting

### Module Won't Import

**Error**: "Manifest validation failed"
- Check manifest.yaml syntax (valid YAML?)
- Ensure all required fields present
- Validate against schema

### Module Stuck in GENERATING

**Error**: Variable resolution failed
- Check logs: `conductor logs <module-id> --phase generating`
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
- SSH to container: `conductor ssh <module-id>`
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
git clone https://github.com/yourusername/conductor-modules.git
cd conductor-modules/examples
```

## Next Steps

1. Study the example modules
2. Create a simple module following Quick Start
3. Test in a development Conductor instance
4. Join the community: https://discord.gg/conductor
5. Share your module!

## Getting Help

- **Documentation**: https://conductor.dev/docs
- **Discord**: https://discord.gg/conductor
- **GitHub Issues**: https://github.com/yourusername/conductor/issues
- **Module Registry**: https://modules.conductor.dev
