# E2E Testing DSL: Custom Network Topologies

## Context

The current `NetworkBuilder` API lets tests specify target machines per zone:

```typescript
network()
  .dmz({ caddy: '10.0.10.10' })
  .app({ api: '10.0.20.100' })
  .start();
```

But the "south of fw-ext" infrastructure (fw-main, fw-isp, and the zone networks themselves) is hardcoded. We can't test scenarios like:
- fw-main with a direct external interface (bypassing fw-isp)
- Multiple firewalls (e.g., a DMZ-only firewall + a separate secure-zone firewall)
- A network without fw-isp at all (direct ISP connection)

## Decision: Topology Presets

Named presets that describe common infrastructure configurations:

```typescript
// Default topology (current behavior, implicit)
network()
  .dmz({ caddy: '10.0.10.10' })
  .start();

// fw-main has external interface, no fw-isp/greenwave
network()
  .topology('direct-internet')
  .dmz({ caddy: '10.0.10.10' })
  .start();

// fw-main + separate fw-dmz, each managing different zones
network()
  .topology('dual-firewall')
  .dmz({ caddy: '10.0.10.10' })
  .start();
```

**Why presets over fluent methods or raw topology objects:**
- Simple API — topology is a single string, not a complex object
- Self-documenting — preset names describe the scenario being tested
- No API surface growth — adding a new topology is adding a preset definition, not a new method
- Preset definitions live in one place, easy to review and understand

## Topology Definitions

### `default` (implicit when no `.topology()` call)

The current production-like setup:
- **fw-isp** (greenwave): ISP router on internal + isp-external. Port forwards to internal network.
- **fw-main** (iptables): Internal firewall on internal + dmz + app + secure. DNAT rules forward to zone machines.
- Two-layer NAT chain: internet → fw-isp → fw-main → target machine.

### `direct-internet`

fw-main has direct external access, no ISP router:
- **fw-main** (iptables): On internal + dmz + app + secure + isp-external. Has its own public IP.
- **No fw-isp**: Greenwave router removed from topology.
- Single-layer NAT: internet → fw-main → target machine.
- The iptables module detects it has external access and creates DNAT rules directly (no upstream delegation).

### `dual-firewall` (future)

Separate firewalls per zone group:
- **fw-dmz** (iptables): Manages dmz zone only, with external interface.
- **fw-internal** (iptables): Manages app + secure zones, behind fw-dmz.
- Tests zone isolation and multi-firewall delegation.

## Implementation Plan

### Phase 1: Refactor compose generator

Extract the hardcoded fw-main/fw-isp service definitions from `generateComposeYaml` into topology-specific functions. Each preset returns its set of infrastructure services.

```typescript
// In docker-compose-generator.ts
const TOPOLOGIES: Record<string, (config: NetworkConfig) => Record<string, unknown>> = {
  default: generateDefaultTopology,
  'direct-internet': generateDirectInternetTopology,
};
```

The generator calls the topology function to get infrastructure services, then adds target machines as before.

### Phase 2: NetworkBuilder `.topology()` method

Add `topology(name: string)` to `NetworkBuilder`. Passes the topology name through to `NetworkConfig`, which passes it to the compose generator.

### Phase 3: `direct-internet` topology

Define the `direct-internet` preset:
- fw-main gets isp-external interface (100.100.0.50 or takes over 100.100.0.100)
- fw-isp and greenwave simulator are omitted
- fw-main's routing script handles external traffic directly
- Management machine's default route goes to fw-main instead of fw-isp

### Phase 4: iptables module `has_external` detection

The iptables module's `exposeService` currently always delegates to an upstream firewall. For `direct-internet`, it needs to detect that it HAS an external interface and create port forwards directly.

Detection approach: the machine's interfaces (from `detectNetworkInterfaces`) include an interface on a non-internal zone. If any interface is on `external` or `isp-external` (i.e., not internal/dmz/app/secure), the firewall has external access.

This is already captured in the capability data:
```yaml
provides:
  capabilities:
    - name: firewall
      data:
        has_external: true  # Set when machine has an external interface
```

The `createFirewall` factory in `firewall-functions.ts` checks `has_external` and skips upstream delegation when true.

### Phase 5: Implement `caddy-direct-internet.test.ts`

```typescript
it('deploys caddy without greenwave when fw-main has direct internet', async () => {
  net = await network()
    .topology('direct-internet')
    .dmz({ caddy: '10.0.10.10' })
    .start();

  // No greenwave module needed — fw-main handles everything
  await net.celilo('machine add 192.168.0.254 --ssh-user root --earmark iptables');
  await net.celilo('machine add 10.0.10.10 --ssh-user root');

  await net.celilo('module import /celilo/modules/namecheap');
  await net.celilo('module import /celilo/modules/iptables');
  await net.celilo('module import /celilo/modules/caddy');

  // No greenwave secrets needed
  await net.celilo(`module config set namecheap domains '["iamtheinternet.org"]'`);
  await net.celilo(
    `module secret set namecheap ddns_passwords '{"iamtheinternet.org":"test123"}'`,
  );
  await net.celilo('module config set iptables nat_ip 192.168.0.253');
  await net.celilo('module config set caddy hostname www');
  await net.celilo('module config set caddy acme_ca https://acme-v02.api.letsencrypt.org/dir');

  // Deploy without greenwave
  const namecheap = await net.celilo('module deploy namecheap --no-interactive');
  expect(namecheap.exitCode).toBe(0);

  const iptables = await net.celilo('module deploy iptables');
  expect(iptables.exitCode).toBe(0);

  const caddy = await net.celilo('module deploy caddy --no-interactive', 180_000);
  expect(caddy.exitCode).toBe(0);

  // Verify: no iptables rules on fw-isp (it doesn't exist)
  // Verify: DNAT rules on fw-main's external interface
  const fwMainRules = await net.exec('fw-main', 'iptables -t nat -L PREROUTING -n');
  expect(fwMainRules.stdout).toContain('DNAT');
  expect(fwMainRules.stdout).toContain('10.0.10.10');

  // Verify: HTTPS works
  await net.waitFor(async () => {
    const result = await net.exec('caddy', 'find /var/lib/caddy -name "*.crt" 2>/dev/null');
    return result.stdout.trim().length > 0;
  }, 60_000, 'ACME certificate');

  const curl = await net.exec('fw-ext',
    'curl -s --cacert /usr/local/share/ca-certificates/pebble-acme-root.crt https://www.iamtheinternet.org');
  expect(curl.stdout).toContain('Caddy reverse proxy is running');
});
```

## Fixed Infrastructure (always present regardless of topology)

These machines are north of fw-ext and remain constant:
- **fw-ext**: Edge router + Squid proxy
- **comcast-resolver**: DNS resolver
- **root-dns**, **tld-dns**, **namecheap-dns**: DNS hierarchy
- **letsencrypt**: Pebble ACME server
- **apt-cache**: Package proxy
- **management**: Celilo CLI

Only the infrastructure south of fw-ext changes per topology.
