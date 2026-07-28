## Context

Zones are enumerated from `network.<zone>.subnet` in system config. Two consumers read that enumeration, and both hardcode their view of it:

```ts
// apps/celilo/src/hooks/capability-loader.ts:659,682
const ZONE_TIER_ORDER = ['dmz', 'app', 'secure'] as const;

function loadFirewallZones(db: DbClient): FirewallZones {
  const zoneTiers = ZONE_TIER_ORDER.map(…).filter(Boolean);
  const internal = readZoneSubnet(db, 'internal');
  return { zoneTiers, trustedSubnets: internal ? [internal] : [] };
}
```

```ts
// modules/technitium/scripts/dns-internal-functions.ts:456
if (config.dmz_subnet)    zoneSubnets.push({ zone: 'dmz',    subnet: config.dmz_subnet });
if (config.app_subnet)    zoneSubnets.push({ zone: 'app',    subnet: config.app_subnet });
if (config.secure_subnet) zoneSubnets.push({ zone: 'secure', subnet: config.secure_subnet });
if (config.vpn_subnet)    zoneSubnets.push({ zone: 'vpn',    subnet: config.vpn_subnet });
```

`trustedSubnets` is the load-bearing line. The FORWARD chain is default-DROP, and two rule families punch through it: the tier chain (`dmz→app→secure`, adjacent pairs only — the data plane) and `trustedSubnets`, which reaches **every** tier unconditionally. That second one is the control plane, and the renderer says so:

> celilo's management box (in internal) SSHes to every deployed box to run hooks/converges/Ansible — without this, default-DROP blocks celilo's own fleet management.

The defect is that this line **guesses** where the control plane lives instead of asking. It reads `network.internal.subnet` on the assumption that celilo-mgr is on the internal LAN. When it isn't — celilo-mgr on `10.0.120.0/24`, `network.internal.subnet` = `192.168.0.0/24` — celilo's own control plane is trusted by nothing, and its network is absent from every DNS view.

The production symptom sits three layers from the cause: `apt-get update` times out, because `apt.celilo.computer` resolves to the WAN IP, because the query matched no split-horizon view, because the source network is unrecognized. The resolver answers `NOERROR` with zero records — indistinguishable from "that name does not exist".

## Goals / Non-Goals

**Goals:**

- `secure-mgmt` exists as a real placement zone that modules can target.
- Control-plane trust derives from where `celilo-mgmt` is actually deployed, supporting both an internal-network and a `secure-mgmt` management server.
- The management network appears in the internal resolver's view set.
- An unrecognized control-plane network is reported rather than silently degrading.

**Non-Goals:**

- Reworking split-horizon rendering. `renderRecordData` already accepts arbitrary `ZoneSubnet` entries; it needs an entry, not new machinery.
- Auto-remediating existing installs. Absent configuration keeps current behaviour; recording and reconciling is an operator action.
- Changing the data-plane tier chain. `dmz→app→secure` adjacency is unaffected.
- Inbound access *to* the management zone. This is about the control plane reaching outward and resolving names.

## Decisions

### D1: `secure-mgmt` is a real `NetworkZone`

`NetworkZone` gains `secure-mgmt`: `internal | dmz | app | secure | secure-mgmt | external`.

It is a placement zone because **things run there**. celilo-mgr itself lives there, and management-plane modules (backups, monitoring, a registry mirror) plausibly belong there too. A network that hosts modules is a place modules are placed.

The `vpn` precedent does **not** apply. `vpn` is a range of pure clients — laptops dialling in, hosting nothing — so it correctly exists only as a `ZoneSubnet` for DNS views. `secure-mgmt` hosts workloads, which is the distinction that makes it a zone rather than merely a recognized subnet.

**`secure-mgmt` is a control-plane tier, not a data-plane tier.** `ZONE_TIER_ORDER` stays `[dmz, app, secure]` — that chain is the *data plane*, modelling "caddy proxies to backends, backends reach databases", and the management plane is not a step in that pipeline. `secure-mgmt` is the *control-plane* tier: its reach is expressed as trust (D2), which grants access to every data-plane tier at once rather than to the next one along.

### D2: `trustedSubnets` is wherever `celilo-mgmt` is installed

`trustedSubnets` stops being `readZoneSubnet(db, 'internal')` and becomes **the network the `celilo-mgmt` module is actually deployed on**.

This is the fix. The renderer's own comment already describes this list as the control plane; it was pointed at `internal` because that is where celilo-mgr happened to live when the line was written. Deriving it from the deployed module's location supports both supported topologies — management server on the internal network, or on `secure-mgmt` — without hardcoding either, and without the operator having to know that an unset key silently breaks DNS.

`trustedSubnets` **remains an independent input** to the renderer rather than being computed from the zone taxonomy. Zones and trust stay separate knobs: the loader populates the value by default from where `celilo-mgmt` lives, and the operator can set it explicitly. Folding it into the zone model would tie two things that genuinely vary independently.

**Note what this does not change:** if celilo-mgr is on the internal network, the derived value *is* the internal subnet, and the rendered ruleset is byte-identical to today. The common deployment sees no difference.

### D3: Capture the management network during firewall onboarding

Onboarding records the management network alongside the segmented subnets it already captures, proposing a value derived from the management server's own address rather than asking cold. An operator asked "what is your management subnet?" mid-firewall-setup cannot connect that answer to future DNS behaviour — the failure it prevents is invisible at the time of asking.

Where the server's address already falls inside a configured zone subnet, that zone *is* its network and no separate entry is created.

Per the CLI interview rule, this is raised as an event-bus interview question answerable headlessly, not a direct prompt.

### D4: Make the failure loud

An unrecognized control-plane network is reported, not tolerated. Today the entire chain degrades politely: the resolver returns a well-formed empty answer, DNS falls back to public, and the first visible symptom is an unrelated-looking apt timeout.

This is the highest-value part of the change. The gap took a multi-step investigation to locate *precisely because* nothing failed loudly — and the same silence would hide it again on the next deployment. The existing audit passes while this is broken.

## Risks / Trade-offs

- **Any module placed in `secure-mgmt` inherits control-plane reach**, since `trustedSubnets` covers that subnet when celilo-mgmt lives there. → Defensible for a management zone, but it means placement there is a privilege decision. Worth stating in the zone's documented purpose so it is a deliberate choice rather than a surprise.
- **Adding a `NetworkZone` member ripples** through zone validation, placement selection, and progressive disclosure. → Real cost, accepted: the alternative (a second zone-like concept) was the wrong call, and this keeps one vocabulary.
- **Deriving from the deployed module's location fails if `celilo-mgmt` is not deployed as a module** on older installs. → Falls back to reporting (D4) rather than guessing; absent value preserves current behaviour.
- **A multi-homed management server could derive the wrong network.** → Propose, don't impose: the derived value is a default the operator can correct.
- **Widening firewall trust is a security change.** → It codifies existing reality — the control plane already holds fleet SSH keys and deploys into every tier. It must be the *recorded* management network, never inferred from an arbitrary request source.

## Migration Plan

No schema migration. `secure-mgmt` is additive to the taxonomy, and absent configuration means current behaviour.

Existing deployments where celilo-mgr is on the internal network derive the same subnet they use today, so the ruleset and view set are unchanged. Deployments where it is elsewhere get the D4 report and remediate by recording the network and reconciling the firewall and resolver.

Verify by the real signal: `dig` a fronted hostname *from celilo-mgr* and assert an in-zone address, then confirm `apt-get update` against `apt.celilo.computer` succeeds.

Rollback is reverting the recorded value and reconciling; both the ruleset and the view set return to their previous shape.

## Open Questions

- Where should the unrecognized-network check surface — the existing audit, or a distinct diagnostic? The audit currently passes while this is broken, so simply adding it there is not obviously sufficient.
- Is there a second latent instance of the same conflation — other code treating `network.internal.subnet` as a proxy for "celilo's own network"? Worth a grep before implementing; the fix is only complete if the assumption is gone everywhere it appears.
- **Resolved, deliberately not built here:** `celilo-mgmt` should NOT declare `requires.system.zone: secure-mgmt`, because `internal` is also a valid home for it. The genuine constraint is that those are the *only* two valid zones — worth enforcing eventually, but out of scope: this change derives the control-plane network from wherever `celilo-mgmt` actually is, which works without the constraint. Captured so it is not rediscovered.
