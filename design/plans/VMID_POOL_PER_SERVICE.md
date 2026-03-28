# VMID Pool Per Service Architecture

## Context

**Problem**: VMID pool is currently global, but VMIDs are actually scoped to individual Proxmox servers/clusters. This causes conflicts when containers already exist on the Proxmox server.

**Discovery**: User deployed a container with VMID 200 on Proxmox before Conductor allocated it, causing a conflict during module deployment.

## Current Architecture

```typescript
// Global VMID pool (WRONG)
{
  vmid_pool: {
    range: [200, 299],
    allocated: [200, 201, 202],
    available: [203, 204, ...]
  }
}
```

**Issues**:
1. Assumes single Proxmox server
2. Doesn't account for existing containers on Proxmox
3. Can't support multiple Proxmox servers in different zones
4. No way to synchronize with actual Proxmox state

## Proposed Architecture

### VMID Pool per Proxmox Service

Each Proxmox service gets its own VMID pool:

```typescript
// Proxmox service with VMID pool configuration
{
  id: "service-uuid",
  name: "Proxmox Home Lab",
  provider: "proxmox",
  type: "container",
  zones: ["internal"],
  credentials: {...},

  // NEW: VMID pool configuration
  vmid_pool: {
    range_start: 200,
    range_end: 299,
    allocated: [203, 205, 207],  // Conductor-allocated VMIDs
    reserved: [200, 201, 202],   // Pre-existing on server
  }
}
```

### Pool Initialization on Service Add

When user runs `conductor service add` for a Proxmox service:

1. **Prompt for VMID range** (or use defaults: 200-299)
2. **Connect to Proxmox** using provided credentials
3. **Query existing containers/VMs**: `GET /api2/json/cluster/resources?type=vm`
4. **Extract VMIDs** in the configured range
5. **Mark as reserved** (not available for allocation)
6. **Initialize pool** with remaining VMIDs available

### Pool Allocation During Module Generate

When `module generate` needs a VMID:

1. **Find service** for target zone
2. **Get service's VMID pool**
3. **Allocate next available VMID** from that service's pool
4. **Mark as allocated** in service's pool
5. **Write to module_configs** table

### Pool Synchronization (Future Enhancement)

On `module deploy` or periodic sync:
1. Query Proxmox for current containers
2. Verify allocated VMIDs match expectations
3. Update reserved list if new containers appeared
4. Warn if conflicts detected

<!-- COMMENT
Sounds good.
-->

## Database Schema Changes

### Option A: JSON field in container_services table

```sql
ALTER TABLE container_services ADD COLUMN vmid_pool TEXT;

-- JSON structure:
{
  "range_start": 200,
  "range_end": 299,
  "allocated": [203, 205, 207],
  "reserved": [200, 201, 202]
}
```

**Pros**: Simple, no new table
**Cons**: Harder to query, less normalized

### Option B: New vmid_allocations table

```sql
CREATE TABLE vmid_allocations (
  id TEXT PRIMARY KEY,
  service_id TEXT NOT NULL REFERENCES container_services(id),
  vmid INTEGER NOT NULL,
  status TEXT NOT NULL, -- 'allocated' | 'reserved'
  module_id TEXT, -- NULL if reserved
  allocated_at TEXT NOT NULL,
  UNIQUE(service_id, vmid)
);

ALTER TABLE container_services ADD COLUMN vmid_range_start INTEGER DEFAULT 200;
ALTER TABLE container_services ADD COLUMN vmid_range_end INTEGER DEFAULT 299;
```

**Pros**: Queryable, auditable, normalized
**Cons**: More complex

**Recommendation**: Start with Option A (JSON field), migrate to Option B if we need audit trail or complex queries.

<!-- COMMENT
I don't love this; this actually seems more complex to me than the new vmid_allocations table.
-->
## Implementation Plan

### Phase 1: Schema Migration
- [ ] Add `vmid_pool` JSON field to `container_services` table
- [ ] Add default pool initialization for existing services (200-299, empty allocated/reserved)
- [ ] Migration script that moves global pool data to per-service pools

### Phase 2: Service Add Flow
- [ ] Update `service add` command for Proxmox:
  - Prompt for VMID range (default: 200-299)
  - Add Proxmox client library for API calls
  - Query `/api2/json/cluster/resources?type=vm`
  - Extract VMIDs in range, mark as reserved
  - Initialize pool in database
- [ ] Add validation: ensure credentials work before saving service
- [ ] Add FuelGauge for "Connecting to Proxmox and discovering containers..."

### Phase 3: Allocation Logic
- [ ] Update `InfrastructureVariableResolver`:
  - Find service for module's zone
  - Get service's VMID pool from JSON field
  - Allocate next available VMID
  - Update service's pool in database
- [ ] Add error handling: "No VMIDs available in pool for service X"
- [ ] Add transaction: allocation + module_config insert atomic

### Phase 4: Pool Management Commands
- [ ] `conductor service vmid-pool status <service>` - Show pool state
- [ ] `conductor service vmid-pool sync <service>` - Re-scan Proxmox and update reserved
- [ ] `conductor service vmid-pool expand <service>` - Change range (e.g., 200-399)

### Phase 5: Cleanup & Testing
- [ ] Remove global VMID pool code
- [ ] Update all tests to use per-service pools
- [ ] Integration test: two Proxmox services with overlapping ranges
- [ ] Integration test: service add with pre-existing containers

## API Design

### Proxmox Client (New Module)

```typescript
// src/services/proxmox-client.ts

interface ProxmoxContainer {
  vmid: number;
  name: string;
  status: string;
  node: string;
}

class ProxmoxClient {
  constructor(
    private baseUrl: string,
    private credentials: ProxmoxCredentials
  ) {}

  async authenticate(): Promise<string> {
    // POST /api2/json/access/ticket
    // Returns auth ticket
  }

  async listContainers(): Promise<ProxmoxContainer[]> {
    // GET /api2/json/cluster/resources?type=vm
    // Filters to LXC containers only
  }

  async getUsedVmids(): Promise<number[]> {
    const containers = await this.listContainers();
    return containers.map(c => c.vmid);
  }
}
```

### VMID Pool Manager (New Module)

```typescript
// src/services/vmid-pool-manager.ts

interface VmidPool {
  range_start: number;
  range_end: number;
  allocated: number[];
  reserved: number[];
}

class VmidPoolManager {
  static async initializeFromProxmox(
    serviceId: string,
    rangeStart: number,
    rangeEnd: number,
    proxmoxClient: ProxmoxClient
  ): Promise<VmidPool> {
    const usedVmids = await proxmoxClient.getUsedVmids();
    const reserved = usedVmids.filter(
      vmid => vmid >= rangeStart && vmid <= rangeEnd
    );

    return {
      range_start: rangeStart,
      range_end: rangeEnd,
      allocated: [],
      reserved: reserved,
    };
  }

  static allocateVmid(pool: VmidPool): number | null {
    const allUsed = new Set([...pool.allocated, ...pool.reserved]);

    for (let vmid = pool.range_start; vmid <= pool.range_end; vmid++) {
      if (!allUsed.has(vmid)) {
        pool.allocated.push(vmid);
        return vmid;
      }
    }

    return null; // Pool exhausted
  }

  static releaseVmid(pool: VmidPool, vmid: number): void {
    pool.allocated = pool.allocated.filter(v => v !== vmid);
  }

  static syncReserved(pool: VmidPool, usedVmids: number[]): void {
    // Update reserved list based on current Proxmox state
    const inRange = usedVmids.filter(
      vmid => vmid >= pool.range_start && vmid <= pool.range_end
    );

    // Remove VMIDs that are no longer used
    pool.reserved = inRange.filter(vmid => !pool.allocated.includes(vmid));
  }
}
```

### Database Operations

```typescript
// src/db/repositories/container-service-repository.ts

export async function getServiceVmidPool(
  db: Database,
  serviceId: string
): Promise<VmidPool | null> {
  const service = await db.query.containerServices.findFirst({
    where: eq(containerServices.id, serviceId),
  });

  if (!service?.vmid_pool) return null;
  return JSON.parse(service.vmid_pool) as VmidPool;
}

export async function updateServiceVmidPool(
  db: Database,
  serviceId: string,
  pool: VmidPool
): Promise<void> {
  await db
    .update(containerServices)
    .set({ vmid_pool: JSON.stringify(pool) })
    .where(eq(containerServices.id, serviceId));
}
```

## Migration Strategy

### Handling Existing Deployments

For users with existing modules that have allocated VMIDs from the global pool:
<!-- COMMENT
I don't care about this. We don't have any users yet.
-->


1. **Migration script** reads global pool state
2. **Finds all modules** with allocated VMIDs (from module_configs where variable="vmid")
3. **Groups by service** (via machine → service mapping)
4. **Initializes per-service pools** with those VMIDs in allocated list
5. **Removes global pool** configuration

```typescript
// migration: global-to-per-service-vmid-pool.ts

async function migrateVmidPools(db: Database) {
  // 1. Get all VMID allocations from module_configs
  const allocations = await db.query.moduleConfigs.findMany({
    where: eq(moduleConfigs.variable, 'vmid'),
  });

  // 2. Group by service (via module → machine → service)
  const serviceAllocations = new Map<string, number[]>();

  for (const alloc of allocations) {
    const module = await getModule(db, alloc.module_id);
    if (!module.machine_id) continue;

    const machine = await getMachine(db, module.machine_id);
    if (!machine.service_id) continue;

    const vmid = Number.parseInt(alloc.value);
    const vmids = serviceAllocations.get(machine.service_id) || [];
    vmids.push(vmid);
    serviceAllocations.set(machine.service_id, vmids);
  }

  // 3. Initialize pools for each service
  for (const [serviceId, vmids] of serviceAllocations) {
    const pool: VmidPool = {
      range_start: 200,
      range_end: 299,
      allocated: vmids,
      reserved: [],
    };

    await updateServiceVmidPool(db, serviceId, pool);
  }
}
```

## Testing Strategy

### Unit Tests

```typescript
describe('VmidPoolManager', () => {
  test('allocateVmid skips reserved VMIDs', () => {
    const pool = {
      range_start: 200,
      range_end: 205,
      allocated: [],
      reserved: [200, 201],
    };

    const vmid = VmidPoolManager.allocateVmid(pool);
    expect(vmid).toBe(202);
  });

  test('allocateVmid returns null when pool exhausted', () => {
    const pool = {
      range_start: 200,
      range_end: 202,
      allocated: [200],
      reserved: [201, 202],
    };

    const vmid = VmidPoolManager.allocateVmid(pool);
    expect(vmid).toBeNull();
  });

  test('syncReserved updates reserved list', () => {
    const pool = {
      range_start: 200,
      range_end: 299,
      allocated: [203],
      reserved: [200, 201],
    };

    // Proxmox now has 200, 202, 204 (201 was deleted)
    VmidPoolManager.syncReserved(pool, [200, 202, 204]);

    expect(pool.reserved).toEqual([200, 202, 204]);
  });
});
```

### Integration Tests

```typescript
describe('Service add with VMID pool', () => {
  test('discovers existing containers on Proxmox', async () => {
    // Mock Proxmox API to return containers [200, 201, 202]
    mockProxmoxApi.listContainers.returns([
      { vmid: 200, name: 'existing1' },
      { vmid: 201, name: 'existing2' },
      { vmid: 202, name: 'existing3' },
    ]);

    // Add service
    await runCli(ctx.cli, 'service add', {
      input: [
        'Proxmox Home Lab',
        'proxmox',
        'internal',
        'https://pve.example.com:8006',
        'root@pam',
        'password',
        '200',  // range start
        '299',  // range end
      ],
    });

    // Verify pool initialized with reserved VMIDs
    const service = await getContainerServiceByName(db, 'Proxmox Home Lab');
    const pool = JSON.parse(service.vmid_pool);

    expect(pool.reserved).toEqual([200, 201, 202]);
    expect(pool.allocated).toEqual([]);
  });

  test('allocates from available VMIDs only', async () => {
    // Service with reserved [200, 201]
    const service = await createTestService({
      vmid_pool: {
        range_start: 200,
        range_end: 299,
        allocated: [],
        reserved: [200, 201],
      },
    });

    // Generate module
    await runCli(ctx.cli, 'module generate homebridge');

    // Verify VMID 202 allocated (first available)
    const config = await getModuleConfig(db, 'homebridge', 'vmid');
    expect(config.value).toBe('202');

    const updatedService = await getContainerService(db, service.id);
    const pool = JSON.parse(updatedService.vmid_pool);
    expect(pool.allocated).toEqual([202]);
  });
});
```

## User-Facing Changes

### `service add` for Proxmox

**New prompts**:
```
VMID range start [200]:
VMID range end [299]:

⠋ Connecting to Proxmox and discovering containers...
✓ Found 3 existing containers (VMIDs: 200, 201, 202)
✓ Initialized VMID pool: 200-299 (3 reserved, 97 available)
```

### `service vmid-pool status`

```bash
$ conductor service vmid-pool status "Proxmox Home Lab"

VMID Pool Status: Proxmox Home Lab
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

Range:      200-299 (100 total)
Available:  94
Allocated:  3 (by Conductor)
Reserved:   3 (pre-existing on Proxmox)

Allocated VMIDs:
  203  homebridge    deployed
  205  dns-external  generated
  207  caddy         deployed

Reserved VMIDs:
  200  existing-web
  201  existing-db
  202  existing-app

To synchronize with current Proxmox state:
  conductor service vmid-pool sync "Proxmox Home Lab"
```

### `service vmid-pool sync`

```bash
$ conductor service vmid-pool sync "Proxmox Home Lab"

⠋ Querying Proxmox for current containers...
✓ Found 4 containers

Changes:
  + Reserved: 204 (new container on Proxmox)
  - Reserved: 202 (container removed from Proxmox)

Updated pool: 97 available, 3 allocated, 3 reserved
```

## Rollout Plan

1. **Phase 0: Design Review** ← We are here
   - User reviews this document
   - Approve architecture and API design

2. **Phase 1: Database Schema** (Day 1)
   - Add `vmid_pool` JSON field to `container_services`
   - Write migration to initialize pools for existing services
   - Default: 200-299 range, empty allocated/reserved

3. **Phase 2: Proxmox Client** (Day 1-2)
   - Implement `ProxmoxClient` with authentication
   - Add `listContainers()` and `getUsedVmids()`
   - Unit tests with mocked API responses

4. **Phase 3: Pool Manager** (Day 2)
   - Implement `VmidPoolManager` with allocation logic
   - Unit tests for allocation, release, sync

5. **Phase 4: Service Add Flow** (Day 3)
   - Update `service add` for Proxmox to initialize pool
   - Add FuelGauge progress indicator
   - Integration tests

6. **Phase 5: Allocation Integration** (Day 3-4)
   - Update `InfrastructureVariableResolver` to use per-service pools
   - Remove global pool code
   - Integration tests for module generate

7. **Phase 6: Pool Management Commands** (Day 4-5)
   - Implement `service vmid-pool status`
   - Implement `service vmid-pool sync`
   - CLI tests

8. **Phase 7: Documentation** (Day 5)
   - Update MODULE_DEVELOPMENT_GUIDE.md
   - Update service add command help
   - Add troubleshooting guide for VMID conflicts

## Questions for User

1. **VMID Range Defaults**: Is 200-299 a good default? Should it be configurable?

2. **Multiple Proxmox Servers**: Can a single Proxmox service represent a cluster (shared VMID space), or is it always one server?

3. **Pool Exhaustion**: What should happen when a service's VMID pool is exhausted?
   - Error during module generate?
   - Prompt to expand range?
   - Auto-expand if possible?

4. **Synchronization Frequency**: Should we auto-sync on every `module deploy`, or only when user runs `vmid-pool sync`?

5. **Non-Proxmox Services**: Should Digital Ocean services also have VMID pools? Or is this Proxmox-specific?

6. **Migration Timing**: Should we migrate existing global pool data automatically, or require user to run a migration command?


Before implementing, I need your input on:

1. VMID Range: Is 200-299 a good default, or should we use a different range?
<!-- COMMENT
That's fine
-->
2. Proxmox Clusters: Does a single Proxmox "service" in Conductor represent one server or potentially a cluster (with shared VMID namespace)?
<!-- COMMENT
"service" represents a cluster with shared VMID namespace.
-->
3. Pool Exhaustion: When a pool runs out of VMIDs during module generate, should we:
  - Error immediately?
  - Prompt user to expand the range?
  - Auto-expand to next hundred (e.g., 200-299 → 200-399)?
<!-- COMMENT
Error immediately.
-->
4. Auto-sync: Should we query Proxmox and sync reserved VMIDs automatically on every module deploy, or only when user explicitly runs service vmid-pool sync?
<!-- COMMENT
I think only during `service vmid-pool sync`. Or perhaps we can just use the existing `service verify` command
-->

5. Digital Ocean: Do Digital Ocean droplets need VMID-like identifiers, or is this Proxmox-specific?
<!-- COMMENT
nope. proxmox only
-->
6. Migration: Should the migration from global pool to per-service pools happen automatically on first run after upgrade, or require user to run a migration command?
<!-- COMMENT
I don't care. whatever's easier. how about neither one?
-->