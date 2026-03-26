# ISP Router Plugin Design

## Context

With dns-external serving authoritative DNS and Caddy handling HTTPS with valid certificates, the final piece is routing internet traffic to the home lab. The ISP router (GreenWave C4000XG, provided by the ISP) sits at the edge of the home network and controls:

- **Port forwarding** — NAT rules routing external ports to internal servers
- **DHCP** — IP address assignment for the home network
- **DNS host mappings** — Local DNS overrides

The reference implementation (`reference_implementation/roles/isp_router/`) already automates this via the router's REST API. This design wraps it as a Conductor plugin.

**The critical flow this enables:**

1. Caddy plugin needs port 80/443 forwarded from the internet
2. Caddy asks `isp_router` capability to create port-forward rules
3. ISP router plugin creates the rules via its API
4. ISP router plugin reports the public IP address
5. Caddy tells dns-external to register `www.iamtheinternet.org → <public-ip>`
6. Internet traffic reaches Caddy, HTTPS works end-to-end

## User's Vision

```bash
# Deploy ISP router plugin (configures router access)
conductor plugin import plugins/isp-router
conductor plugin deploy isp-router

# Deploy Caddy — automatically:
#   1. Asks isp-router to forward ports 80/443
#   2. Gets public IP from isp-router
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

All interaction uses Ansible's `uri` module with session cookies, running locally from the management machine (which has network access to `192.168.0.1`).

### 2. Capability: `isp_router`

```yaml
provides:
  capabilities:
    - name: isp_router
      version: 1.0.0
      data:
        router_ip: $self:router_ip
        ansible_tasks: ansible/tasks/port-forward.yml
      functions:
        - get_public_ip
```

The capability provides:
- **Ansible tasks** for managing port forwards (same pattern as dns_registrar)
- **`get_public_ip` function** — callable from other plugins' hooks to discover the WAN IP

### 3. Public IP Discovery

The router knows its WAN IP. The plugin queries it via the API:

```
GET /cgi/cgi_get?Object=Device.IP.Interface.1.IPv4Address.1.&SessionId=...
```

This returns the public IP assigned by the ISP. The `get_public_ip` capability function wraps this so other plugins can call it:

```typescript
// In caddy's post-deploy hook:
const router = context.capabilities.isp_router;
const publicIp = await router.getPublicIp();
// → "73.42.xxx.xxx"
```

### 4. Port Forwarding via Ansible Tasks

Like dns_registrar provides Ansible tasks for NS records, isp_router provides Ansible tasks for port forwarding. The consumer plugin (Caddy) passes:

- `port_forwards` — list of `{ external_port, internal_port, internal_ip, protocol, description }`

The Ansible tasks handle:
- Reading current port forwards from the router
- Adding only new rules (idempotent)
- Tracking rule origin with `X_GWS_Via: "Ansible"` to avoid conflicting with UPnP rules
- Not removing rules it didn't create

### 5. DNS A Record Registration

After port forwarding is set up, Caddy needs to register `www.iamtheinternet.org` pointing to the public IP. This is a new cross-plugin interaction:

```
Caddy → isp_router.getPublicIp() → "73.42.xxx.xxx"
Caddy → dns_external (Ansible tasks) → register A record at Knot DNS
```

The dns-external plugin's Knot DNS server needs to accept dynamic DNS updates for A records (already configured via TSIG ACL). The Caddy Ansible tasks can use `nsupdate` to add the A record:

```yaml
- name: Register www A record at DNS server
  ansible.builtin.shell: |
    nsupdate -y hmac-sha256:{{ tsig_key_name }}:{{ tsig_secret }} <<EOF
    server {{ dns_server_ip }}
    zone {{ primary_domain }}.
    update delete www.{{ primary_domain }}. A
    update add www.{{ primary_domain }}. 300 A {{ public_ip }}
    send
    EOF
```

### 6. Plugin Structure

```
conductor/plugins/isp-router/
├── manifest.yml
├── schema/
│   ├── user_config.json
│   └── secrets.json
├── ansible/
│   ├── tasks/
│   │   └── port-forward.yml      # Ansible tasks for port forwarding (capability-provided)
│   └── roles/
│       └── isp_router/           # Full role from reference implementation
│           ├── defaults/main.yml
│           ├── tasks/
│           │   ├── main.yml
│           │   ├── auth.yml
│           │   ├── dhcp.yml
│           │   ├── dns.yml
│           │   └── port_forwarding.yml
│           └── README.md
└── scripts/
    ├── validate-config.ts        # Validates router connectivity + credentials
    ├── get-public-ip.ts          # Capability function: query WAN IP
    └── health-check.ts           # Verify router accessible + port forwards active
```

### 7. Manifest

```yaml
id: isp-router
name: ISP Router (GreenWave C4000XG)
version: 1.0.0
description: Manages ISP router port forwarding and network configuration via REST API.

provides:
  capabilities:
    - name: isp_router
      version: 1.0.0
      data:
        router_ip: $self:router_ip
        ansible_tasks: ansible/tasks/port-forward.yml
      functions:
        - get_public_ip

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

### 8. Config-Only Plugin (No Infrastructure)

The ISP router already exists — we don't create it with Terraform. This plugin only stores credentials and provides capabilities. Like namecheap, it's a config-only plugin with no `resources.machine` section.

### 9. Caddy Integration

Caddy's manifest adds:

```yaml
requires:
  capabilities:
    - name: isp_router
      version: 1.0.0

variables:
  uses:
    - name: router_ip
      source: capability
      from: isp_router.router_ip
    - name: router_ansible_tasks
      source: capability
      from: isp_router.ansible_tasks
```

Caddy's Ansible tasks include the router's port-forward tasks, then register the DNS A record:

```yaml
# In caddy's configure_network.yml
- name: Set up port forwarding
  ansible.builtin.include_tasks: "{{ router_tasks_path }}/port-forward.yml"
  vars:
    port_forwards:
      - external_port: 80
        internal_port: 80
        internal_ip: "{{ container_ip }}"
        protocol: TCP
        description: "Caddy HTTP"
      - external_port: 443
        internal_port: 443
        internal_ip: "{{ container_ip }}"
        protocol: TCP
        description: "Caddy HTTPS"

- name: Register www A record
  ansible.builtin.shell: |
    nsupdate -y hmac-sha256:{{ tsig_key_name }}:{{ tsig_secret }} <<EOF
    server {{ dns_server_ip }}
    zone {{ primary_domain }}.
    update delete www.{{ primary_domain }}. A
    update add www.{{ primary_domain }}. 300 A {{ public_ip }}
    send
    EOF
```

### 10. Authentication Flow

Same pattern as the reference implementation:

1. POST to `/cgi/cgi_action` with username/password
2. Extract `Session-Id` cookie from response
3. Use cookie for all subsequent API calls
4. Logout on completion

The `validate_config` hook tests this flow to verify credentials work.

## Implementation Plan

### Phase 1: ISP Router Plugin

- Create plugin with manifest, schemas, scripts
- Implement `validate_config` hook (test router connectivity)
- Implement `get_public_ip` capability function
- Create port-forward Ansible tasks from reference implementation
- Implement `health_check` hook

### Phase 2: Caddy Integration

- Update Caddy manifest to require `isp_router` capability
- Add Caddy Ansible tasks for port forwarding and DNS A record registration
- Test full flow: deploy Caddy → port forward → DNS → certificate → HTTPS

### Phase 3: Health Check

- ISP router: verify router accessible, port forwards active, public IP reachable
- Caddy: verify HTTPS working, certificate valid, port forwards in place

## Risks and Mitigations

**Risk: Router firmware updates break API**
- Mitigation: ISP firmware updates are rare. Pin API object paths in Ansible tasks.

**Risk: Single session limit on router**
- Mitigation: Always logout after operations. Add retry with delay if session conflict.

**Risk: Public IP changes (dynamic IP from ISP)**
- Mitigation: Health check detects IP change. Re-run Caddy deploy to update DNS. Future: scheduled health checks catch this automatically.

**Risk: Port forwarding conflicts with UPnP**
- Mitigation: Reference implementation tracks rule origin (`X_GWS_Via`). Only manages Ansible-created rules.

## Success Criteria

- [ ] ISP router plugin imports and deploys (validates credentials)
- [ ] `get_public_ip` capability function returns WAN IP
- [ ] Port forward Ansible tasks create rules on router
- [ ] Caddy deploy creates port forwards + registers DNS A record
- [ ] `curl https://www.iamtheinternet.org` works from the internet
- [ ] Health checks verify router access, port forwards, and DNS resolution
