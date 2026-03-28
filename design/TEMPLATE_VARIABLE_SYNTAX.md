# Template Variable Syntax

**Status**: ✅ Complete
**Created**: 2026-03-09
**Last Updated**: 2026-03-09

---

## Overview

Conductor uses a template variable syntax that allows modules to reference configuration, secrets, capabilities, and system settings within Terraform and Ansible templates. This document defines the syntax, provides usage guidelines, and explains how Conductor variables coexist safely with Terraform's native variable syntax.

---

## Variable Syntax

Conductor supports **two syntaxes** for variable references:

### Simple Syntax: `$type:path`

Used for standalone variables that don't need concatenation.

```hcl
# Terraform examples
vmid = $self:vmid
target_node = $self:target_node
hostname = "$self:hostname"
cores = $self:resources.vm.cpu
```

```yaml
# Ansible examples
app_port: $self:bridge_port
domain: "$system:primary_domain"
dns_server: "$capability:dns_external.server.ip.primary"
```

**When to use**:
- Variable stands alone
- Variable is in quotes and not concatenated
- Clarity is prioritized

### Braced Syntax: `${type:path}`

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

**When to use**:
- Concatenating with suffixes (G, MB, /api, etc.)
- Building URLs or paths
- Mixing multiple variables in one string
- Avoiding ambiguity in complex expressions

---

## Variable Types

### 1. Self Variables: `$self:path`

Reference the module's own configuration or Terraform outputs.

**Examples**:
```hcl
vmid = $self:vmid
hostname = "$self:hostname"
disk_size = "${self:resources.vm.disk}G"
```

**Sources**:
- User configuration (from `conductor module config set`)
- Terraform outputs (after deployment)
- Computed values (derived from other variables)

**Namespace**: Scoped to the module. Each module has its own `$self:` namespace.

---

### 2. System Variables: `$system:path`

Reference system-wide configuration managed by Conductor.

**Examples**:
```hcl
primary_domain = "$system:primary_domain"
dns_server = "$system:dns.primary"
subnet = "$system:network.dmz.subnet"
```

**Common system variables**:
```
$system:primary_domain           # example.com
$system:dns.primary              # 192.168.0.1
$system:dns.fallback             # "8.8.8.8 1.1.1.1"
$system:network.dmz.vlan         # 10
$system:network.dmz.gateway      # 10.0.10.254
$system:network.dmz.subnet       # 10.0.10.0/24
$system:proxmox.api_url          # https://proxmox.example.com:8006/api2/json
$system:proxmox.default_target_node  # pve
```

**Namespace**: Global, managed via `conductor system config set`.

---

### 3. Secret Variables: `$secret:name`

Reference encrypted secrets stored in the database.

**Examples**:
```yaml
# Ansible
api_key: "$secret:api_key"
db_password: "$secret:db_password"
```

**Namespace**: Scoped to the module. Each module has its own secrets namespace. `caddy`'s `$secret:api_key` is different from `authentik`'s `$secret:api_key`.

**Security**: Secrets are encrypted at rest with AES-256-GCM. Decrypted only during template generation.

---

### 4. System Secret Variables: `$system_secret:name`

Reference system-wide encrypted secrets.

**Examples**:
```hcl
root_password = "$system_secret:proxmox.root_password"
```

**Namespace**: Global, managed via `conductor system secret set`.

**Use case**: Secrets shared across modules (Proxmox credentials, etc.).

---

### 5. Capability Variables: `$capability:name.path`

Reference data provided by other modules through capabilities.

**Examples**:
```yaml
dns_server_ip: "$capability:dns_external.server.ip.primary"
tsig_key_name: "$capability:dns_external.tsig.key_name"
```

**How it works**:
1. Module declares it provides a capability (e.g., `dns_external`)
2. Module registers capability data during installation
3. Other modules reference that data via `$capability:dns_external.*`

**Namespace**: Global. Capability names must be unique across all modules.

---

## Coexistence with Terraform

### The Problem

Terraform uses `${...}` syntax for its own variables:
```hcl
hostname = "${var.hostname}"          # Terraform variable
ip = "${local.ip_address}"            # Terraform local
resource_id = "${proxmox_lxc.app.id}" # Terraform resource reference
```

If Conductor also used `${...}` without differentiation, we'd have conflicts.

### The Solution: Colon-Based Differentiation

Conductor variables **require a colon** after the type:
- **Conductor**: `${self:disk}`, `${system:domain}` (has colon)
- **Terraform**: `${var.hostname}`, `${local.ip}` (uses dot)

This allows both syntaxes to coexist in the same `.tf.tpl` file:

```hcl
# modules/caddy/terraform/main.tf.tpl
resource "proxmox_lxc" "caddy" {
  # Conductor variables (we process during generation)
  target_node = "$self:target_node"         # Simple syntax
  vmid = $self:vmid                         # Simple syntax
  cores = $self:resources.vm.cpu            # Simple syntax

  rootfs {
    storage = "$self:resources.vm.storage"  # Simple syntax
    size = "${self:resources.vm.disk}G"     # Braced syntax with suffix
  }

  # Terraform variables (Terraform processes during apply)
  password = "${var.root_password}"         # Ignored by Conductor (uses dot)
  ssh_keys = "${var.ssh_public_key}"        # Ignored by Conductor (uses dot)
}
```

### Processing Flow

1. **Conductor processes `.tf.tpl`** → Resolves `$self:`, `$system:`, etc. → Outputs `main.tf`
2. **Terraform processes `main.tf`** → Resolves `${var.*}`, `${local.*}` → Applies infrastructure

No conflicts because:
- Conductor only matches patterns with colons
- Terraform only sees dotted patterns in the generated output

---

## Template Processing

### Template File Extensions

**`.tpl` files**: Templates processed by Conductor

Examples:
- `main.tf.tpl` → Conductor resolves variables → `main.tf` (Terraform then processes)
- `playbook.yml.tpl` → Conductor resolves variables → `playbook.yml` (Ansible then processes)
- `config.json.tpl` → Conductor resolves variables → `config.json` (application consumes)

**Non-`.tpl` files**: Passed through unchanged

Examples:
- `outputs.tf` → Copied as-is (no Conductor processing)
- `README.md` → Copied as-is

### Two-Stage Processing

Many templates undergo **two stages** of variable resolution:

**Stage 1: Conductor Variables** (at generation time)
```yaml
# playbook.yml.tpl
- name: Configure DNS
  vars:
    dns_server: "$system:dns.primary"       # Conductor resolves
    primary_domain: "$system:primary_domain" # Conductor resolves
```

**Stage 2: Ansible/Terraform Variables** (at runtime)
```yaml
# Generated playbook.yml (after Conductor processing)
- name: Configure DNS
  vars:
    dns_server: "192.168.0.1"              # Conductor resolved
    primary_domain: "example.com"          # Conductor resolved
    config_path: "{{ ansible_env.HOME }}"  # Ansible will resolve
```

**Key principle**: Conductor processes `$type:path` and `${type:path}`. Ansible/Terraform process their own native syntax (`{{ }}`, `${var.*}`).

---

## Usage Examples

### Basic Variable Usage

```hcl
# Terraform
resource "proxmox_lxc" "app" {
  vmid = $self:vmid                    # Simple: standalone value
  hostname = "$self:hostname"          # Simple: in quotes
  cores = $self:resources.vm.cpu       # Simple: nested path
  memory = $self:resources.vm.memory   # Simple: nested path
}
```

### Concatenation

```hcl
# Disk size with unit suffix
rootfs {
  size = "${self:resources.vm.disk}G"
}

# URL construction
api_endpoint = "${system:protocol}://${system:host}:${system:port}/api"

# Image name with version
image = "${system:registry}/${self:app_name}:${self:version}"

# Path construction
data_dir = "${system:base_path}/${self:app_name}/data"
```

### Mixed Conductor and Terraform Variables

```hcl
resource "proxmox_lxc" "caddy" {
  # Conductor variables
  target_node = "$self:target_node"
  vmid = $self:vmid
  hostname = "$self:hostname"

  # Mixed: Conductor + Terraform
  cores = $self:resources.vm.cpu        # Conductor
  memory = $self:resources.vm.memory    # Conductor

  # Terraform variables (Conductor ignores these)
  password = "${var.root_password}"
  ssh_keys = "${var.ssh_public_key}"

  network {
    # Conductor variable
    bridge = "$system:network.dmz.bridge"
    # Terraform local (Conductor ignores)
    ip = "${local.container_ip}"
  }
}
```

### Capability References

```yaml
# Ansible playbook using DNS capability
- name: Configure ACME DNS
  vars:
    dns_server: "$capability:dns_external.server.ip.primary"
    dns_port: 53
    tsig_key_name: "$capability:dns_external.tsig.key_name"
    tsig_algorithm: "$capability:dns_external.tsig.algorithm"
    tsig_secret: "$secret:tsig_secret"
```

### System Variables in URLs

```yaml
# Grafana configuration
grafana_url: "${system:protocol}://${self:hostname}.${system:primary_domain}"
# Resolves to: https://grafana.example.com

api_endpoint: "${system:base_url}/api/v1"
# Resolves to: https://api.example.com/api/v1
```

---

## Best Practices

### 1. Use Simple Syntax by Default

Prefer simple syntax for clarity:

```hcl
# Good: Clear and simple
vmid = $self:vmid
hostname = "$self:hostname"

# Avoid: Unnecessary braces
vmid = ${self:vmid}           # Braces not needed here
hostname = "${self:hostname}" # Braces not needed here
```

### 2. Use Braced Syntax for Concatenation

Use braced syntax when building strings:

```hcl
# Good: Clear intent
size = "${self:disk}G"
url = "${system:protocol}://${system:host}/api"

# Bad: Doesn't work
size = "$self:diskG"  # Parser stops at 'G', looks for $self:diskG
```

### 3. Quote Shell Commands

Always quote variables used in shell commands:

```yaml
# Bad: Breaks with spaces in path
- name: Build application
  shell: cd {{ build_path }} && make

# Good: Works with spaces
- name: Build application
  shell: cd "{{ build_path }}" && make
```

### 4. Keep Conductor and Tool Variables Separate

Don't mix Conductor variable resolution with runtime tool resolution:

```yaml
# Bad: Confusing mix
app_path: "$system:base_path/{{ app_name }}"

# Good: One or the other
app_path: "${system:base_path}/${self:app_name}"  # All Conductor
app_path: "{{ base_path }}/{{ app_name }}"        # All Ansible
```

### 5. Use Meaningful Variable Names

Choose descriptive names that indicate purpose:

```yaml
# Good: Clear intent
dns_server: "$capability:dns_external.server.ip.primary"

# Bad: Ambiguous
dns: "$capability:dns_external.server.ip.primary"
```

---

## Testing Variable Resolution

### Test with Paths Containing Spaces

macOS default directories contain spaces (`Application Support`). Always test templates with:

```typescript
// test-fixtures/test-values.yml
system_config:
  base_path: "/Users/test/Library/Application Support/conductor"

modules:
  test:
    build_dir: "/tmp/test module/build"
```

### Verify Terraform Syntax Ignored

Test that Terraform variables are not processed:

```hcl
# Template should preserve Terraform syntax
hostname = "${var.hostname}"        # NOT processed by Conductor
ip = "${local.ip_address}"          # NOT processed by Conductor

# Conductor variables should resolve
vmid = $self:vmid                   # Processed by Conductor
```

Expected output:
```hcl
# Generated main.tf
hostname = "${var.hostname}"        # Unchanged
ip = "${local.ip_address}"          # Unchanged
vmid = 2100                         # Resolved
```

---

## Parser Implementation

### Regular Expression

```typescript
const VARIABLE_PATTERN = /\$\{(self|system|system_secret|secret|capability):([a-zA-Z_][a-zA-Z0-9_.-]*)\}|\$(self|system|system_secret|secret|capability):([a-zA-Z_][a-zA-Z0-9_.-]*)/g;
```

**Pattern breakdown**:
- `\$\{(type):(path)\}` - Braced syntax
- `\$(type):(path)` - Simple syntax
- Colon (`:`) is **required** after type
- Path allows letters, numbers, underscores, dots, hyphens

### Safety Features

1. **Colon requirement**: Prevents matching Terraform variables
2. **Type whitelist**: Only matches known types (self, system, secret, capability, system_secret)
3. **Path validation**: Ensures valid identifier characters only

---

## Troubleshooting

### Variable Not Resolving

**Symptom**: Variable appears literally in output (e.g., `$self:vmid` instead of `2100`)

**Causes**:
1. Missing colon: `$selfvmid` instead of `$self:vmid`
2. Typo in type: `$slf:vmid` instead of `$self:vmid`
3. Variable not defined in configuration

**Fix**: Verify syntax and check configuration with `conductor module config get <module-id>`

### Concatenation Not Working

**Symptom**: `$self:diskG` instead of `20G`

**Cause**: Simple syntax stops at non-alphanumeric characters

**Fix**: Use braced syntax: `${self:disk}G`

### Terraform Variables Being Processed

**Symptom**: Terraform variables resolved too early or missing in output

**Cause**: Accidentally used colon instead of dot: `${var:hostname}` instead of `${var.hostname}`

**Fix**: Use dots for Terraform variables: `${var.hostname}`, `${local.ip}`

---

## Related Documents

- [TECHNICAL_DESIGN_MODULE_LIFECYCLE.md](TECHNICAL_DESIGN_MODULE_LIFECYCLE.md) - Variable resolution framework
- [archive/phase0_part4/TEMPLATE_SYNTAX_ENHANCEMENT.md](archive/phase0_part4/TEMPLATE_SYNTAX_ENHANCEMENT.md) - Implementation details
- [MODULE_DEVELOPMENT_GUIDE.md](MODULE_DEVELOPMENT_GUIDE.md) - Module authoring guide
- [CLAUDE.md](../CLAUDE.md) - Development guidelines (Path Conventions section)

---

## Version History

- **2026-03-09**: Initial version - Comprehensive syntax documentation
- **Status**: Complete and approved
