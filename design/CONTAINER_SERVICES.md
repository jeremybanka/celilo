# Technical Design: Container Services and Machine Pool

**Created:** 2026-03-17
**Status:** 🚧 Draft

## Related Documents
- [MACHINES_AND_HARDWARE.md](./MACHINES_AND_HARDWARE.md) - Original conceptual thinking
- [NETWORK_ZONES.md](./NETWORK_ZONES.md) - Zone definitions and security boundaries
- [SYSTEM_INIT_COMMAND.md](./SYSTEM_INIT_COMMAND.md) - System initialization design
- [TECHNICAL_DESIGN_PLUGIN_LIFECYCLE.md](./TECHNICAL_DESIGN_PLUGIN_LIFECYCLE.md) - Plugin lifecycle and resource management

## Document Purpose

This document defines the technical design for **container services** and **machine pools**, making Conductor infrastructure-agnostic and removing the hardcoded Proxmox assumption. This change enables:

1. **Infrastructure flexibility** - Support multiple container services (Proxmox, Digital Ocean, others)
2. **Bring-your-own-hardware** - Add pre-existing machines (Raspberry Pi, VPS, etc.) to a pool
3. **Gradual adoption** - Start with container services, add machine pool as fallback
4. **Multi-cloud deployment** - Mix internal (Proxmox) and external (Digital Ocean) infrastructure

**Default network policy:** Prefer container services over machine pool (containers are easier to provision, maintain, and typically more cost-effective). Machine pool serves as fallback when no container service is available. Future network policies may override this behavior (see FUTURE_IDEAS.md).

## Problem Statement

### Current Architecture (Phase 0)

Conductor assumes Proxmox is available during `conductor system init`:

```yaml
# Hardcoded in system init
proxmox:
  api_url: "https://proxmox.local:8006/api2/json"
  default_target_node: "pve"
  lxc_template: "local:vztmpl/ubuntu-22.04-standard_22.04-1_amd64.tar.zst"
  root_password: "encrypted-secret"
```

**Problems:**
1. Users without Proxmox cannot use Conductor
2. Digital Ocean VPS for `dns-external` is assumed but not configured
3. No way to use pre-existing hardware (Raspberry Pi, manual VPS setup)
4. Cannot mix infrastructure types (internal Proxmox + external DO)
5. System init includes infrastructure config that may not be relevant

### Desired Architecture (Phase 1+)

**Container services** are optional and explicitly configured:
```bash
conductor service add proxmox
conductor service add digital-ocean
```

**Machine pool** accepts pre-existing hardware:
```bash
conductor machine add \
  --hostname rpi4 \
  --zone internal \
  --ip 192.168.1.100 \
  --cpu 4 \
  --memory 4096 \
  --disk 128
```

**Plugin generation** uses available infrastructure:
- Check container services first (preferred - easier to provision and maintain)
- Fall back to machine pool if no container service available
- Fail with clear error if no suitable infrastructure exists

## Core Concepts

### Container Service

**Definition:** A system that provisions new containers/VMs on demand via API.

**Properties:**
- `id` (string) - Primary key (auto-generated UUID)
- `name` (string) - Human-readable name (e.g., "Proxmox Home Lab")
- `provider_name` (enum) - Provider type (`proxmox`, `digitalocean`, `aws`, `gcp`, `azure`)
- `zones` (array) - Network zones this service can provision to
- `api_credentials` (encrypted) - API URL, keys, tokens
- `provider_config` (JSON) - Provider-specific settings
- `created_at` (Date) - Creation timestamp
- `updated_at` (Date) - Last update timestamp

**Note:** Future service types (e.g., `mailjet` for email, network services) will use separate tables with their own schemas.

**Examples:**

```yaml
# Proxmox (internal zones)
id: "550e8400-e29b-41d4-a716-446655440000"
name: "Proxmox Home Lab"
provider_name: proxmox
zones: [internal, dmz, app, secure]
api_credentials:
  api_url: "https://proxmox.local:8006/api2/json"
  api_token_id: "root@pam!conductor"
  api_token_secret: "encrypted-secret"
provider_config:
  default_target_node: "pve"
  lxc_template: "local:vztmpl/ubuntu-22.04-standard_22.04-1_amd64.tar.zst"
  storage: "local-lvm"

# Digital Ocean (external zone)
id: "660e8400-e29b-41d4-a716-446655440001"
name: "Digital Ocean NYC3"
provider_name: digitalocean
zones: [external]
api_credentials:
  api_token: "encrypted-secret"
provider_config:
  region: "nyc3"
  default_image: "ubuntu-22-04-x64"
  size_mappings:
    # Map plugin CPU/memory requirements to DO droplet sizes
    # Format: "cpu-memory" -> "droplet-size"
    "1-1024": "s-1vcpu-1gb"
    "1-2048": "s-1vcpu-2gb"
    "2-2048": "s-2vcpu-2gb"
    "2-4096": "s-2vcpu-4gb"
```

### Machine Pool

**Definition:** Pre-existing machines (physical or virtual) that users have set up independently and added to Conductor for hosting plugins.

**Properties:**
- `id` (string) - Primary key (auto-generated UUID)
- `hostname` (string) - Machine hostname (auto-detected)
- `zone` (NetworkZone) - Network zone assignment (auto-detected from IP)
- `ip_address` (string) - Static IP address
- `ssh_user` (string) - SSH username (default: `root`)
- `ssh_key_encrypted` (string) - Encrypted SSH private key (stored in database)
- `hardware` (object) - Hardware specifications (auto-detected)
  - `cpu_cores` (number) - Number of CPU cores
  - `memory_mb` (number) - Memory in MB
  - `disk_gb` (number) - Disk space in GB
- `assigned_plugin_ids` (array) - List of plugin IDs using this machine (supports multiple plugins per machine)
- `created_at` (Date) - Creation timestamp
- `updated_at` (Date) - Last update timestamp

**Example:**

```yaml
# Raspberry Pi 4 in internal zone
id: "770e8400-e29b-41d4-a716-446655440002"
hostname: rpi4-lr
zone: internal
ip_address: 192.168.1.100
ssh_user: ubuntu
ssh_key_encrypted: "encrypted-base64-encoded-private-key"
hardware:
  cpu_cores: 4
  memory_mb: 4096
  disk_gb: 128
assigned_plugin_ids: []  # Available

# Manually created Digital Ocean VPS
id: "880e8400-e29b-41d4-a716-446655440003"
hostname: dns-ext
zone: external
ip_address: 167.99.123.45
ssh_user: root
ssh_key_encrypted: "encrypted-base64-encoded-private-key"
hardware:
  cpu_cores: 1
  memory_mb: 1024
  disk_gb: 25
assigned_plugin_ids: ["dns-external"]  # In use
```

**Note on SSH keys:** SSH private keys are stored encrypted in the database (`ssh_key_encrypted` field). The `ssh_key_path` field is used only for the temporary Ansible inventory generation. When Ansible runs, Conductor:
1. Decrypts the key from database
2. Writes it temporarily to `$CONDUCTOR_DIR/tmp/ansible-keys/machine-{id}.key`
3. References this path in the Ansible inventory
4. Deletes the temporary key file after Ansible execution

This approach keeps keys secure (encrypted at rest) while allowing Ansible to use them (temporary filesystem access).

### Machine (Plugin Resource)

**Definition:** The infrastructure target where a plugin will be deployed. Can be either a machine from the pool or a container provisioned by a service.

**Manifest change (Breaking):**
```yaml
# OLD (Phase 0)
resources:
  vm:
    cpu: 2
    memory: 2048
    disk: 20
    storage: local-lvm  # Proxmox-specific
    zone: dmz

# NEW (Phase 1+)
resources:
  machine:
    cpu: 2
    memory: 2048
    disk: 20
    storage: local-lvm  # OPTIONAL - only for container services that need it
    zone: dmz
```

**Breaking change:** All existing plugins must update `vm` → `machine` in manifest.


## System Architecture

### Database Schema

**New tables:**

```typescript
// Container services registry
interface ContainerService {
  id: string;                          // Primary key (UUID)
  name: string;                        // Human-readable name
  provider_name: 'proxmox' | 'digitalocean' | 'aws' | 'gcp' | 'azure';
  zones: NetworkZone[];                // JSON array
  api_credentials_encrypted: string;   // Encrypted JSON blob
  provider_config: object;             // JSON - provider-specific settings
  created_at: Date;
  updated_at: Date;
}

// Machine pool
interface Machine {
  id: string;                          // Primary key (UUID)
  hostname: string;                    // Machine hostname
  zone: NetworkZone;                   // Network zone
  ip_address: string;                  // Static IP
  ssh_user: string;                    // SSH username
  ssh_key_encrypted: string;           // Encrypted SSH private key (stored in database)
  hardware: {
    cpu_cores: number;
    memory_mb: number;
    disk_gb: number;
  };
  assigned_plugin_ids: string[];       // Array of plugin IDs (supports multiple plugins per machine)
  created_at: Date;
  updated_at: Date;
}

// Note: ssh_key_path is used only for temporary Ansible inventory generation
// Keys are stored encrypted in database, written temporarily to filesystem for Ansible, then deleted


// Track which infrastructure is used for each plugin
interface PluginInfrastructure {
  id: string;                          // Primary key
  plugin_id: string;                   // Foreign key to plugins table
  infrastructure_type: 'machine' | 'container_service';
  machine_id: string | null;           // Foreign key to machines table
  service_id: string | null;           // Foreign key to container_services table
  container_metadata: object | null;   // JSON - VMID, droplet ID, etc.
  created_at: Date;
}
```

**Schema migration strategy:**
- Phase 1: Add new tables, keep existing `system_config` Proxmox settings
- Phase 2: Migrate Proxmox config to `container_services` table
- Phase 3: Remove Proxmox fields from `system_config`

### Infrastructure Selection Algorithm

When `conductor plugin generate <plugin-id>` is executed:

```typescript
function selectInfrastructure(plugin: Plugin): Infrastructure {
  const zone = plugin.manifest.resources.machine.zone;
  const requirements = plugin.manifest.resources.machine;

  // 1. Check container services first (preferred - easier to provision and maintain)
  const availableServices = getContainerServices({
    zones: [zone],
  });

  if (availableServices.length > 0) {
    // Use first available service (in future: load balancing, cost optimization)
    const service = availableServices[0];
    return {
      type: 'container_service',
      service_id: service.id,
    };
  }

  // 2. Fall back to machine pool
  const availableMachines = getMachines({ zone });

  // Filter machines with sufficient capacity
  const machinesWithCapacity = availableMachines.filter(m => {
    // Calculate already-allocated resources
    const allocatedResources = getPluginResourcesOnMachine(m.id);
    const remainingCpu = m.hardware.cpu_cores - allocatedResources.cpu;
    const remainingMemory = m.hardware.memory_mb - allocatedResources.memory;
    const remainingDisk = m.hardware.disk_gb - allocatedResources.disk;

    // Check if machine has enough resources for this plugin
    return (
      remainingCpu >= requirements.cpu &&
      remainingMemory >= requirements.memory &&
      remainingDisk >= requirements.disk
    );
  });

  if (machinesWithCapacity.length > 0) {
    const machine = machinesWithCapacity[0];
    return {
      type: 'machine',
      machine_id: machine.id,
    };
  }

  // 3. No infrastructure available
  throw new Error(
    `No infrastructure available for zone '${zone}'. ` +
    `Configure a container service with 'conductor service add' or ` +
    `add a machine with 'conductor machine add'.`
  );
}
```

**Selection priority (default network policy):**
1. **Container services** - Preferred (easier to provision, maintain, and typically more cost-effective)
2. **Machine pool** - Fallback when no container service configured
3. **Fail explicitly** - Clear error message guiding user to add infrastructure

**Future enhancements:**
- Network policies to override default behavior (prefer machines, cost optimization, etc.)
- Load balancing across multiple services
- Resource tracking to prevent over-allocation
- User-specified preferences per zone or plugin

## CLI Commands

### `conductor service add <service-type>`

Configure a container service. Interactive prompts based on service type.

**Example: Proxmox**

```bash
conductor service add proxmox

╔═══════════════════════════════════════════════╗
║  Add Proxmox Container Service                ║
╚═══════════════════════════════════════════════╝

? Human-readable name: (Proxmox Home Lab)
? Zones this service can provision to: (Use space to select)
  ◉ internal
  ◉ dmz
  ◉ app
  ◉ secure
  ◯ external

Proxmox Configuration
─────────────────────
? Proxmox API URL: (https://proxmox.local:8006/api2/json)
? API Token ID: (root@pam!conductor)
? API Token Secret: ••••••••••••••••••••••••••••••••
? Default target node: (pve)
? LXC template: (local:vztmpl/ubuntu-22.04-standard_22.04-1_amd64.tar.zst)
? Default storage: (local-lvm)

Testing connection...
✓ Connected to Proxmox (API version 7.4)
✓ Node 'pve' found
✓ LXC template exists
✓ Storage 'local-lvm' available
✓ Inspecting network bridges...
  - vmbr0 (10.0.0.1/8) - Zones: internal, dmz, app, secure
  - vmbr1 (192.168.0.1/24) - Zone: internal

Service 'Proxmox Home Lab' added successfully!

Next steps:
  - Generate plugin: conductor plugin generate <plugin-id>
  - List services: conductor service list
```

<!-- COMMENT
Nice
-->

**Example: Digital Ocean**

```bash
conductor service add digital-ocean

╔═══════════════════════════════════════════════╗
║  Add Digital Ocean Container Service          ║
╚═══════════════════════════════════════════════╝

? Human-readable name: (Digital Ocean NYC3)
? Zones this service can provision to: (Use space to select)
  ◯ internal
  ◯ dmz
  ◯ app
  ◯ secure
  ◉ external

Digital Ocean Configuration
───────────────────────────
? Digital Ocean API token: ••••••••••••••••••••••••••
? Default region: (Use arrow keys)
  > nyc3
    sfo3
    lon1
    fra1
    sgp1
? Default image: (ubuntu-22-04-x64)

Testing connection...
✓ Digital Ocean API token valid
✓ Digital Ocean Terraform provider available
✓ Region 'nyc3' available
✓ Image 'ubuntu-22-04-x64' exists

Configuring size mappings...
✓ 1 CPU / 1 GB RAM → s-1vcpu-1gb ($6/mo)
✓ 1 CPU / 2 GB RAM → s-1vcpu-2gb ($12/mo)
✓ 2 CPU / 2 GB RAM → s-2vcpu-2gb ($18/mo)
✓ 2 CPU / 4 GB RAM → s-2vcpu-4gb ($24/mo)

Service 'Digital Ocean NYC3' added successfully!

Digital Ocean will provision droplets for plugins in the 'external' zone.
Provisioning: Terraform (digitalocean provider)
Droplet size auto-selected based on plugin requirements.

Next steps:
  - Generate plugin: conductor plugin generate dns-external
  - List services: conductor service list
```

**Note:** Digital Ocean provisioning uses the Terraform provider exclusively. Direct API support is not implemented.

### `conductor service list`

List all configured container services.

```bash
conductor service list

Container Services
══════════════════

proxmox-home (Proxmox)
  Status: Active
  Zones: dmz, app, secure
  Node: pve
  Containers: 3 active

digitalocean-nyc (Digital Ocean)
  Status: Active
  Zones: external
  Region: nyc3
  Droplets: 1 active ($6/mo)

Total: 2 services, 4 containers/droplets
```
<!-- COMMENT
great
-->

### `conductor service remove <service-id>`

Remove a container service (with safety checks).

```bash
conductor service remove proxmox-home

⚠ Warning: This service has active containers:
  - homebridge (internal)
  - caddy (dmz)
  - dns-internal (app)

You must shut down these plugins first:
  conductor plugin shutdown homebridge
  conductor plugin shutdown caddy
  conductor plugin shutdown dns-internal

Then retry: conductor service remove proxmox-home
```

### `conductor machine add`

Add a pre-existing machine to the pool. Conductor will SSH to the machine and auto-detect hardware specifications.

```bash
conductor machine add

╔═══════════════════════════════════════════════╗
║  Add Machine to Pool                          ║
╚═══════════════════════════════════════════════╝

? IP address: 192.168.1.100
? SSH username: (root) ubuntu
? SSH private key: (Use existing key)
  > Browse for key file
    Paste key content

Connecting to machine...
✓ SSH connection successful (ubuntu@192.168.1.100)

Auto-detecting machine configuration...
✓ Hostname: rpi4-lr
✓ OS: Ubuntu 22.04.3 LTS
✓ Hardware: 4 cores, 3.8 GB RAM, 120 GB disk
✓ Ping: 2ms
✓ Zone: internal (IP 192.168.1.100 matches internal subnet 192.168.0.0/24)

Machine 'rpi4-lr' added to pool!

Configuration:
  Hostname: rpi4-lr
  Zone: internal
  IP: 192.168.1.100
  CPU: 4 cores
  Memory: 4096 MB
  Disk: 128 GB

Next steps:
  - Generate plugin: conductor plugin generate <plugin-id>
  - List machines: conductor machine list
```

**Auto-detection process:**
- SSH to machine and run system queries
- Hostname from `hostname` command
- CPU cores from `/proc/cpuinfo`
- Memory from `/proc/meminfo`
- Disk from `df -h /`
- OS info from `/etc/os-release`
- Zone from IP address (match against system network configuration)
  - If IP matches `internal` subnet → `internal` zone
  - If IP matches `dmz` subnet → `dmz` zone
  - If IP matches `app` subnet → `app` zone
  - If IP matches `secure` subnet → `secure` zone
  - If no match → `external` zone (outside home network)

**Non-interactive mode:**
```bash
conductor machine add \
  --ip 192.168.1.100 \
  --ssh-user ubuntu \
  --ssh-key-file ~/.ssh/id_ed25519

# SSH key will be read, encrypted, and stored in database
# Hardware auto-detected via SSH
# Hostname auto-detected via SSH
# Zone auto-detected from IP address
```

### `conductor machine list`

List all machines in the pool.

```bash
conductor machine list

Machine Pool
════════════

rpi4-lr (internal)
  IP: 192.168.1.100
  Hardware: 4 cores, 4 GB RAM, 128 GB disk
  Plugins: None (available)

dns-ext (external)
  IP: 167.99.123.45
  Hardware: 1 core, 1 GB RAM, 25 GB disk
  Plugins: dns-external

Total: 2 machines (1 available, 1 in use)
```

### `conductor machine remove <hostname>`

Remove a machine from the pool (with safety checks).

```bash
conductor machine remove dns-ext

⚠ Warning: This machine is in use by plugin: dns-external

You must shut down the plugin first:
  conductor plugin shutdown dns-external

Then retry: conductor machine remove dns-ext
```

```bash
conductor machine remove rpi4-lr

Machine 'rpi4-lr' removed from pool.
```

### `conductor machine status <hostname>`

Check machine health and status.

```bash
conductor machine status rpi4-lr

Machine: rpi4-lr
════════════════

Zone: internal
IP: 192.168.1.100
Plugins: None (available for use)

Hardware
────────
CPU: 4 cores (ARM Cortex-A72)
Memory: 3.8 GB / 4 GB (95% available)
Disk: 98 GB / 120 GB (82% available)

Connectivity
────────────
✓ Ping: 2ms
✓ SSH: Connected (ubuntu@192.168.1.100)
✓ OS: Ubuntu 22.04.3 LTS
✓ Uptime: 42 days

Last checked: 2026-03-18 10:15:43
```

## Plugin Generation Changes

### Infrastructure Selection During Generation

**Old flow (Phase 0):**
```bash
conductor plugin generate homebridge

Generating infrastructure for homebridge...
✓ Resolved variables
✓ Generated Terraform config (Proxmox LXC)
✓ Generated Ansible playbook
```

**New flow (Phase 1+) - Container service available:**
```bash
conductor plugin generate homebridge

Checking infrastructure availability...
✓ Found container service: Proxmox Home Lab (internal, dmz, app, secure)
✓ Zone 'internal' matched

Generating infrastructure for homebridge...
✓ Resolved variables
✓ Generated Terraform config (Proxmox LXC)
✓ Generated Ansible playbook

Infrastructure: Proxmox container (new)
```

**New flow - No container service, using machine pool:**
```bash
conductor plugin generate homebridge

Checking infrastructure availability...
✗ No container services configured for zone 'internal'
✓ Found available machine: rpi4-lr (internal)
✓ Hardware requirements met (2 cores, 2GB RAM, 20GB disk)

Generating infrastructure for homebridge...
✓ Resolved variables
✓ Skipped Terraform (machine already exists)
✓ Generated Ansible playbook

Infrastructure: Existing machine rpi4-lr
```

**Error case:**
```bash
conductor plugin generate dns-external

Checking infrastructure availability...
✗ No infrastructure available for zone 'external'

Required:
  Zone: external
  CPU: ≥1 cores
  Memory: ≥1024 MB
  Disk: ≥10 GB

Options:
  1. Add a pre-existing VPS to the machine pool:
     conductor machine add

  2. Configure a container service for external zone:
     conductor service add digital-ocean

Then retry: conductor plugin generate dns-external
```

### Template Generation Logic

**Container service provisioning:**
```typescript
async function generateInfrastructure(plugin: Plugin, infra: Infrastructure) {
  if (infra.type === 'container_service') {
    const service = await getContainerService(infra.service_id);

    // Generate Terraform config for service
    if (service.service_type === 'proxmox') {
      await generateProxmoxTerraform(plugin, service);
    } else if (service.service_type === 'digitalocean') {
      await generateDigitalOceanTerraform(plugin, service);
    }

    // Generate Ansible playbook (container doesn't exist yet)
    await generateAnsiblePlaybook(plugin, {
      target: 'localhost',  // Will be updated after Terraform apply
      gather_facts: false,
    });
  }
}
```

**Machine pool provisioning:**
```typescript
async function generateInfrastructure(plugin: Plugin, infra: Infrastructure) {
  if (infra.type === 'machine') {
    const machine = await getMachine(infra.machine_id);

    // Skip Terraform (machine already exists)
    console.log('✓ Terraform skipped (machine already provisioned)');

    // Generate Ansible playbook directly
    await generateAnsiblePlaybook(plugin, {
      target: machine.ip_address,
      ansible_user: machine.ssh_user,
      ansible_ssh_private_key_file: machine.ssh_key_path,
      gather_facts: true,
    });

    // Mark machine as in-use
    await updateMachine(machine.machine_id, {
      status: 'in-use',
      assigned_plugin_id: plugin.id,
    });
  }
}
```

**Key difference:**
- **Container service:** Generate Terraform → provision container → run Ansible
- **Machine pool:** Skip Terraform → run Ansible directly on existing machine

### Ansible Inventory Generation

**For container service (after Terraform apply):**
```ini
[dns-external]
dns-ext ansible_host=167.99.123.45 ansible_user=root
```

**For machine pool:**
```ini
[homebridge]
rpi4-lr ansible_host=192.168.1.100 ansible_user=ubuntu ansible_ssh_private_key_file=$CONDUCTOR_DIR/tmp/ansible-keys/machine-{uuid}.key
```

**Note:** SSH keys are stored encrypted in the database. When Ansible runs, Conductor temporarily decrypts and writes the key to `$CONDUCTOR_DIR/tmp/ansible-keys/` for Ansible to use, then deletes the temporary file after execution. This keeps keys secure (encrypted at rest) while allowing Ansible filesystem access.

## Zone-Based Policies (MVP Requirement)

**Default network policy:** Conductor enforces zone requirements for well-known capabilities to ensure security best practices.

### Zone Requirements

**All plugins MUST specify a zone** in their manifest:

```yaml
resources:
  machine:
    zone: internal  # REQUIRED
    cpu: 2
    memory: 2048
    disk: 20
```

### Zone Requirements Enforcement

For plugins that **provide well-known capabilities**, the zone specified in the manifest must match the required zone for that capability.

**Currently enforced capabilities (Phase 0):**

| Capability | Required Zone | Example Plugin | Rationale |
|------------|---------------|----------------|-----------|
| `dns_external` | `external` | dns-external | Internet-hosted VPS, not in home lab |
| `public_web` | `dmz` | caddy | Public-facing but within home perimeter |

**Plugins without capabilities** (e.g., homebridge) can specify any zone in their manifest without enforcement - they are free to choose their deployment location.

**Implementation:**
```typescript
function validateZoneRequirement(capability: string, zone: NetworkZone): ValidationResult {
  const requiredZone = ZONE_REQUIREMENTS[capability];

  if (requiredZone && zone !== requiredZone) {
    return {
      valid: false,
      error: `Capability '${capability}' requires zone='${requiredZone}' (security requirement). ` +
             `Plugin specifies zone='${zone}'.`
    };
  }

  return { valid: true };
}
```

**Validation occurs:**
- During `plugin import` - Manifest validation
- During `plugin generate` - Before infrastructure provisioning

**Future capabilities** (not yet implemented):
- `idp` → `secure` zone (when Authentik plugin is created)
- `database` → `secure` zone (when database plugins are created)
- `dns_internal` → `app` zone (when internal DNS plugin is created)

Network policies will become configurable in the future, allowing users to override default behavior (see FUTURE_IDEAS.md).

## Migration Path

### Phase 0 → Phase 1 Migration

**Current state (Phase 0):**
- Proxmox config in `system_config` table
- `conductor system init` prompts for Proxmox settings
- All plugins assume Proxmox exists

**Migration steps:**

1. **Add new tables** (non-breaking):
   ```sql
   CREATE TABLE container_services (...);
   CREATE TABLE machines (...);
   CREATE TABLE plugin_infrastructure (...);
   ```

2. **Keep existing Proxmox config** (compatibility):
   - Leave `system_config.proxmox.*` fields intact
   - Internal code checks both `container_services` and `system_config`

3. **Add new CLI commands** (additive):
   ```bash
   conductor service add proxmox
   conductor machine add
   ```

4. **Update plugin generation** (backward compatible):
   - Check `container_services` table first
   - Fall back to `system_config.proxmox.*` if no services exist
   - Log deprecation warning

5. **Update system init** (Phase 1.1):
   - Remove Proxmox prompts from `conductor system init`
   - Add guidance: "Run 'conductor service add proxmox' to configure Proxmox"

6. **Migrate existing installations** (Phase 1.2):
   ```bash
   conductor migrate-proxmox-config

   Found Proxmox configuration in system config.
   Migrating to container service...

   ✓ Created service: proxmox-home
   ✓ Zones: dmz, app, secure
   ✓ API credentials migrated

   System config Proxmox fields are now deprecated.
   They will be removed in Phase 2.
   ```

7. **Deprecate system config fields** (Phase 2):
   - Remove `proxmox.*` from `system_config.json` schema
   - Remove from database schema
   - All installations must use `container_services` table

**Backward compatibility guarantee:**
- Phase 1.0-1.1: Existing plugins work without changes
- Phase 1.2: Migration tool provided
- Phase 2: Breaking change (remove `system_config.proxmox.*`)

### Plugin Manifest Migration

**All plugins must update manifest:**

```yaml
# OLD (Phase 0)
resources:
  vm:
    cpu: 2
    memory: 2048
    disk: 20
    storage: local-lvm
    zone: dmz

# NEW (Phase 1+)
resources:
  host:
    cpu: 2
    memory: 2048
    disk: 20
    storage: local-lvm  # Optional
    zone: dmz
```

**Migration strategy:**
- Phase 1.0: Support both `vm` and `host` (deprecated warning for `vm`)
- Phase 1.1: Document migration in plugin development guide
- Phase 2.0: Remove `vm` support (breaking change)

**Validation:**
```typescript
function validatePluginManifest(manifest: any) {
  if (manifest.resources?.vm) {
    console.warn(
      `⚠ Warning: 'resources.vm' is deprecated. Use 'resources.host' instead.\n` +
      `  This will be a breaking change in Phase 2.\n` +
      `  Update your manifest: resources.vm → resources.host`
    );
    // Auto-migrate internally for now
    manifest.resources.host = manifest.resources.vm;
  }

  if (!manifest.resources?.host) {
    throw new Error('Manifest must define resources.host (resources.vm is deprecated)');
  }
}
```

## Provider-Specific Implementation

### Proxmox Provider

**Service type:** `proxmox`

**API credentials:**
```json
{
  "api_url": "https://proxmox.local:8006/api2/json",
  "username": "root@pam",
  "password": "encrypted-secret"
}
```

**Provider config:**
```json
{
  "default_target_node": "pve",
  "lxc_template": "local:vztmpl/ubuntu-22.04-standard_22.04-1_amd64.tar.zst",
  "storage": "local-lvm",
  "pool": null
}
```

**Terraform generation:**
```hcl
# Generated Terraform (plugins/<plugin-id>/terraform/main.tf)
terraform {
  required_providers {
    proxmox = {
      source = "telmate/proxmox"
      version = "~> 2.9"
    }
  }
}

provider "proxmox" {
  pm_api_url = var.proxmox_api_url
  pm_user = var.proxmox_username
  pm_password = var.proxmox_password
}

resource "proxmox_lxc" "container" {
  target_node = var.target_node
  hostname = var.hostname
  vmid = var.vmid

  rootfs {
    storage = var.storage
    size = "${var.disk}G"
  }

  cores = var.cpu
  memory = var.memory

  network {
    name = "eth0"
    bridge = var.network_bridge
    ip = "${var.container_ip}/24"
    gw = var.network_gateway
    tag = var.network_vlan
  }
}

output "ip_address" {
  value = var.container_ip
}
```

### Digital Ocean Provider

**Service type:** `digitalocean`

**API credentials:**
```json
{
  "api_token": "encrypted-secret"
}
```

**Provider config:**
```json
{
  "region": "nyc3",
  "default_size": "s-1vcpu-1gb",
  "default_image": "ubuntu-22-04-x64",
  "ssh_keys": ["12345678"]
}
```

**Terraform generation:**
```hcl
# Generated Terraform (plugins/<plugin-id>/terraform/main.tf)
terraform {
  required_providers {
    digitalocean = {
      source = "digitalocean/digitalocean"
      version = "~> 2.0"
    }
  }
}

provider "digitalocean" {
  token = var.do_token
}

resource "digitalocean_droplet" "server" {
  name   = var.hostname
  region = var.do_region
  size   = var.do_size
  image  = var.do_image

  ssh_keys = var.do_ssh_keys

  tags = ["conductor", "zone-external", "plugin-${var.plugin_id}"]
}

output "ip_address" {
  value = digitalocean_droplet.server.ipv4_address
}
```

**Cost tracking:**
```typescript
interface DigitalOceanMetadata {
  droplet_id: string;
  size: string;                    // e.g., "s-1vcpu-1gb"
  region: string;                  // e.g., "nyc3"
  estimated_monthly_cost: number;  // In USD (e.g., 6.00)
}
```

## Testing Strategy

### Unit Tests

**Infrastructure selection:**
```typescript
describe('selectInfrastructure', () => {
  it('prefers container service over machine pool', () => {
    const machines = [createMachine({ zone: 'dmz', hardware: { cpu_cores: 4, memory_mb: 4096, disk_gb: 128 } })];
    const services = [createService({ zones: ['dmz'] })];

    const result = selectInfrastructure(plugin, machines, services);

    expect(result.type).toBe('container_service');
  });

  it('uses machine pool when no container services available', () => {
    const machines = [createMachine({ zone: 'dmz', hardware: { cpu_cores: 4, memory_mb: 4096, disk_gb: 128 } })];
    const services = [];

    const result = selectInfrastructure(plugin, machines, services);

    expect(result.type).toBe('machine');
  });

  it('throws error when no infrastructure available', () => {
    const machines = [];
    const services = [];

    expect(() => selectInfrastructure(plugin, machines, services))
      .toThrow(/No infrastructure available for zone 'dmz'/);
  });
});
```

**Hardware validation:**
```typescript
describe('validateHardwareRequirements', () => {
  it('rejects machine with insufficient CPU', () => {
    const machine = createMachine({ hardware: { cpu_cores: 1 } });
    const requirements = { cpu: 2, memory: 2048, disk: 20 };

    expect(validateHardwareRequirements(machine, requirements)).toBe(false);
  });

  it('accepts machine with sufficient resources', () => {
    const machine = createMachine({ hardware: { cpu_cores: 4, memory_mb: 4096, disk_gb: 128 } });
    const requirements = { cpu: 2, memory: 2048, disk: 20 };

    expect(validateHardwareRequirements(machine, requirements)).toBe(true);
  });
});
```

### Integration Tests

**Service addition:**
```typescript
test('service add proxmox creates active service', async () => {
  await runCli(['service', 'add', 'proxmox', '--accept-defaults'], db);

  const services = await db.select().from(containerServices);
  expect(services).toHaveLength(1);
  expect(services[0].service_type).toBe('proxmox');
  expect(services[0].status).toBe('active');
  expect(services[0].zones).toEqual(['dmz', 'app', 'secure']);
});
```

**Machine addition:**
```typescript
test('machine add creates available machine', async () => {
  await runCli([
    'machine', 'add',
    '--machine-id', 'test-machine',
    '--zone', 'internal',
    '--ip', '192.168.1.100',
    '--cpu', '4',
    '--memory', '4096',
    '--disk', '128',
  ], db);

  const machines = await db.select().from(machinePool);
  expect(machines).toHaveLength(1);
  expect(machines[0].status).toBe('available');
  expect(machines[0].assigned_plugin_id).toBeNull();
});
```

**Plugin generation with machine:**
```typescript
test('plugin generate uses machine from pool', async () => {
  // Setup
  await addMachine({ zone: 'internal', status: 'available' });
  await importPlugin('homebridge');
  await configurePlugin('homebridge');

  // Generate
  await runCli(['plugin', 'generate', 'homebridge'], db);

  // Verify
  const infra = await getPluginInfrastructure('homebridge');
  expect(infra.infrastructure_type).toBe('machine');
  expect(infra.machine_id).toBeDefined();

  const machine = await getMachine(infra.machine_id);
  expect(machine.status).toBe('in-use');
  expect(machine.assigned_plugin_id).toBe('homebridge');
});
```

**Plugin generation with container service:**
```typescript
test('plugin generate uses container service when no machines', async () => {
  // Setup
  await addService({ service_type: 'proxmox', zones: ['dmz'] });
  await importPlugin('caddy');
  await configurePlugin('caddy');

  // Generate
  await runCli(['plugin', 'generate', 'caddy'], db);

  // Verify
  const infra = await getPluginInfrastructure('caddy');
  expect(infra.infrastructure_type).toBe('container_service');
  expect(infra.service_id).toBeDefined();

  // Check Terraform was generated
  const terraformPath = getPluginPath('caddy', 'terraform', 'main.tf');
  expect(fs.existsSync(terraformPath)).toBe(true);
});
```

## Future Enhancements

### Machine Pool Enhancements

1. **Machine health monitoring:**
   - Periodic health checks (ping, SSH, disk space, memory)
   - Auto-detect offline machines
   - Alert when machine goes offline
   - Auto-mark as `offline` status

2. **Machine migration:**
   - Move plugin from one machine to another
   - `conductor plugin migrate <plugin-id> --to-machine <machine-id>`
   - Backup data, provision new machine, restore data
   - Update DNS, update inventory

3. **Machine resource tracking:**
   - Track actual resource usage (CPU, memory, disk)
   - Prevent over-provisioning (don't assign plugin if machine is full)
   - Dashboard showing machine utilization

4. **Multiple plugins per machine:**
   - Allow assigning multiple plugins to one machine
   - Track resource allocation per plugin
   - Warn when machine is near capacity

### Container Service Enhancements

1. **Multi-cloud support:**
   - AWS EC2 (Terraform provider exists)
   - Google Cloud Compute (Terraform provider exists)
   - Azure VMs (Terraform provider exists)
   - Linode (Terraform provider exists)

2. **Cost tracking and optimization:**
   - Track estimated monthly costs per service
   - Alert when costs exceed threshold
   - Suggest cheaper alternatives

3. **Auto-scaling:**
   - Provision additional containers when resources needed
   - Deprovision unused containers
   - Load balancing across multiple containers

4. **Service health monitoring:**
   - Monitor API connectivity
   - Alert when service API is down
   - Auto-retry failed provisioning

### Advanced Network Policies

**Note:** These are future enhancements beyond MVP zone requirements.

1. **Configurable zone policies:**
   - Override default zone requirements
   - Custom rules per deployment environment
   - Example: "Deploy everything to external" policy for cloud-only setups

2. **Network policy compliance validation:**
   - Advanced security policy engine
   - Warn when deploying sensitive services to public zones
   - Custom compliance rules per organization

## Open Questions

1. **Machine reservation:** Should users be able to "reserve" machines for specific plugins before generation?
   - **Proposal:** No, keep automatic selection. Add manual override if needed later.

2. **Cost estimation:** Should we show estimated costs during `service add` for cloud providers?
   - **Proposal:** Yes, show estimated monthly cost per plugin for Digital Ocean.

3. **Terraform state management:** Where should Terraform state be stored?
   - **Decision:** Local state only (`$CONDUCTOR_DIR/plugins/<plugin-id>/terraform/terraform.tfstate`). No remote state backend required.

4. **Multiple container services of same type:** Can users add multiple Proxmox servers or multiple DO accounts?
   - **Decision:** Yes, allow multiple services of same type. Distinguished by unique ID.

5. **Zone migration:** Can plugins be moved between zones (e.g., dmz → app)?
   - **Proposal:** Not in Phase 1. This requires re-provisioning and network reconfiguration.

## Success Criteria

Phase 1.0 (Container Services):
- ✅ Users can run `conductor service add proxmox`
- ✅ Users can run `conductor service add digital-ocean`
- ✅ Services stored in database with encrypted credentials
- ✅ Plugin generation checks for available services
- ✅ Terraform generation works for both Proxmox and Digital Ocean
- ✅ Clear error messages when no infrastructure available

Phase 1.1 (Machine Pool):
- ✅ Users can run `conductor machine add`
- ✅ Machines stored in database with hardware specs
- ✅ Plugin generation prefers machines over services
- ✅ Machines marked as `in-use` when assigned to plugin
- ✅ Ansible-only workflow (skip Terraform) for machine pool
- ✅ Clear error messages when hardware requirements not met

Phase 1.2 (Migration):
- ✅ `conductor system init` no longer prompts for Proxmox
- ✅ Migration tool moves Proxmox config to `container_services` table
- ✅ Existing plugins continue working without changes
- ✅ Deprecation warnings logged for `system_config.proxmox.*`

Phase 2.0 (Breaking Changes):
- ✅ `resources.vm` removed (only `resources.host` supported)
- ✅ `system_config.proxmox.*` removed from database schema
- ✅ All plugins must use `container_services` or `machine_pool`

## Related Work

- Existing system init design
- Existing plugin lifecycle design
- Existing zone architecture
- Existing Terraform generation
