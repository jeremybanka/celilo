# Zone Lifecycle Design

## Context

Zones are network segments that exist as infrastructure — VLANs, subnets, routing domains. They're configured during system init and Proxmox service setup.

**Firewalls do NOT create zones.** Firewalls connect zones to each other. Without a firewall, a zone is isolated — you can deploy services to it, but they can't communicate with services in other zones.

## Current Model (Correct)

```
system init → configures zone network details (subnet, gateway, VLAN)
proxmox service → deploys containers to any configured zone
firewall plugin → connects zones (enables cross-zone traffic)
```

A service deployed to the DMZ zone works fine in isolation. It only needs a firewall when it wants to:
- Receive traffic from another zone (port forwarding)
- Send traffic to another zone (cross-zone access)
- Be exposed to the internet (recursive firewall chain)

## What the Firewall Plugin Needs

When the iptables firewall is deployed, it needs to know:

1. **Which pre-existing zones it has interfaces on** — selected from the zones already configured in the system
2. **Its IP address on each zone** — the firewall's interface address on that network

It does NOT need subnet, gateway, or VLAN details — those already exist in system config.

### Interview Flow

```
◆  Which zones does this firewall have interfaces on?
│  ● dmz       (10.0.10.0/24)
│  ● app       (10.0.20.0/24)
│  ● secure    (10.0.30.0/24)
│  ● internal  (192.168.0.0/24)
│
◇  Firewall IP on dmz (10.0.10.0/24):
│  10.0.10.1
│
◇  Firewall IP on app (10.0.20.0/24):
│  10.0.20.1
│
◇  Firewall IP on secure (10.0.30.0/24):
│  10.0.30.1
│
◇  Firewall IP on internal (192.168.0.0/24):
│  192.168.0.254
```

The zone multi-select shows zones from system config with their subnets as hints, so the user knows what they're selecting.

## `exposeService()` Behavior

When a plugin calls `firewall.exposeService()`:

- **Firewall exists for that zone** → creates NAT rules, delegates upstream if needed
- **No firewall for that zone** → fails with clear error: "No firewall provides connectivity for the dmz zone. Deploy a firewall plugin with an interface on dmz."
- **Firewall exists but no upstream path to external** → fails: "Firewall can route within dmz but has no path to the internet."

The service is still deployed and running — it just can't be exposed externally until firewalls are in place.

## What Changes

### Firewall Plugin Interview
- Multi-select from zones in system config (not a freeform list)
- Per-zone: ask for firewall's IP on that zone
- Register as `firewall` capability for selected zones

### System Init
- **No changes needed** — zone configuration stays as-is
- Zones are infrastructure, firewalls are connectivity

### Proxmox Service
- **No changes needed** — can deploy to any configured zone regardless of firewalls

## Implementation

### Phase 1: Firewall Zone Interview

Update iptables `validate_config`:
1. Read zones from system config
2. Show multi-select with zone names + subnets as hints
3. For each selected zone, prompt for firewall's IP on that zone
4. Store per-zone firewall IPs in plugin config
5. Register `firewall` capability for selected zones

### Phase 2: Zone-Aware Capability Lookup

The capability loader already supports zone-scoped capabilities. When Caddy (in dmz) calls `firewall.exposeService()`, the loader finds the firewall providing the `dmz` zone.

This is already implemented — just needs the iptables plugin to register with the correct zones from the interview.

## Success Criteria

- [ ] iptables interview shows zones from system config with subnet hints
- [ ] User selects which zones the firewall connects
- [ ] Per-zone firewall IP collected and stored
- [ ] Firewall capability registered for selected zones
- [ ] `exposeService()` works when firewall exists, fails clearly when it doesn't
