# Zone Lifecycle Design

## Context

Currently, all network zones (internal, dmz, app, secure, external) and their network details (subnet, gateway, VLAN) are configured during `system init`. This is wrong — zones beyond `internal` don't exist until a firewall creates them.

**Current flow (incorrect):**
```
system init → asks for ALL zone subnets upfront
  → user configures dmz: 10.0.10.0/24, gateway: 10.0.10.1, vlan: 10
  → user configures app: 10.0.20.0/24, gateway: 10.0.20.1, vlan: 20
  → ...
proxmox service add → offers all zones
caddy deploy → uses dmz config from system init
```

**Problem:** The dmz zone doesn't actually exist until the iptables firewall is deployed with an interface on that network. The system shouldn't pretend zones exist before they do.

**Correct flow:**
```
system init → configures internal zone only (192.168.0.0/24)
proxmox service add → only internal available initially
firewall deploy (iptables) → user selects zones: dmz, app, secure
  → for each zone, user provides: subnet, gateway, VLAN, firewall IP
  → zones become available in the system
proxmox service add → now dmz, app, secure are also available
caddy deploy → uses dmz (exists because iptables provides it)
```

## Design Decisions

### 1. Zones Are Created by Firewalls

A zone becomes "available" when a firewall plugin registers it. Before that:
- Proxmox can't deploy containers to it
- Plugins requiring that zone can't be deployed
- The network details (subnet, gateway) don't exist

The `internal` zone is special — it exists by default after `system init`.

### 2. Per-Zone Network Configuration

When a firewall is deployed and selects zones to manage, it interviews the user for each zone's network details:

```
◆  Which zones does this firewall manage?
│  ● dmz
│  ● app
│  ● secure
│
◆  Configure zone: dmz
│
◇  Subnet (CIDR):
│  10.0.10.0/24
│
◇  Gateway:
│  10.0.10.1
│
◇  VLAN ID:
│  10
│
◇  Firewall IP on this zone:
│  10.0.10.1
│
◆  Configure zone: app
│  ...
```

### 3. Zone Registry

Zone information is stored in a new `zones` table (or extended system config):

```sql
CREATE TABLE zones (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,        -- 'dmz', 'app', 'internal'
  subnet TEXT NOT NULL,              -- '10.0.10.0/24'
  gateway TEXT NOT NULL,             -- '10.0.10.1'
  vlan INTEGER,                      -- 10 (null for non-VLAN zones like internal)
  firewall_plugin_id TEXT,           -- 'iptables' (which firewall provides this)
  firewall_ip TEXT,                  -- firewall's IP on this zone
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);
```

The `internal` zone is seeded during `system init`:
```sql
INSERT INTO zones (name, subnet, gateway, vlan, firewall_plugin_id)
VALUES ('internal', '192.168.0.0/24', '192.168.0.1', NULL, NULL);
```

### 4. System Init Simplification

`system init` no longer asks for dmz/app/secure/external network details. It only asks for:
- Primary domain
- Admin email
- DNS servers
- SSH public key
- Internal network details (subnet, gateway)
- Management server IP

All other zone-specific config moves to the firewall plugin that creates those zones.

### 5. Proxmox Service Zone Selection

When adding a Proxmox service, the zone multi-select only shows zones that exist in the zone registry:

```typescript
// Current: hardcoded list
const options = ['internal', 'dmz', 'app', 'secure', 'external'];

// New: query zone registry
const availableZones = db.select().from(zones).all();
const options = availableZones.map(z => z.name);
```

If no firewall has been deployed yet, only `internal` is available.

### 6. Zone Lookup for Plugins

When a plugin needs zone network details (for Terraform templates, Ansible inventory), it queries the zone registry instead of system config:

```typescript
// Current
const dmzSubnet = systemConfig['network.dmz.subnet'];

// New
const dmzZone = db.select().from(zones).where(eq(zones.name, 'dmz')).get();
const dmzSubnet = dmzZone.subnet;
```

### 7. External Zone

The `external` zone is special — it's provided by a firewall that has direct internet access (greenwave in the current setup). When greenwave is deployed:

```sql
INSERT INTO zones (name, subnet, gateway, firewall_plugin_id, firewall_ip)
VALUES ('external', NULL, NULL, 'greenwave', '203.0.113.10');
```

The external zone has no subnet/gateway (it's the internet). Its "firewall_ip" is the public IP.

### 8. Migration Strategy

For existing deployments:
1. Read current zone config from system_configs
2. Create zone records from the existing data
3. Associate zones with deployed firewall plugins (if any)
4. Remove zone-specific entries from system_configs

For new deployments:
1. `system init` only creates the `internal` zone
2. Firewall plugins create additional zones during deploy

## Zone Availability Flow

```
[system init]
  └── internal zone created (192.168.0.0/24)

[deploy greenwave]
  └── greenwave registers as firewall for 'internal'
  └── external zone created (public IP from router)

[deploy iptables]
  ├── user selects: dmz, app, secure
  ├── user configures each zone's network
  ├── dmz zone created (10.0.10.0/24, vlan 10)
  ├── app zone created (10.0.20.0/24, vlan 20)
  └── secure zone created (10.0.30.0/24, vlan 30)

[add proxmox service]
  └── zones available: internal, dmz, app, secure
      (user selects which ones proxmox can deploy to)

[deploy caddy]
  └── requires dmz → zone exists (from iptables) ✓
  └── gets network config from zone registry
```

## Impact on Existing Code

### Must Change
- **system init**: Remove zone-specific network prompts (keep only internal)
- **system config**: Zone network details move to zones table
- **Proxmox service add**: Query zones table for available zones
- **Infrastructure selector**: Query zones table for network details
- **Template generator**: Resolve `$system:network.dmz.*` from zones table
- **Ansible inventory**: Get zone network details from zones table

### Must Add
- **Zones table**: New database table with migration
- **Zone registration**: Firewall plugins register zones during deploy
- **Zone lookup API**: Functions to query available zones and their details

### Can Keep
- **Firewall capability**: Zone-scoped capabilities work the same
- **Plugin manifests**: `resources.machine.zone` still references zone names
- **Capability lookup**: `capabilities.get('firewall', 'dmz')` still works

## Implementation Plan

### Phase 1: Zone Registry

- Create `zones` table with migration
- Seed `internal` zone during system init
- Zone CRUD functions (create, list, get by name)
- Migrate existing system config zone data to zones table

### Phase 2: Firewall Zone Registration

- iptables validate_config: interview per-zone details, register zones
- greenwave validate_config: register external zone with public IP
- Update capability registration to use zone registry

### Phase 3: System Init Simplification

- Remove zone-specific network prompts from system init
- Keep only internal zone config
- Migration for existing deployments

### Phase 4: Consumer Updates

- Proxmox service add: query zones table
- Template generator: resolve zone variables from zones table
- Ansible inventory: zone network details from zones table
- Infrastructure selector: zone-aware selection

## Success Criteria

- [ ] `system init` only asks for internal zone details
- [ ] Deploying iptables with dmz creates the dmz zone with network config
- [ ] Proxmox service add only shows zones that exist
- [ ] Caddy deploy gets dmz subnet/gateway from zone registry
- [ ] `conductor zone list` shows available zones with their details
- [ ] Removing a firewall plugin removes its zones (with safety check)
