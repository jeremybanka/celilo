# ISP Router Plugin Design

## Context

With dns-external serving authoritative DNS and Caddy handling HTTPS with valid certificates, the final piece is routing internet traffic to the home lab. The ISP router (GreenWave C4000XG, provided by the ISP) sits at the edge of the home network and controls:

- **Port forwarding** — NAT rules routing external ports to internal servers
- **DHCP** — IP address assignment for the home network
- **DNS host mappings** — Local DNS overrides

The reference implementation (`reference_implementation/roles/isp_router/`) already automates this via the router's REST API. This design wraps it as the `greenwave` plugin providing the `isp_router` capability.

**The critical flow this enables:**

1. Caddy plugin needs port 80/443 forwarded from the internet
2. Caddy asks `isp_router` capability to create port-forward rules
3. The greenwave plugin creates the rules via the router's REST API
4. The greenwave plugin reports the public IP address
5. Caddy tells dns-external to register `www.iamtheinternet.org → <public-ip>`
6. Internet traffic reaches Caddy, HTTPS works end-to-end

## User's Vision

```bash
# Deploy greenwave plugin (configures router access)
conductor plugin import plugins/greenwave
conductor plugin deploy greenwave

# Deploy Caddy — automatically:
#   1. Asks isp_router to forward ports 80/443
#   2. Gets public IP from isp_router
#   3. Registers www A record at Knot DNS
#   4. Obtains Let's Encrypt certificate
conductor plugin deploy caddy
```

No manual router configuration. No manual DNS records. The full chain is automated.

## Design Decisions

### 1. Router Access: REST API, Not SSH

The GreenWave C4000XG has a heavily restricted SSH shell (chrooted BusyBox, no config access). The REST API via HTTPS provides full configuration:

- `/cgi/cgi_action` — Authentication (returns session cookie)
- `/cgi/cgi_get` — Read configuration objects
- `/cgi/cgi_set` — Modify configuration objects

All interaction uses the router's REST API from the management machine.

### 2. Capability: `isp_router`

```yaml
provides:
  capabilities:
    - name: isp_router
      version: 1.0.0
      data:
        router_ip: $self:router_ip
      functions:
        - get_public_ip
        - add_port_forward
        - list_port_forwards
```

The capability provides:
- **`get_public_ip()`** — Query the router's WAN interface for the ISP-assigned public IP
- **`add_port_forward(opts)`** — Create a port forward rule on the router
- **`list_port_forwards()`** — List current port forward rules (for conflict detection)

### 3. Public IP Discovery

The router knows its WAN IP. The plugin queries it via the API:

```
GET /cgi/cgi_get?Object=Device.IP.Interface.1.IPv4Address.1.&SessionId=...
```

The `get_public_ip` capability function wraps this so other plugins can call it from hooks:

```typescript
// In caddy's hook:
const router = context.capabilities.isp_router;
const publicIp = await router.getPublicIp();
// → "73.42.xxx.xxx"
```

### 4. Port Forwarding and DNS: TypeScript Hooks, Not Ansible

**Key constraint:** The Caddy LXC container is on the DMZ network (10.0.10.x) and cannot reach the router at 192.168.0.1. Only the management machine (192.168.0.103) has access to the router.

Therefore, port forwarding and DNS A record registration must happen as **TypeScript hooks running on the management machine**, not as Ansible tasks running on the Caddy LXC.

The flow:

```
1. Caddy deploy: Terraform creates LXC, Ansible configures Caddy
2. [HOOK] container_created on greenwave plugin:
   - Login to router API
   - Create port forward rules (80→Caddy, 443→Caddy)
   - Query public IP
   - Return { public_ip, port_forwards }
3. [HOOK] container_created on Caddy itself (or post-deploy):
   - Use public IP + dns_external TSIG to register A record via nsupdate
   - Or: call dns_external capability function to register the record
```

This matches the pattern established with namecheap: the management machine runs hooks that interact with external services (router API, DNS API) on behalf of the deployed infrastructure.

### 5. User-Configured Port Forwards

The greenwave plugin should support additional port forwards configured directly by the user, not just those requested by other plugins:

```yaml
# During plugin config or via conductor plugin config
port_forwards:
  - external_port: 25
    internal_port: 25
    internal_ip: 192.168.0.252
    protocol: TCP
    description: "Mail Server SMTP"
  - external_port: 51820
    internal_port: 51820
    internal_ip: 192.168.0.254
    protocol: UDP
    description: "WireGuard VPN"
```

These are stored in `plugin_configs` and applied during deploy alongside capability-requested forwards.

### 6. Conflict Detection

Before applying port forwards, the plugin validates:
- No two rules use the same external port + protocol
- No conflicts between user-configured and capability-requested forwards
- Warns about existing rules on the router that weren't created by Ansible

```typescript
function validatePortForwards(
  userForwards: PortForward[],
  capabilityForwards: PortForward[],
  routerForwards: PortForward[],
): ValidationResult {
  const all = [...userForwards, ...capabilityForwards];
  // Check for duplicate external_port + protocol
  // Check for conflicts with existing router rules (non-Ansible)
}
```

### 7. Plugin Structure

```
conductor/plugins/greenwave/
├── manifest.yml
├── schema/
│   ├── user_config.json
│   └── secrets.json
├── scripts/
│   ├── validate-config.ts        # Validates router connectivity + credentials
│   ├── router-api.ts             # Shared router API client (auth, get, set)
│   ├── port-forward.ts           # Capability function: add/list port forwards
│   ├── get-public-ip.ts          # Capability function: query WAN IP
│   └── health-check.ts           # Verify router accessible + port forwards active
└── README.md
```

### 8. Manifest

```yaml
id: greenwave
name: GreenWave C4000XG ISP Router
version: 1.0.0
description: Manages ISP router port forwarding and network configuration via REST API.

provides:
  capabilities:
    - name: isp_router
      version: 1.0.0
      data:
        router_ip: $self:router_ip
      functions:
        - get_public_ip
        - add_port_forward
        - list_port_forwards

requires:
  capabilities: []

variables:
  declares:
    - name: router_ip
      type: string
      required: true
      description: Router management IP address
      source: user
      default: "192.168.0.1"

    - name: port_forwards
      type: array
      required: false
      description: User-configured port forwarding rules
      source: user
      default: []

  uses: []

secrets:
  declares:
    - name: router_username
      type: string
      required: true
      description: Router admin username
      sensitive: true

    - name: router_password
      type: string
      required: true
      description: Router admin password
      sensitive: true

hooks:
  validate_config:
    script: ./scripts/validate-config.ts
    timeout: 15000
  health_check:
    script: ./scripts/health-check.ts
    timeout: 15000
```

### 9. Config-Only Plugin (No Infrastructure)

The ISP router already exists — we don't create it with Terraform. This plugin only stores credentials and provides capabilities. Like namecheap, it's a config-only plugin with no `resources.machine` section.

### 10. Caddy Integration

When Caddy deploys, the deploy flow invokes `container_created` hooks on capability providers. The greenwave plugin's hook:

1. Logs into the router API
2. Creates port forward rules for the requesting plugin (Caddy ports 80/443 → Caddy container IP)
3. Queries the public IP
4. Returns `{ public_ip }` as hook output

Then Caddy (or a post-deploy hook) uses the public IP to register the DNS A record at Knot DNS via `nsupdate` with TSIG credentials.

### 11. Authentication Flow

Same pattern as the reference implementation:

1. POST to `/cgi/cgi_action` with username/password → session cookie
2. Use cookie for all subsequent API calls
3. Logout on completion (always, even on error)

The `validate_config` hook tests this flow to verify credentials work.

## Implementation Plan

### Phase 1: Greenwave Plugin

- Create plugin with manifest, schemas, scripts
- Implement router API client (auth, get, set, logout)
- Implement `validate_config` hook (test connectivity)
- Implement `get_public_ip` capability function
- Implement `add_port_forward` / `list_port_forwards` capability functions
- Implement `health_check` hook
- Support user-configured port forwards with conflict detection

### Phase 2: Caddy Integration

- Add `container_created` hook to greenwave for port forwarding
- Update Caddy to register DNS A record with public IP (hook or Ansible)
- Test full flow: deploy Caddy → port forward → DNS → certificate → HTTPS

### Phase 3: Health Checks

- Greenwave: router accessible, port forwards active, public IP reachable
- Caddy: HTTPS working, certificate valid, DNS resolving correctly

## Risks and Mitigations

**Risk: Single session limit on router**
- Mitigation: Always logout after operations. Add retry with delay if session conflict.

**Risk: Public IP changes (dynamic IP from ISP)**
- Mitigation: Health check detects IP change. Re-run Caddy deploy to update DNS. Future: scheduled health checks catch this automatically.

**Risk: Port forwarding conflicts with UPnP**
- Mitigation: Reference implementation tracks rule origin (`X_GWS_Via`). Only manages Ansible-created rules.

## Success Criteria

- [x] Greenwave plugin imports and deploys (validates credentials)
- [x] `get_public_ip` capability function returns WAN IP (203.0.113.10)
- [x] Port forward listing works (parses all existing rules correctly)
- [x] Conflict detection works (detects existing rules, reports clearly)
- [x] Port forward add API call format matches reference implementation
- [ ] Port forward add actually creates rules — BLOCKED: router silently rejects forwards to IPs outside its subnet (10.0.10.x). Caddy is on DMZ VLAN, router only forwards to 192.168.0.x. Requires network architecture change.
- [x] Caddy on_install registers DNS A record (www.iamtheinternet.org → 203.0.113.10 via nsupdate)
- [ ] `curl https://www.iamtheinternet.org` works from the internet — BLOCKED by port forwarding
- [x] Health checks verify router access, public IP, and port forwards
- [ ] User-configured port forwards — not yet implemented (design complete)
