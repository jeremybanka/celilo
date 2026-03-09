# Phase 0: Implementation Plan

## Overview

Phase 0 builds the minimal viable Conductor core by iteratively implementing plugins that match our existing reference implementation in `reference_implementation/`. This approach gives us:

1. **Known-good targets** - Real working Ansible/Terraform code
2. **Clear validation** - Generated code should match reference implementation
3. **Incremental progress** - One plugin at a time, simplest first
4. **Real-world testing** - Each plugin represents actual working infrastructure

## Success Criteria

Phase 0 is complete when we can:
1. Import a plugin from a local directory
2. Provide configuration via CLI
3. Generate Terraform and Ansible files
4. Deploy the generated code and have it match the behavior of the reference implementation
5. Have 5 working plugins demonstrating key patterns

## Timeline

Estimated: 7-8 weeks for foundation + 5 plugins

- Weeks 1-2: Core Conductor infrastructure
- Weeks 2-3: Homebridge plugin
- Weeks 3-4: DNS External plugin
- Weeks 4-5: Caddy plugin
- Weeks 5-6: DNS Internal plugin
- Weeks 6-7: Firewall plugin
- Week 8: Integration testing and documentation

## Part 1: Minimal Viable Conductor Core (Weeks 1-2)

### Goal
Build just enough Conductor infrastructure to import, validate, and generate a single plugin's code.

### What We Build

**1. Database Layer**
- SQLite schema with Drizzle ORM
- Tables: `plugins`, `plugin_configs`, `capabilities`, `secrets`
- Schema versioning/migrations

**2. Plugin Import**
- CLI command: `conductor plugin import ./plugins/homebridge`
- Read manifest.yml
- Validate manifest schema (Zod)
- Copy plugin files to `/data/plugins/<plugin_id>/`
- Insert into database

**3. Manifest Validation**
- Parse YAML
- Validate against manifest schema
- Check required fields
- Validate capability references (defer dependency checks for now)

**4. Variable Resolution System**
- Implement template variable parser
- Support variable types:
  - `$self:` - From plugin config or Terraform outputs
  - `$system:` - Hardcoded for now (mgmt server IP, domain)
  - `$secret:` - From secrets table (encrypted with master key)
  - `$capability:` - From other plugins' registered capabilities
- Resolve variables in Terraform and Ansible templates

**5. Template Generation**
- CLI command: `conductor plugin generate <plugin_id>`
- Load plugin templates from `/data/plugins/<plugin_id>/terraform/`, `/ansible/`
- Resolve all variables
- Write rendered output to `/data/plugins/<plugin_id>/generated/`

**6. CLI Interface**
- `conductor plugin import <path>` - Import plugin
- `conductor plugin list` - Show imported plugins
- `conductor plugin config set <plugin_id> <key> <value>` - Set config
- `conductor plugin generate <plugin_id>` - Generate templates
- `conductor plugin show <plugin_id>` - Show plugin details

**7. Basic Secret Management**
- Generate master key on first run (`/etc/conductor/master.key`)
- Encrypt/decrypt secrets with AES-256-GCM
- CLI: `conductor secret set <plugin_id> <name> <value>`

### What We DON'T Build Yet

- ❌ Web UI
- ❌ Plugin API services
- ❌ Capability function calls (POST /api/functions/...)
- ❌ State machine (manual steps for now)
- ❌ Authentication
- ❌ Health checks
- ❌ Actual deployment automation (manual Terraform/Ansible for now)
- ❌ Plugin build scripts
- ❌ Lifecycle hooks

### Deliverables

```
conductor/
├── backend/
│   ├── src/
│   │   ├── db/
│   │   │   ├── schema.ts          # Drizzle schema
│   │   │   └── migrate.ts         # Migration runner
│   │   ├── plugin/
│   │   │   ├── import.ts          # Plugin import logic
│   │   │   ├── validate.ts        # Manifest validation
│   │   │   └── generate.ts        # Template generation
│   │   ├── variables/
│   │   │   └── resolver.ts        # Variable resolution
│   │   ├── secrets/
│   │   │   └── encryption.ts      # Secret encryption
│   │   └── cli.ts                 # CLI commands
│   └── package.json
├── plugins/                        # (empty for now)
└── reference_implementation/       # Existing Ansible/Terraform
```

### Validation

- Unit tests for variable resolution
- Unit tests for manifest validation
- Integration test: Import a minimal test plugin, generate templates
- Manual testing via CLI

## Part 2: First Plugin - Homebridge (Weeks 2-3)

### Why Homebridge First?

✅ **Simplest possible plugin:**
- No capability dependencies
- No capability provided
- Self-contained (single LXC container)
- Minimal secrets (just basic config)
- No cross-plugin communication
- Known working reference implementation

### Process

**Step 1: Create Plugin Structure**
```
plugins/homebridge/
├── manifest.yml
├── terraform/
│   ├── main.tf.tpl
│   ├── variables.tf.tpl
│   └── outputs.tf.tpl
└── ansible/
    ├── playbook.yml.tpl
    └── roles/
        └── homebridge/
            ├── tasks/main.yml.tpl
            └── templates/config.json.j2
```

**Step 2: Write manifest.yml**
```yaml
id: homebridge
name: Homebridge
version: 1.0.0
description: HomeKit bridge for smart home devices

requires:
  capabilities: []  # No dependencies!

provides:
  capabilities: []  # Doesn't provide capabilities

variables:
  declares:
    - name: container_ip
      type: string
      required: true
      description: IP address for Homebridge container
      source: user
    - name: homebridge_pin
      type: string
      required: true
      description: HomeKit PIN code
      source: user

resources:
  terraform:
    - main.tf.tpl
    - variables.tf.tpl
    - outputs.tf.tpl
  ansible:
    - playbook.yml.tpl
```

**Step 3: Convert Reference Implementation to Templates**

Take existing code from `reference_implementation/ansible/homebridge.yml` and convert to templates:

```yaml
# plugins/homebridge/ansible/playbook.yml.tpl
---
- name: Deploy Homebridge
  hosts: proxmox
  tasks:
    - name: Create LXC container
      community.general.proxmox:
        node: "{{ proxmox_node }}"
        vmid: "$self:container_id"
        hostname: homebridge
        ostemplate: ubuntu-22.04
        netif: '{"net0":"name=eth0,ip=$self:container_ip/24,bridge=vmbr0"}'
        cores: 2
        memory: 2048
```

**Step 4: Import and Generate**
```bash
conductor plugin import ./plugins/homebridge
conductor plugin config set homebridge container_ip 192.168.0.50
conductor plugin config set homebridge homebridge_pin 031-45-154
conductor plugin generate homebridge
```

**Step 5: Compare Output**
```bash
# Generated files are in /data/plugins/homebridge/generated/
diff -r /data/plugins/homebridge/generated/ansible/ \
        reference_implementation/ansible/homebridge/
```

**Step 6: Iterate Until Match**

Define "match criteria":
- ✅ Ansible playbook structure matches
- ✅ Terraform resources are equivalent (variable names can differ)
- ✅ Configuration values are correctly substituted
- ✅ No syntax errors in generated code

**Step 7: Manual Deployment Test**
```bash
# Deploy using generated code
cd /data/plugins/homebridge/generated/terraform
terraform init
terraform apply

cd /data/plugins/homebridge/generated/ansible
ansible-playbook playbook.yml
```

Verify homebridge works exactly like reference implementation.

### Deliverables

- ✅ Working `plugins/homebridge/` directory
- ✅ Generated Terraform/Ansible matches reference implementation
- ✅ Homebridge deploys and functions correctly
- ✅ Documentation of any differences and why they're acceptable

## Part 3: Second Plugin - DNS External (Weeks 3-4)

### Why DNS External Second?

✅ **Introduces new patterns:**
- Provides a capability: `dns_external`
- Has secrets (TSIG keys)
- Tests secret management
- Tests capability registration
- Still no capability dependencies

### New Conductor Features Needed

**1. Capability Registration**
After plugin generates successfully:
```bash
conductor plugin register-capability dns-external dns_external \
  --data nameserver=ns1.example.com \
  --data zone=example.com
```

Stores in `capabilities` table:
```sql
INSERT INTO capabilities (plugin_id, capability_name, data)
VALUES ('dns-external', 'dns_external', '{"nameserver": "ns1.example.com", ...}');
```

**2. Secret Management (already built in Part 1)**
```bash
conductor secret set dns-external tsig_key "base64encodedkey"
```

Template uses:
```yaml
# ansible template
tsig_key: "$secret:tsig_key"
```

### Process

**Step 1: Create Plugin**
```yaml
# plugins/dns-external/manifest.yml
id: dns-external
name: DNS External (Knot)
version: 1.0.0

requires:
  capabilities: []

provides:
  capabilities:
    - name: dns_external
      version: 1.0.0
      data:
        nameserver: "$self:container_ip"
        zone: "$self:zone"
        api_endpoint: "http://$self:container_ip:8053"

variables:
  declares:
    - name: zone
      type: string
      required: true
      source: user
    - name: container_ip
      type: string
      required: true
      source: user
```

**Step 2: Convert Reference Implementation**

Take code from `reference_implementation/ansible/dns.yml` and `reference_implementation/terraform/dns-external/`

**Step 3: Import, Configure, Generate**
```bash
conductor plugin import ./plugins/dns-external
conductor plugin config set dns-external zone example.com
conductor plugin config set dns-external container_ip 10.0.10.10
conductor secret set dns-external tsig_key "$(cat tsig.key)"
conductor plugin generate dns-external
conductor plugin register-capability dns-external dns_external
```

**Step 4: Compare and Deploy**

Same diff/compare/iterate process as homebridge.

### Deliverables

- ✅ Working `plugins/dns-external/`
- ✅ Capability registration system working
- ✅ Secrets correctly encrypted and substituted
- ✅ Generated code matches reference implementation
- ✅ DNS server deploys and functions correctly

## Part 4: Third Plugin - Public Web (Caddy) (Weeks 4-5)

**Status:** ✅ **COMPLETE** (with significant scope changes - see [Retrospective](POST_PHASE0_P4_RETROSPECTIVE.md))

**Original Plan**: Implement zero-configuration with well-known capabilities, IPAM, zone-based networking
**Actual Implementation**: Foundational improvements and working Caddy plugin with build system

### What Was Actually Built in Part 4

✅ **Template System Improvements:**
- Braced variable syntax for concatenation (`${self:disk}G`)
- Colon-based differentiation from Terraform syntax
- Support for both simple (`$self:var`) and braced (`${self:var}`) forms

✅ **Command Clarity:**
- Split `conductor plugin build` into `conductor package` (create .netapp) and `conductor plugin build` (execute build scripts)
- Clear semantic distinction between packaging and building

✅ **Naming Standardization:**
- Kebab-case for all user-facing identifiers (plugins, hostnames, packages)
- DNS RFC-compliant validation
- Ecosystem alignment (npm, Docker, Kubernetes)

✅ **Testing Strategy:**
- Two-tier integration tests (fast 15s, slow 3-5min with build)
- Comprehensive test coverage (494 unit tests)
- Path handling improvements

✅ **Working Caddy Plugin:**
- Nix + Ansible build system
- Custom binary compilation with xcaddy
- ACME DNS-01 challenge configuration
- Manual configuration (zero-config deferred to Phase 1)

### Why Caddy Third (Original Rationale - Still Valid)

✅ **Introduces capability consumption:**
- Requires `dns_external` capability (implemented)
- Tests `$capability:` variable resolution (implemented)
- Tests cross-plugin data flow (implemented)
- Build system integration (implemented)

### New Conductor Features Needed

**1. Capability Dependency Resolution**

When validating manifest:
```yaml
# plugins/caddy/manifest.yml
requires:
  capabilities:
    - name: dns_external
      version: "^1.0.0"
```

Conductor must:
- Check that a plugin provides `dns_external`
- Verify version compatibility
- Make capability data available for variable resolution

**2. Cross-Plugin Variable Resolution**

Template uses:
```yaml
# Ansible template
dns_server: "$capability:dns_external.nameserver"
dns_zone: "$capability:dns_external.zone"
```

Conductor must:
- Look up which plugin provides `dns_external` (dns-external plugin)
- Fetch capability data from `capabilities` table
- Substitute values

### Process

**Step 1: Create Plugin**
```yaml
# plugins/caddy/manifest.yml
id: caddy
name: Caddy Web Server
version: 1.0.0

requires:
  capabilities:
    - name: dns_external
      version: "^1.0.0"

provides:
  capabilities:
    - name: web
      version: 1.0.0
      data:
        reverse_proxy_host: "$self:container_ip"

variables:
  declares:
    - name: container_ip
      type: string
      required: true
      source: user

  uses:
    - name: dns_nameserver
      source: capability
      from: dns_external.nameserver
    - name: dns_zone
      source: capability
      from: dns_external.zone
```

**Step 2: Convert Reference Implementation**

From `reference_implementation/ansible/web-server.yml`

**Step 3: Import, Configure, Generate**
```bash
conductor plugin import ./plugins/caddy
conductor plugin config set caddy container_ip 10.0.20.10
conductor plugin generate caddy  # Auto-resolves dns_external capability
```

**Step 4: Verify Cross-Plugin Resolution**

Check that generated Ansible includes:
```yaml
dns_server: 10.0.10.10  # From dns-external plugin!
dns_zone: example.com
```

### Deliverables

- ✅ Working `plugins/caddy/`
- ✅ Capability dependency checking works
- ✅ Cross-plugin variable resolution works
- ✅ Generated code matches reference implementation
- ✅ Caddy deploys and can update DNS via dns-external

## Part 5: Fourth Plugin - DNS Internal (Weeks 5-6)

### Why DNS Internal Fourth?

✅ **Demonstrates capability flexibility:**
- Provides similar capability to dns-external (dns resolver)
- Tests that multiple plugins can provide similar but distinct capabilities
- Simpler than more complex plugins (Authentik, Firewall)
- Builds on proven patterns from dns-external

### Process

**Step 1: Create Plugin**
```yaml
# plugins/dns-internal/manifest.yml
id: dns-internal
name: DNS Internal (Unbound)
version: 1.0.0

requires:
  capabilities:
    - name: dns_external
      version: "^1.0.0"  # Forward external queries

provides:
  capabilities:
    - name: dns_resolver
      version: 1.0.0
      data:
        resolver_ip: "$self:container_ip"
        port: 53

variables:
  declares:
    - name: container_ip
      type: string
      required: true
      source: user
    - name: forward_zones
      type: array
      required: false
      source: user

  uses:
    - name: external_dns
      source: capability
      from: dns_external.nameserver
```

**Step 2-4: Same Process**
- Convert reference implementation from `reference_implementation/ansible/dns.yml` (internal DNS parts)
- Import, configure, generate
- Compare and validate

### Deliverables

- ✅ Working `plugins/dns-internal/`
- ✅ Proves multiple similar capability providers work
- ✅ Generated code matches reference implementation
- ✅ Unbound deploys and resolves DNS correctly

## Part 6: Fifth Plugin - Firewall (Weeks 6-7)

### Why Firewall Fifth?

✅ **Critical infrastructure component:**
- Tests network configuration capabilities
- More complex iptables rule generation
- Tests multi-VLAN configuration
- Essential for realistic home lab deployment

### New Patterns

**1. Complex Template Logic**

Firewall rules require iterating over VLANs and generating many rules:
```yaml
# ansible template
{% for vlan in vlans %}
- name: Allow {{ vlan.name }} to internet
  iptables:
    chain: FORWARD
    source: "{{ vlan.cidr }}"
    jump: ACCEPT
{% endfor %}
```

**2. System-Wide Configuration**

Firewall needs to know about all VLANs:
```yaml
variables:
  uses:
    - name: vlans
      source: system
      from: network.vlans
```

### Process

**Step 1: Create Plugin**
```yaml
# plugins/firewall/manifest.yml
id: firewall
name: Firewall (iptables)
version: 1.0.0

requires:
  capabilities: []

provides:
  capabilities:
    - name: firewall
      version: 1.0.0
      data:
        enabled: true
        default_policy: ACCEPT  # Phase 0 - permissive

variables:
  declares:
    - name: wan_interface
      type: string
      required: true
      source: user
    - name: lan_interface
      type: string
      required: true
      source: user

  uses:
    - name: vlans
      source: system
      from: network.vlans
```

**Step 2: Convert Reference Implementation**

From `reference_implementation/ansible/firewall.yml` and `roles/firewall/`

Key complexity: `iptables-rules.v4.j2` template with many rules.

**Step 3: Import, Configure, Generate**
```bash
conductor plugin import ./plugins/firewall
conductor plugin config set firewall wan_interface eno1
conductor plugin config set firewall lan_interface vmbr0
conductor plugin generate firewall
```

**Step 4: Validate Complex Template**

Firewall requires special validation:
- Generated iptables rules parse correctly
- Rule order matches reference (critical for security)
- All expected chains present
- NAT rules correct

**Step 5: Deploy and Test**

Extra testing needed:
- Verify routing between VLANs
- Test internet access from each VLAN
- Verify management server can reach all VLANs
- Confirm no unintended access blocked

### Deliverables

- ✅ Working `plugins/firewall/`
- ✅ Complex iptables rules generate correctly
- ✅ Multi-VLAN configuration handled
- ✅ Firewall deploys and routes traffic correctly
- ✅ Generated rules match reference implementation semantically

## Validation Strategy

### Automated Comparison Tool

Create `scripts/compare-plugin.sh`:
```bash
#!/bin/bash
# Compare generated plugin code with reference implementation

PLUGIN_ID=$1
GENERATED_DIR="/data/plugins/$PLUGIN_ID/generated"
REFERENCE_DIR="reference_implementation/$PLUGIN_ID"

# Compare Terraform
echo "Comparing Terraform..."
terraform fmt $GENERATED_DIR/terraform
terraform fmt $REFERENCE_DIR/terraform
diff -u $REFERENCE_DIR/terraform $GENERATED_DIR/terraform

# Compare Ansible
echo "Comparing Ansible..."
diff -u $REFERENCE_DIR/ansible $GENERATED_DIR/ansible

# Semantic checks
echo "Running semantic checks..."
cd $GENERATED_DIR/terraform && terraform validate
cd $GENERATED_DIR/ansible && ansible-playbook --syntax-check playbook.yml
```

### Manual Validation Checklist

For each plugin:
- [ ] Plugin imports without errors
- [ ] All variables resolve correctly
- [ ] Secrets are encrypted in database
- [ ] Generated Terraform validates (`terraform validate`)
- [ ] Generated Ansible validates (`ansible-playbook --syntax-check`)
- [ ] Generated code structurally matches reference (allowing for variable name differences)
- [ ] Manual deployment succeeds
- [ ] Deployed service functions identically to reference implementation
- [ ] Service can be destroyed and recreated

## Risks and Mitigations

### Risk: Generated Code Doesn't Match Exactly

**Mitigation:**
- Define "match" loosely: semantically equivalent, not byte-for-byte identical
- Allow for variable name differences
- Focus on: resource types, configuration values, service behavior

### Risk: Reference Implementation Has Bugs

**Mitigation:**
- Use working system as ground truth for behavior, not necessarily code structure
- Document intentional differences from reference

### Risk: Variable Resolution Too Complex

**Mitigation:**
- Start with simple plugins (homebridge) that only use `$self:` variables
- Add complexity incrementally
- Build comprehensive unit tests for resolver

### Risk: Template System Insufficient

**Mitigation:**
- Keep templates simple (basic variable substitution)
- Don't try to be a full templating engine
- Complex logic stays in Ansible/Terraform, not Conductor templates

## Success Metrics

Phase 0 is successful when:

1. **✅ 5 plugins working**
   - Homebridge (no dependencies)
   - DNS External (provides capability)
   - Caddy (consumes capability)
   - DNS Internal (second provider of similar capability)
   - Firewall (complex templates, multi-VLAN configuration)

2. **✅ Core workflows functional**
   - Import plugin
   - Configure plugin
   - Generate templates
   - Templates match reference implementation
   - Manual deployment succeeds

3. **✅ Key systems proven**
   - Plugin manifest schema
   - Variable resolution
   - Capability registration and resolution
   - Secret encryption
   - Database schema

4. **✅ Documentation complete**
   - Plugin development guide updated with real examples
   - CLI usage documented
   - Comparison methodology documented

## Plugin Progression Summary

| Order | Plugin | Weeks | Why This Order | New Pattern Introduced |
|-------|--------|-------|---------------|------------------------|
| 1 | Homebridge | 2-3 | Simplest - no dependencies, no capabilities | Basic import/generate workflow |
| 2 | DNS External | 3-4 | First capability provider | Capability provider, secret management |
| 3 | Caddy | 4-5 | First capability consumer | Capability consumer, cross-plugin variables |
| 4 | DNS Internal | 5-6 | Second provider of similar capability | Multiple capability providers |
| 5 | Firewall | 6-7 | Complex rules and multi-VLAN config | Complex templates, system-wide config |

## Next Steps After Phase 0

Phase 1 will add:
- Web UI (basic plugin list, import, configure)
- State machine (automated deployment)
- Plugin API services (first capability function)
- Health checks
- Remaining plugins (authentik, vpn, email, chat)

But that's for Phase 1. Phase 0 stays focused on proving the core plugin system works.
