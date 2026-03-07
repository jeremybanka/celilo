# Future Ideas & Enhancements

This document captures ideas for future development that are out of scope for the current phase but worth tracking.

## VPS Provisioning with Terraform

**Status:** Future enhancement
**Current State:** dns-external plugin assumes VPS already exists and is accessible
**Desired State:** Fully automated VPS provisioning using Terraform

### Motivation
Currently, the dns-external plugin configures an existing VPS (e.g., on Digital Ocean). For a complete end-to-end automation story, we should provision the VPS itself.

### Implementation Approach

1. **Add Terraform support to dns-external plugin:**
   - Use Digital Ocean Terraform provider
   - Provision droplet with public IP
   - Configure firewall rules (allow SSH, DNS ports 53/53)
   - Set up SSH keys for access

2. **Required secrets:**
   - Digital Ocean API token (user-provided secret)
   - SSH public key for VPS access

3. **Terraform outputs:**
   - VPS public IP address
   - VPS hostname/FQDN

4. **Variable resolution:**
   - Ansible playbook uses Terraform output for VPS IP
   - Dynamic inventory generated from Terraform state

### Example Structure

```
plugins/dns-external/
├── manifest.yml
├── terraform/
│   ├── main.tf           # Provision DO droplet
│   ├── variables.tf      # DO API token, SSH key, etc.
│   └── outputs.tf        # Public IP, hostname
├── ansible/
│   └── playbook.yml      # Configure Knot DNS (uses TF output)
└── schema/
    ├── user_config.json  # Domain name, tunnel type
    └── secrets.json      # DO API token, SSH keys
```

### Benefits
- Zero manual setup required
- Reproducible infrastructure
- Easy to destroy and recreate
- Consistent with Conductor's IaC philosophy

### Challenges
- Requires cloud provider API credentials
- Cost implications (user pays for VPS)
- Different users may prefer different providers (DO, Linode, Vultr, AWS Lightsail)
- Need to handle existing VPS scenario (migration path)

### Multi-Provider Support (Future++)

Long-term, support multiple VPS providers:
- Digital Ocean (via terraform-provider-digitalocean)
- Linode (via terraform-provider-linode)
- Vultr (via terraform-provider-vultr)
- AWS Lightsail (via terraform-provider-aws)

User selects provider during configuration interview.

### Related Documents
- [TECHNICAL_DESIGN_PLUGIN_LIFECYCLE.md](./TECHNICAL_DESIGN_PLUGIN_LIFECYCLE.md) - Section 7 (Terraform execution)
- [PRODUCT_REQUIREMENTS.md](./PRODUCT_REQUIREMENTS.md) - UC-2 (plugin dependencies)

---

## Interactive Config Editor

**Status:** Phase 1 enhancement (after complex types)
**Priority:** Nice to have (UX improvement)

### Problem
Editing complex JSON structures via CLI is tedious for large configurations. Users must:
1. Create a JSON file manually
2. Validate JSON syntax themselves
3. Run `conductor plugin config set <id> <key> @file.json`
4. If there's an error, edit the file and repeat

This workflow is functional but not optimal for iterative editing.

### Solution

Add an interactive edit mode similar to `kubectl edit`:

```bash
conductor plugin config edit dns-external zone_records
# Opens $EDITOR with current JSON
# Validates on save
# Shows diff before applying
# Prompts for confirmation
```

### User Experience

```bash
$ conductor plugin config edit dns-external zone_records

# Opens editor (e.g., vim, nano, vscode) with:
# [
#   {"name": "www", "type": "A", "value": "203.0.113.10"},
#   {"name": "mail", "type": "A", "value": "192.0.2.20"}
# ]

# User edits, saves, and quits editor

✓ JSON is valid
✓ Schema validation passed

Changes to apply:
  + Added: zone_records[2] = {"name": "@", "type": "MX", ...}
  ~ Modified: zone_records[0].value: "203.0.113.10" → "71.36.99.100"

Apply changes? [y/N]: y

✓ Configuration updated
```

### Implementation Details

1. **Detect editor:**
   ```typescript
   const editor = process.env.VISUAL || process.env.EDITOR || 'vi';
   ```

2. **Create temp file with current value:**
   ```typescript
   const tempFile = `/tmp/conductor-edit-${pluginId}-${key}-${Date.now()}.json`;
   const currentValue = await getPluginConfig(pluginId, key);
   await writeFile(tempFile, JSON.stringify(currentValue, null, 2));
   ```

3. **Open editor and wait:**
   ```typescript
   const child = spawn(editor, [tempFile], { stdio: 'inherit' });
   await new Promise((resolve) => child.on('exit', resolve));
   ```

4. **Validate and show diff:**
   ```typescript
   const newContent = await readFile(tempFile, 'utf-8');
   const newValue = JSON.parse(newContent);  // Validate JSON
   await validateAgainstSchema(pluginId, key, newValue);  // Schema validation

   const diff = generateDiff(currentValue, newValue);
   console.log(diff);
   ```

5. **Prompt for confirmation:**
   ```typescript
   const confirmed = await prompt('Apply changes? [y/N]: ');
   if (confirmed === 'y') {
     await setPluginConfig(pluginId, key, newValue);
   }
   ```

### Benefits
- **Natural workflow** - Developers are used to editor-based config
- **Syntax highlighting** - User's editor provides JSON highlighting
- **Multi-line editing** - Easy to add/remove multiple records
- **Immediate feedback** - Validation happens before applying
- **Safer** - Shows diff and prompts for confirmation

### Challenges
- **Cross-platform** - Must work on Linux, macOS, Windows
- **Headless environments** - Needs fallback for systems without GUI editor
- **Temp file cleanup** - Must clean up temp files on error/interrupt
- **Concurrent edits** - Lock mechanism to prevent simultaneous edits

### Alternative: Web-Based Editor

For users without terminal editor preference:

```bash
conductor plugin config edit-web dns-external zone_records
# Opens http://localhost:8080/edit/dns-external/zone_records in browser
# Monaco editor (VSCode editor) with JSON syntax highlighting
# Real-time validation
# Save button applies changes
```

This provides an even better UX but requires more implementation effort.

### Priority Rationale

This is a **nice-to-have** enhancement, not critical for Phase 0:
- File-based input (`@file`) is sufficient for initial implementation
- Most users will create zone record files once and rarely edit
- Can be added later without breaking changes
- Focus should be on core functionality first

### Related Documents
- [TECHNICAL_DESIGN_COMPLEX_VARIABLES.md](./TECHNICAL_DESIGN_COMPLEX_VARIABLES.md) - CLI syntax design

---

## Other Future Ideas

### Plugin Marketplace
- Public plugin registry with search/discovery
- Plugin ratings and reviews
- Digital signatures from trusted authors
- Automated security scanning

### Advanced Capability System
- Capability versioning with compatibility checks
- Multiple providers for same capability (user selects at runtime)
- Capability health monitoring and automatic failover

### Plugin Updates & Rollback
- In-place plugin updates
- Automatic rollback on failure
- Blue/green deployment for plugins
- Canary deployments with gradual rollout

### Enhanced UI
- Visual plugin dependency graph
- Real-time deployment logs with syntax highlighting
- Interactive troubleshooting wizard
- Plugin configuration import/export

### Multi-Node Support
- Distribute plugins across multiple Proxmox nodes
- Load balancing and high availability
- Automatic failover for critical services
- Geographic distribution for low latency
