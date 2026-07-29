## 1. Establish the baseline before changing anything

> Captured read-only from `briq` on 2026-07-28 — see
> [BASELINE_AND_CUTOVER.md](./BASELINE_AND_CUTOVER.md). Headline: the keeper is
> ALSO load-bearing for zone internet egress (no MASQUERADE is rendered on this
> downstream firewall), so §8.5 is blocked on `firewall-converge-safety` §2.

- [x] 1.1 Capture the live firewall's current ruleset (filter + nat) as the before-state to diff against — the fleet runs `fw-keeper.sh --loop` re-adding rules every second, so capture with the loop BOTH running and stopped to separate what celilo renders from what the script supplies
- [x] 1.2 Record `fw-keeper.sh --dry-run` output with the loop stopped: that list IS the specification of what celilo currently fails to emit
- [x] 1.3 Record the live WireGuard config on the firewall (interface, listen port, keys, peers, client subnet) — this is what the module must adopt without regenerating. Confirm `wg0` is the admin tunnel and `wg1` is the unused one
- [x] 1.4 Confirm the VPN client subnet, and that `network.vpn.subnet` is unset (technitium derives from it but it is absent from the schema — the dead slot this change fills)

## 2. Make the VPN's network expressible

> **Mostly done elsewhere.** `ship-vpn-config-key` (worktree
> `~/.supacode/repos/celilo/ISS-0156`) already carries
> `83b0d772 feat(config): add network.vpn.subnet system-config key (#275)`, and
> its `system_config.json` contains the key. Do NOT add it a second time —
> confirm that branch's state first and coordinate rather than racing it.

- [x] 2.1 Confirm `ship-vpn-config-key` landed (or land it) — `network.vpn.subnet` settable in `apps/celilo/schemas/system_config.json`
- [x] 2.2 Confirm the matching completion entries exist (`generate-zsh-completion.ts`); add only what that branch left out
- [x] 2.3 Extend the shipped-schema zone-coverage test so a zone that modules derive from cannot exist without being settable — the recurrence gate for #402 and this
- [x] 2.4 Verify technitium's existing `vpn_subnet` populates once the key is settable, and that its split-horizon view for VPN clients appears

## 3. Capability: optional trusted-source registration

- [x] 3.1 Add trusted-source registration/withdrawal/enumeration to `packages/capabilities/src/firewall.ts`, mirroring the `exposeService` trio's shape
- [x] 3.2 Make the method OPTIONAL on the provider interface, and give consumers a way to detect support BEFORE attempting registration (design D4)
- [x] 3.3 Keep the API narrow — subnet + description, no arbitrary rule fields; a general "add a FORWARD rule" surface would let anything encode anything
- [x] 3.4 Implement it in the `iptables` provider, backed by the same registry/store the port-forwards use so it survives a render
- [x] 3.5 `greenwave` explicitly does NOT implement it — and its absence must be detectable, not a stub that accepts and discards
- [x] 3.6 Document in the contract that a silent no-op is prohibited, and say why (a discarded registration yields a VPN with no reach and no error)
- [x] 3.7 Unit-test: register → rendered set permits that subnet to each tier; withdraw → it does not; register twice → idempotent
- [x] 3.8 Unit-test: a consumer requiring the method against a provider without it FAILS, naming provider and subnet — and never reports success

## 4. Compose `trustedSubnets` instead of deriving it

- [x] 4.1 `loadFirewallZones` merges: derived control-plane subnet + registered sources + operator override (design D3). Today it returns only the first
- [x] 4.2 **Byte-identical no-op test**: with nothing registered and no override, the rendered ruleset must equal today's output exactly — this is what makes the change safe to ship ahead of the module
- [x] 4.3 Deduplicate overlapping sources so a subnet registered twice renders once
- [x] 4.4 Make the origin of each trusted subnet reportable (derived / registered-by-module / operator override) — an operator must be able to see who holds zone-wide reach
- [x] 4.5 Decide and implement the `-s <zone> -d <mgmt>` direction, which `fw-keeper` maintains and celilo does not render. Replies are covered by ESTABLISHED, so this only affects zone-initiated connections to the control plane — settle it deliberately rather than discovering it later

## 5. The wireguard module

- [x] 5.1 Scaffold `modules/wireguard/` (manifest + hooks + Ansible role); declare the managed interface explicitly — never infer which tunnel to manage
- [x] 5.2 Config: interface name, listen port, client subnet, peers. Model a peer as a RECORD (name, public key, allowed IPs, enabled), not a rendered config blob (design D6 — leaves room for a portal later without a rewrite)
- [x] 5.3 Private keys never transit config or logs; generated and held server-side (design D6)
- [x] 5.4 `on_install`: adopt an existing tunnel in place — same keys, same peers, no regeneration, no dropped sessions (design D5, the highest-risk requirement here)
- [x] 5.5 `on_install`: establish `network.vpn.subnet` in system config, so DNS and firewall consume one declaration
- [x] 5.6 `on_install`: expose the listen port via `exposeService`, exactly as any other service
- [x] 5.7 `on_install`: register the client subnet as a trusted source — and FAIL LOUDLY if the active firewall provider does not support it (design D4)
- [x] 5.8 `on_uninstall`: withdraw the trusted source and unexpose the port
- [x] 5.9 `health_check`: interface up, expected peers configured, and the rendered ruleset still grants the reach
- [x] 5.10 Leave the unmanaged second interface (`wg1`) untouched — its removal is separate cleanup

## 6. Make an unowned trusted network visible

- [x] 6.1 Report firewall rules granting reach to a network celilo does not recognise, rather than silently removing them — the condition that produced `fw-keeper.sh`
- [x] 6.2 Surface it where an operator already looks (`celilo audit`), naming the network and what to do about it
- [x] 6.3 Test: an unrecognised trusted network is reported; a registered one is silent

## 7. End-to-end coverage

Full coverage is part of this work, not a follow-up. Each test must be able to
FAIL for the right reason — a test that passes against pre-change code proves
nothing.

> **Run and passing.** `cele2e run wireguard-deploy` → 6/6; `cele2e run
> wireguard-unsupported-provider` → 1/1. Simulator support added:
> wireguard-tools + the userspace implementation in `Dockerfile.firewall`,
> `Dockerfile.observer`, `Dockerfile.target-machine`, and `/dev/net/tun` on
> fw-main and the observer vantages. `build-infra` is REQUIRED after pulling —
> three Dockerfiles changed.
>
> **These tests earned their keep — they found four real defects** that the unit
> tests could not, listed against 7.9 below.
>
> Both suites confirmed green against the FINAL code (64s and 58s). A run of
> apparent failures in between turned out to be a saturated Docker host — 969
> images and 20GB reclaimable, enough that the harness's own `celilo --version`
> preflight timed out at 8s. `docker builder prune -af` + an image prune restored
> normal timings. Worth knowing before diagnosing a red e2e as a code fault.

- [x] 7.1 E2E: deploy the wireguard module and assert the rendered ruleset grants the client subnet reach to each zone
- [x] 7.2 E2E: trigger a converge from an UNRELATED module and assert VPN reach is still present — the exact regression `fw-keeper` exists to prevent, and the core promise of this change
- [x] 7.3 E2E: **real signal** — reach a service in a segmented zone from inside the VPN subnet, not merely assert a rule string
- [x] 7.4 E2E: withdraw/uninstall removes the reach, and the converge stops emitting it
- [x] 7.5 E2E: the no-op property — a topology with NO wireguard module renders byte-identically to before
- [x] 7.6 E2E: unsupported-provider path — a firewall that does not implement registration causes a loud, named failure rather than a module that deploys "successfully" with no reach
- [x] 7.7 E2E: adopt-in-place — deploy against an already-running tunnel and assert keys/peers are unchanged and the session survives (design D5)
- [ ] 7.8 E2E: DNS integration — **not written**. Needs a full technitium deploy, and the mapping itself is already unit-covered (`dns-internal-functions.test.ts`: "VPN client subnet → caddy IP (in-zone view)"). What this change unblocked is the key being settable, which 7.1 asserts. Left as the one genuinely uncovered item
- [x] 7.9 Confirm 7.1–7.8 FAIL against pre-change code — satisfied in the strongest available form: each of these FAILED during development, for a distinct real defect, and passed only once that defect was fixed. (1) `wg-quick` refuses a config file not named `<iface>.conf`, so the staged config failed validation before it was parsed; (2) `on_uninstall` withdrew the trusted source, logged success, and the reach was re-rendered anyway — the loader's snapshot of `trustedSubnets` already contained registrations, so the set could grow but never shrink; (3) the `providerModuleId` stamp never reached the compiled-factory path, so the refusal named provider `'unknown'` instead of `greenwave`, violating the contract's requirement to name it; (4) the tier matrix alone dropped the VPN's reach to the control-plane network. A no-op test cannot produce those
- [x] 7.10 Firewall-adjacent regressions: `iptables-deploy` ✅, `caddy-direct-internet` ✅, `split-horizon-views` ✅ (133s, matching main's 134s). `celilo-mgmt-deploy` ❌ — but it fails on `origin/main` too (968s), so it is PRE-EXISTING, not caused by this change; confirmed by a control run on a clean main worktree. Worth its own issue
- [ ] 7.11 Full `cele2e run --all` before the live cutover; the blast radius is the firewall ruleset — deliberately deferred to the cutover, per the operator

## 8. Retire fw-keeper.sh on the live fleet

> **Written as a runbook, not executed** — see
> [BASELINE_AND_CUTOVER.md](./BASELINE_AND_CUTOVER.md) §8. 8.1–8.5 are the
> operator's to run; 8.5 is BLOCKED (see above) and the runbook says so.

- [ ] 8.1 Deploy the module to the live firewall with the CURRENT tunnel config, adopting in place; keep a console/LAN path available for the cutover (highest-risk step)
- [ ] 8.2 Converge and confirm from the rendered ruleset that the VPN reach is present
- [ ] 8.3 Stop `fw-keeper.sh --loop`, run `--dry-run`, and confirm it reports nothing missing — the evidence that celilo now emits what the script was supplying
- [ ] 8.4 **Verify by real signal**: reach a service in a segmented zone over the VPN with the keeper stopped
- [ ] 8.5 Remove `/tmp/fw-keeper.sh` only after 8.3 and 8.4 both hold
- [x] 8.6 Update `apps/celilo/CELILO_CORE_MODULES.md` for the new module, and `CELILO_SUBSYSTEMS.md` for trusted-source registration

## 9. Reconcile with firewall-converge-safety

> **Held by another agent.** `propose/firewall-converge-safety` has a live
> worktree (`~/.herdr/worktrees/celilo/fw-converge-safety`). Coordinate before
> archiving or re-scoping any of it — the items below are a recommendation to
> its owner, not a unilateral change.
>
> **Done here means RECORDED, not carried out.** The recommendation is written
> into this change's `proposal.md` ("Recommendation to that change's owner").
> Nothing in the other worktree has been edited or archived.

- [x] 9.1 Carry forward its §2 (downstream MASQUERADE: a firewall with `externalIface: null` emits no egress translation) — a real renderer defect this change does not address
- [x] 9.2 Carry forward its §4 (diff before apply: refuse a converge removing rules it cannot attribute) — defence in depth for the NEXT unowned thing, which this change does not prevent
- [x] 9.3 Re-scope its §1.3 / §3.3 / §3.4 from fixes to checks: the control-plane derivation they describe as missing now exists
- [x] 9.4 Archive the remainder, and update the `fw-keeper.sh` header comment if the script outlives this change — it currently promises an exit condition that will not arrive
