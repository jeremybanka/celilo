# Network Test Harness: Simulated Internet for E2E Testing

## Context

Conductor needs end-to-end testing that exercises the full deployment flow: importing modules, configuring DNS, setting up firewalls, deploying services, and obtaining TLS certificates. Unit and integration tests validate individual components, but cannot test the real interactions between SSH, Ansible, iptables, DNS resolution, and ACME certificate issuance.

The solution is a Docker-based simulated internet: a docker-compose environment with real routing, real DNS hierarchy, and service simulators that behave like Namecheap, the ISP router, and Let's Encrypt. Conductor runs inside this simulated network and deploys to Docker containers as if they were real machines.

An example of this approach exists at `example-e2e-test-env/` with 77 containers and 34 networks. Our version is focused and minimal: ~15 containers, 6 networks, targeted at testing conductor's deployment flows.

## Network Topology

```
                        ┌─────────────────────────────────────────────────┐
                        │           internet-external (2.0.0.0/24)        │
                        │                                                 │
                        │  root-dns    tld-dns    namecheap-dns  letsencrypt│
                        │  2.0.0.53    2.0.0.54   2.0.0.55      2.0.0.100 │
                        │                                                 │
                        │              fw-ext: 2.0.0.1                    │
                        └──────────────────┬──────────────────────────────┘
                                           │
                        ┌──────────────────┴──────────────────────────────┐
                        │           isp-external (1.1.1.0/24)             │
                        │                                                 │
                        │  fw-ext       comcast-resolver    fw-isp        │
                        │  1.1.1.101    1.1.1.1             1.1.1.100     │
                        └──────────────────┬──────────────────────────────┘
                                           │
                        ┌──────────────────┴──────────────────────────────┐
                        │           internal (192.168.0.0/24)             │
                        │                                                 │
                        │  fw-isp       management          fw-main       │
                        │  192.168.0.1  192.168.0.100       192.168.0.254 │
                        └───────────────────────────┬─────────────────────┘
                                    ┌───────────────┼───────────────┐
                    ┌───────────────┴──┐   ┌───────┴────────┐  ┌───┴──────────────┐
                    │  dmz             │   │  app            │  │  secure           │
                    │  10.0.10.0/24    │   │  10.0.20.0/24   │  │  10.0.30.0/24     │
                    │                  │   │                 │  │                   │
                    │  fw-main:        │   │  fw-main:       │  │  fw-main:         │
                    │  10.0.10.1       │   │  10.0.20.1      │  │  10.0.30.1        │
                    │                  │   │                 │  │                   │
                    │  [test machines] │   │  [test machines]│  │  [test machines]  │
                    └──────────────────┘   └─────────────────┘  └───────────────────┘
```

## Machine Inventory

### Fixed Infrastructure (always present)

| Machine | Networks | IPs | Role |
|---------|----------|-----|------|
| **management** | internal | 192.168.0.100 | Runs conductor CLI, bun, ansible, SSH client |
| **fw-main** | internal, dmz, app, secure | 192.168.0.254, 10.0.10.1, 10.0.20.1, 10.0.30.1 | iptables firewall (managed by conductor) |
| **fw-isp** | internal, isp-external | 192.168.0.1, 1.1.1.100 | Greenwave router simulator |
| **fw-ext** | isp-external, internet-external | 1.1.1.101, 2.0.0.1 | Simple router between ISP and internet |
| **comcast-resolver** | isp-external | 1.1.1.1 | Unbound recursive DNS resolver |
| **root-dns** | internet-external | 2.0.0.53 | Knot authoritative DNS for `.` root zone |
| **tld-dns** | internet-external | 2.0.0.54 | Knot authoritative DNS for `.com` TLD |
| **namecheap-dns** | internet-external | 2.0.0.55 | Knot DNS for `iamtheinternet.com` + DDNS API simulator |
| **letsencrypt** | internet-external | 2.0.0.100 | Pebble ACME test server |

### Dynamic Test Machines (per-test)

Added via the test API builder pattern (e.g., `network().dmz({ caddy: '10.0.10.10' }).start()`). Each is an Ubuntu container with sshd, placed on the appropriate zone network. Examples:

| Name | Network | IP | Purpose |
|------|---------|-----|---------|
| caddy | dmz | 10.0.10.10 | Caddy reverse proxy deployment target |
| idp | app | 10.0.20.100 | Identity provider deployment target |
| db | secure | 10.0.30.50 | Database deployment target |

## Design Decisions

### 1. Management Machine Runs Conductor (Not Host)

Conductor runs inside the `management` container (192.168.0.100), not on the host machine.

**Why:**
- Conductor SSH's into machines using the simulated network. Running on host would require port-mapping gymnastics for every target machine.
- The management container has realistic routing: internet traffic goes through fw-isp → fw-ext, just like a real home lab.
- DNS resolution goes through the simulated chain (comcast-resolver → root → tld → authoritative).
- Isolation: tests can't accidentally affect the host system.

**How:**
- Conductor source tree is **bind-mounted read-only** at `/conductor` — no image rebuild when code changes.
- `bun install` output cached in a Docker named volume.
- Conductor DB lives in a separate volume, destroyed on `compose down`.

### 2. Simulators

#### Namecheap Dynamic DNS Simulator

Runs alongside Knot DNS on `namecheap-dns` (2.0.0.55). A Bun HTTP server on port 8080.

**API:** `GET /update?host=<host>&domain=<domain>&password=<password>&ip=<ip>`

When called:
1. Validates password against test credential (`test123`)
2. Updates the `iamtheinternet.com` zone file on disk (add/update A record)
3. Increments SOA serial
4. Signals Knot to reload: `knotc zone-reload iamtheinternet.com`
5. Returns XML matching real Namecheap response format

**DNS routing for `dynamicdns.park-your-domain.com`:** The register-host.ts code uses a hardcoded URL. Rather than modifying conductor code, the DNS chain resolves this naturally:
- `com.` zone delegates `park-your-domain.com` to namecheap-dns
- namecheap-dns serves a `park-your-domain.com` zone with `dynamicdns IN A 2.0.0.55`

**HTTPS handling:** The real endpoint uses HTTPS. We add a one-line environment variable override to `register-host.ts`:
```typescript
const DDNS_ENDPOINT = process.env.DDNS_ENDPOINT || 'https://dynamicdns.park-your-domain.com/update';
```
Test harness sets `DDNS_ENDPOINT=http://dynamicdns.park-your-domain.com:8080/update`.

#### Greenwave Router Simulator

Runs on `fw-isp` (192.168.0.1 / 1.1.1.100). A Bun HTTPS server on port 443 with self-signed TLS.

Implements the C4000XG REST API subset used by conductor's greenwave module:
- `POST /cgi/cgi_action` — Login (returns session cookie) and logout
- `GET /cgi/cgi_get?Object=...` — Read config (public IP, port mappings)
- `POST /cgi/cgi_set` — Add/remove port forward rules

When a port forward is added, the simulator **actually executes iptables commands** on the container, making the forwarding functional in the simulated network.

#### Let's Encrypt Simulator (Pebble)

Uses **Pebble** — the official ACME test server from Let's Encrypt. Pebble is a single Go binary in a Docker image (`letsencrypt/pebble`), configured with one JSON file, started with one flag. No custom code, no build steps. The alternative — building a custom ACME server — would require implementing the full ACME protocol (account creation, order flow, challenge validation, certificate signing with a custom CA), which is several hundred lines of crypto-heavy code. Pebble does all of this out of the box.

**Key config:** Pebble's `-dnsserver` flag points to `1.1.1.1:53` (comcast-resolver), so HTTP-01 challenge validation resolves through the full simulated DNS chain. Pebble reaches the resolver via fw-ext routing between internet-external and isp-external. Pebble is configured to listen on port 443 (standard HTTPS) so no special port mapping is needed.

**Caddy integration:** Rather than overriding Caddy's ACME URL, we use DNS to make the real Let's Encrypt hostname resolve to our Pebble instance. The simulated DNS includes: `acme-v02.api.letsencrypt.org IN A 2.0.0.100`. This way Caddy uses its default ACME configuration with zero changes.

**Pebble CA trust:** Pebble ships with a known test CA certificate at a fixed path in its Docker image. All Dockerfiles that need TLS verification (target machines, fw-ext, etc.) copy this CA cert and run `update-ca-certificates` during build. This makes `curl https://...` work without `-k` flags.

### 3. Test API

```typescript
import { network, type NetworkHandle } from '../src/network-builder';

describe('caddy full deployment', () => {
  let net: NetworkHandle;

  afterAll(async () => {
    await net?.stop();
  });

  it('deploys caddy with HTTPS via simulated internet', async () => {
    // Build and start the network with a caddy machine in the DMZ
    net = await network()
      .dmz({ caddy: '10.0.10.10' })
      .start();

    // Register machines with conductor
    await net.conductor('machine add 10.0.10.10 --ssh-user root --ssh-key /root/.ssh/id_ed25519');

    // Import and configure modules
    await net.conductor('module import /conductor/modules/namecheap');
    await net.conductor('module import /conductor/modules/iptables');
    await net.conductor('module import /conductor/modules/caddy');

    // Deploy (triggers full chain: DDNS → firewall → ACME → HTTPS)
    await net.conductor('module deploy namecheap');
    await net.conductor('module deploy iptables');
    await net.conductor('module deploy caddy');

    // Verify: HTTPS accessible from outside (DNS resolves naturally, Pebble CA trusted)
    const html = await net.exec('fw-ext', 'curl https://www.iamtheinternet.com');
    expect(html).toContain('Caddy');
  }, 180_000); // 3-minute timeout for full deployment
});
```

**NetworkHandle interface:**

```typescript
interface NetworkHandle {
  /** Run a conductor CLI command on the management machine */
  conductor(cmd: string): Promise<ExecResult>;

  /** Execute an arbitrary command in any container */
  exec(container: string, cmd: string): Promise<ExecResult>;

  /** Resolve a DNS name from the management machine */
  dig(name: string): Promise<string>;

  /** Wait for a condition with timeout */
  waitFor(check: () => Promise<boolean>, timeoutMs: number, label: string): Promise<void>;

  /** Tear down the entire network */
  stop(): Promise<void>;
}
```

**Fixtures for common scenarios:**

```typescript
// Pre-built configurations
export const CADDY_DEPLOYMENT = () => network().dmz({ caddy: '10.0.10.10' });
export const FULL_STACK = () => network()
  .dmz({ caddy: '10.0.10.10' })
  .app({ idp: '10.0.20.100' })
  .secure({ db: '10.0.30.50' });
```

### 4. Things Not to Forget

- **Python3 on target machines:** Ansible requires Python on targets. All target-machine Dockerfiles include `python3`.
- **SSH key distribution:** A single ed25519 keypair is generated once and shared via a Docker named volume. Management gets the private key; all SSH-enabled machines get the public key in `authorized_keys`.
- **DNS resolver for all machines:** All machines (except DNS servers themselves) set `/etc/resolv.conf` to `nameserver 1.1.1.1`. The comcast-resolver is reachable via the routing chain.
- **No test parallelism:** Fixed network CIDRs mean only one test network can run at a time. Tests run sequentially. This is acceptable for E2E tests.
- **Docker image caching:** Images are built once and cached. Only simulator code changes require rebuilds (management uses bind mount, so conductor code changes are free).
- **`ip_masquerade: false`:** All Docker networks disable IP masquerade to prevent Docker from adding NAT rules that would bypass the simulated routing.
- **Container capabilities:** Routers/firewalls need `NET_ADMIN`, `SYS_ADMIN` and `net.ipv4.ip_forward=1`. Target machines need `NET_ADMIN` for route manipulation.
- **ACME via DNS interception:** Instead of overriding Caddy's ACME URL, we make `acme-v02.api.letsencrypt.org` resolve to Pebble (2.0.0.100) in our simulated DNS. Caddy uses its default Let's Encrypt config with zero changes. Pebble listens on port 443 to match the real endpoint.
- **Pebble CA trust:** Pebble's test CA cert is baked into all Docker images via `update-ca-certificates`. No `-k` flags needed anywhere.

**Complete DNS entries required:**

| Record | Type | Value | Purpose |
|--------|------|-------|---------|
| `iamtheinternet.com` | NS | `ns1.iamtheinternet.com` (2.0.0.55) | Domain delegation to namecheap-dns |
| `www.iamtheinternet.com` | A | [DDNS-managed] | Caddy's hostname (set by namecheap module) |
| `dynamicdns.park-your-domain.com` | A | 2.0.0.55 | Namecheap DDNS API endpoint |
| `acme-v02.api.letsencrypt.org` | A | 2.0.0.100 | Let's Encrypt → Pebble interception |
| `acme-staging-v02.api.letsencrypt.org` | A | 2.0.0.100 | Staging endpoint (optional) |

## Directory Structure

```
conductor/e2e/
  package.json
  tsconfig.json
  docker/
    Dockerfile.management
    Dockerfile.firewall
    Dockerfile.greenwave-sim
    Dockerfile.router
    Dockerfile.resolver
    Dockerfile.authoritative-dns
    Dockerfile.namecheap-dns
    Dockerfile.letsencrypt
    Dockerfile.target-machine
  simulators/
    greenwave/
      server.ts
      state.ts
      types.ts
    namecheap-ddns/
      server.ts
      zone-updater.ts
      types.ts
  config/
    dns/
      root.zone
      com.zone
      iamtheinternet.com.zone
      park-your-domain.com.zone
      knot-root.conf
      knot-tld.conf
      knot-namecheap.conf
    resolver/
      unbound.conf
      root.hints
    ssh/
      generate-keys.sh
    routing/
      management-routes.sh
      fw-main-routes.sh
      fw-isp-routes.sh
      fw-ext-routes.sh
      resolver-routes.sh
      dns-routes.sh
      target-routes.sh
    pebble/
      pebble-config.json
  src/
    types.ts
    network-builder.ts
    docker-compose-generator.ts
    container-manager.ts
    readiness.ts
    fixtures.ts
  tests/
    smoke.test.ts
    namecheap-ddns.test.ts
    greenwave-port-forward.test.ts
    machine-add.test.ts
    caddy-deploy.test.ts
    iptables-deploy.test.ts
```

## DNS Zone Hierarchy

```
. (root-dns: 2.0.0.53)
├── com. (tld-dns: 2.0.0.54)
│   ├── iamtheinternet.com. (namecheap-dns: 2.0.0.55)
│   │   └── www.iamtheinternet.com. → [DDNS-managed A record]
│   └── park-your-domain.com. (namecheap-dns: 2.0.0.55)
│       └── dynamicdns.park-your-domain.com. → 2.0.0.55
└── org. (tld-dns: 2.0.0.54)
    └── letsencrypt.org. (tld-dns: 2.0.0.54)
        └── acme-v02.api.letsencrypt.org. → 2.0.0.100
```

The `org.` zone and `letsencrypt.org.` entries are served by tld-dns (which handles both `.com` and `.org` TLDs) to intercept Let's Encrypt traffic and route it to Pebble.

Unbound resolver (comcast-resolver: 1.1.1.1) recursively resolves starting from root hints pointing to root-dns.

## Routing Summary

| From | To | Via |
|------|-----|------|
| management → dmz/app/secure | fw-main (192.168.0.254) | static route |
| management → internet | fw-isp (192.168.0.1) | default route |
| dmz/app/secure machines → internet | fw-main → fw-isp → fw-ext | default route chain |
| isp-external → internet | fw-ext (1.1.1.101) | default route |
| internet-external → internal | fw-ext → fw-isp → fw-main | static routes |

All firewalls/routers run `ip_forward=1` and `MASQUERADE` on their outbound interface.

## Implementation Phases

### Phase 1: Skeleton — Containers, Networks, Routing
- Dockerfiles, routing scripts, docker-compose generator
- Smoke test: all containers start, ping works across all networks

### Phase 2: DNS Chain
- Knot configs, zone files, unbound config, root hints
- Smoke test: `dig iamtheinternet.com @1.1.1.1` resolves from management

### Phase 3: Namecheap DDNS Simulator
- Bun HTTP server, zone updater, knot reload
- Test: DDNS update propagates through DNS chain

### Phase 4: Greenwave Router Simulator
- Bun HTTPS server implementing C4000XG REST API subset
- Test: port forward via API, curl reaches internal machine from outside

### Phase 5: Test API + Conductor Integration
- NetworkBuilder fluent API, CLIContext on management, readiness checks
- Test: `conductor machine add` via SSH to target machine

### Phase 6: Pebble (Let's Encrypt) Integration
- Pebble config, ACME CA override for Caddy
- Test: full caddy deployment with HTTPS certificate

### Phase 7: iptables Module Tests
- Cross-zone firewall rules via conductor
- Test: zone isolation works correctly

## Startup Sequence

1. **Build images** (cached, parallel)
2. **Start all containers** — fixed infrastructure and dynamic test machines together via `docker compose up -d`
3. **Wait for DNS convergence** — poll until `dig iamtheinternet.com @1.1.1.1` returns a result. This is the only readiness gate; everything else (SSH, routing) is expected to be ready by the time tests actually need it, since module import/config takes time.
4. **Initialize conductor** — `bun install` (cached in named volume), `system init --accept-defaults`
5. **Return NetworkHandle** to test

**Optional debugging mode:** If `VERIFY_ROUTING=1` is set, step 3 also pings all machines and verifies cross-network routing. This is off by default to keep startup fast.
