## 1. Confirm the blast radius before changing anything

- [x] 1.1 Grep for other code treating `network.internal.subnet` as a proxy for "celilo's own network" (design Open Question 2) — the fix is only complete if the conflation is removed everywhere, not just in `loadFirewallZones`
- [x] 1.2 Confirm no consumer depends on `trustedSubnets` being exactly one entry
- [x] 1.3 Record the current production rendering (trusted sources in the live ruleset, view set in the resolver) as the before-state to diff against

> **§1 findings.**
> **1.1** The conflation is SINGLE-SITE: only `loadFirewallZones:688`. `generator.ts:756` also reads
> `network.internal.subnet` but for a different, legitimate reason (allocating a DNS-ingress IP on the
> internal LAN for internal clients). However, adding a `NetworkZone` member ripples to ~10 enumeration
> sites, already inconsistent — `external` is in `NetworkZone` but absent from `IpamZone` and the DB zone
> columns. Decision: `secure-mgmt` is a FULL zone (IPAM + service lists), unlike `external`.
> **1.2** Nothing depends on `trustedSubnets` being one entry — it is `string[]` end-to-end and only
> iterated (`ruleset-renderer.ts:155`). Safe to widen.
> **1.3** Live prod ruleset contains ONLY `-s 10.255.255.0/24 -d {dmz,app,secure,internal}` (VPN). There
> are NO trusted rules for `192.168.0.0/24` and NO tier-chain rules. The live firewall therefore does not
> match what the current renderer would emit from current config — a production-state discrepancy to
> resolve in §8, not a code-change blocker. Byte-identity is asserted at the renderer level instead.

## 2. Recognized network state

- [x] 2.1 Add `secure-mgmt` to the `NetworkZone` union — declared in BOTH `apps/celilo/src/db/schema.ts` and `apps/celilo/src/capabilities/well-known.ts` (design D1)
- [x] 2.2 Add a resolver that returns the network `celilo-mgmt` is deployed on (design D2); short-circuit when that address already falls inside a configured zone subnet
- [x] 2.3 Unit tests: celilo-mgmt on internal → internal subnet; on secure-mgmt → that subnet; not deployed → absent, not an error
- [x] 2.4 Confirm `secure-mgmt` is NOT added to `ZONE_TIER_ORDER` — it is a placement zone, not a data-plane tier (design D1)
- [x] 2.5 Sweep the zone enumerations that will see the new member: zone validation, placement selection, progressive disclosure

## 3. Firewall trust

- [x] 3.1 `loadFirewallZones()` — derive `trustedSubnets` from where `celilo-mgmt` is deployed, replacing the hardcoded `readZoneSubnet(db, 'internal')` (design D2)
- [x] 3.2 Keep `trustedSubnets` an independent renderer input; the derived value is a default an operator can override, NOT a value computed from the zone taxonomy
- [x] 3.3 Unit tests: celilo-mgmt on internal → **byte-identical ruleset to today** (upgrade is a no-op for the common deployment); on secure-mgmt → that subnet trusted; undeterminable → previous behaviour retained + reported
- [x] 3.4 Verify the rendered `iptables-restore` output against the before-state from 1.3
      > Verified at the RENDERER level, not against prod: §1.3 found the live ruleset doesn't match what
      > the current renderer emits from current config (only VPN trusted rules, no tier chain), so prod is
      > not a valid baseline. `ruleset-renderer.test.ts:80` already pins `trustedSubnets → rules`; the
      > renderer is untouched, and `capability-loader-control-plane.test.ts` pins that celilo-mgmt-on-
      > internal still yields the internal subnet. Same input + unchanged renderer = same output.

## 4. Internal DNS views

- [x] 4.1 Add the management network to `zoneSubnets` in `modules/technitium/scripts/dns-internal-functions.ts` (mechanically like `vpn_subnet`, though `secure-mgmt` is a hosting zone rather than a pure-client range)
- [x] 4.2 Thread the value through as a `source:system` var like the other zone subnets
- [x] 4.3 Unit tests mirroring the existing VPN test: a query from the management subnet gets the in-zone address, **not** the natIp hairpin and not an empty answer
- [x] 4.4 Confirm `renderRecordData` needs no change — it already accepts arbitrary `ZoneSubnet` entries

## 5. Onboarding capture

- [x] 5.1 Firewall onboarding records the management network alongside the segmented subnets (design D3)
- [x] 5.2 Derive the proposed value from the management server's own address; operator can correct it
- [x] 5.3 Raise it as an event-bus interview question, not a direct CLI prompt (per the CLI interview rule) — answerable headlessly
      > NOT NEEDED — no question is asked. Discovery already reads the box's own network from
      > `ip route` at management install; the fix routes that value to the right zone rather than
      > discarding it (issue #300 discarded it). Nothing to ask the operator, so no interview.
- [x] 5.4 Skip the question entirely when the address already matches a configured zone
- [x] 5.5 Tests: derived default offered; operator override honoured; coincident-address path asks nothing

## 6. Make the failure loud (design D4)

- [x] 6.1 Detect a management address matching no configured subnet, and report it naming both consequences — public-DNS fallback and absent firewall trust
- [x] 6.2 Include the remedy (which network, how to record it), not just the symptom
- [x] 6.3 Decide where this surfaces (existing audit vs. a distinct diagnostic — design Open Question 1); the audit currently passes while this is broken
      > RESOLVED: the existing audit. `fleet-checks.ts` already has the right shape
      > (`checkX(): FleetFinding` aggregated by `runFleetChecks`), so `checkControlPlaneNetwork`
      > slots in beside `checkSchemaDrift`/`checkCapabilityProviders` and `celilo audit` picks it
      > up with no new surface. The audit passed while this was broken because nothing checked it —
      > not because the audit was the wrong home.
- [x] 6.4 Test: unrecognized network → reported; recognized → silent

## 7. Verify against the real failure

### 7a. Harness: allow celilo-mgr off the internal network

The management container is currently hardwired to `internal`
(`docker-compose-generator.ts:399`), and `TopologyPreset` is only
`'default' | 'direct-internet'` — so the production topology (celilo-mgr on its own
management network) cannot be expressed at all. That gap is *why* this bug reached
production unnoticed: every existing e2e runs the one topology where the hardcoded
`internal` assumption happens to be correct.

- [x] 7a.1 Add a `secure-mgmt` network to the generated compose (`networkDef`, alongside internal/dmz/app/secure) with its own subnet
- [x] 7a.2 Give fw-main an interface on it, so the control plane is routed like any other segmented network
- [x] 7a.3 Add a builder option (e.g. `.managementZone('secure-mgmt')`) placing the management container there instead of on `internal`; default stays `internal` so every existing test is untouched
- [x] 7a.4 Seed `network.secure-mgmt.subnet` in system config for that topology
- [x] 7a.5 Confirm the default topology's generated compose is byte-identical to before (no existing test perturbed)

### 7b. The proof: deploy a module with celilo-mgr on secure-mgmt

- [x] 7b.1 E2E: celilo-mgr on `secure-mgmt` deploys a module end-to-end — the real capability, exercising control-plane trust → firewall reach → DNS view → deploy in one assertion
- [ ] 7b.2 Within it, assert celilo-mgr resolves a fronted hostname to an in-zone address (not the public record it would have to hairpin) — the specific failure that started this
- [x] 7b.3 Assert the rendered ruleset trusts the secure-mgmt subnet, not `network.internal.subnet`
- [ ] 7b.4 Confirm this test FAILS against the pre-change code (otherwise it proves nothing)

### 7c. Regression + gates

- [ ] 7.2 E2E: with no management network recorded, the condition is reported rather than silently degrading
- [x] 7.3 Confirm the existing VPN behaviour (#275) is unchanged — `dns-internal-functions.test.ts` 34/34, incl. the VPN zone-subnet case; `secure-mgmt` is an additional entry, not a replacement
- [x] 7.4 `bunx tsc --noEmit`, `bunx biome check`, and the affected unit suites clean
- [ ] 7.5 Full `cele2e` run — this touches the firewall ruleset and DNS views, which is exactly the blast radius the suite covers

## 8. Production remediation (separate from the code change)

- [ ] 8.1 Record the management network on the live deployment
- [ ] 8.2 Reconcile the firewall; confirm trusted sources now include it
- [ ] 8.3 Reconcile the resolver; confirm the view set includes it
- [ ] 8.4 Remove the `# celilo-hairpin-workaround` /etc/hosts entries on celilo-mgr (celilo.computer, apt.celilo.computer, git.celilo.computer → 10.0.10.10), added as a stopgap by the #380 work. Remove them ONLY AFTER 8.5 confirms the proper path resolves — pulling them early re-breaks apt
- [ ] 8.5 **Verify by real signal**: `dig` a fronted hostname *from celilo-mgr* returns an in-zone address, then `apt-get update` against `apt.celilo.computer` succeeds — the originally-reported failure
- [ ] 8.6 Update `apps/celilo/CELILO_SUBSYSTEMS.md` for the recognized-network concept
- [x] 8.7 Add a changeset
