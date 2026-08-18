## 1. Reproduce the failure in the renderer's own tests

- [x] 1.1 Add a renderer unit test for the DOWNSTREAM topology (`externalIface: null`, `egressIface: 'vlan192'`, zone tiers set) asserting the current output permits egress but emits no translation — the missing rule, pinned as a failing test before any fix
      — `ruleset-renderer.test.ts` "egress translation" describe. Written and watched fail first: the rendered set contained `-A FORWARD -o vlan192 -j ACCEPT` and an EMPTY `*nat` section.
- [x] 1.2 Add the leaf-topology counterpart (`externalIface` set) asserting today's behaviour is unchanged, so the fix can't regress it
      — plus the pre-existing byte-identical leaf assertion, which still passes untouched.
- [x] 1.3 Add a test that the rendered set contains no rule permitting the control-plane network to reach a managed zone when `trustedSubnets` omits it — the second half of the outage
      — "renders NOTHING reaching the zones when trustedSubnets omits the control plane". The renderer is silent by design; `checkRenderedSet` is what refuses.

## 2. Emit egress translation on a downstream firewall

- [x] 2.1 `ruleset-renderer.ts`: emit `POSTROUTING -s <zone subnet> -o <egressIface> -j MASQUERADE` when `externalIface` is null and `egressIface` is set, one rule per zone subnet
- [x] 2.2 Keep the existing leaf behaviour (`-o externalIface`) exactly as is; assert the two paths never both fire for the same traffic
      — structurally exclusive (if/else on `externalIface`), and pinned by a test counting MASQUERADE lines on both paths.
- [x] 2.3 Update the `externalIface` doc comment — "upstream does it" is the assumption that caused the outage and must not be restored by a later reader
      — rewritten to say the field selects WHICH translation is rendered, never WHETHER one is. `ensureEgressNat`'s log line carried the same claim and was corrected too.
- [x] 2.4 Tests from 1.1/1.2 now pass; add a case with several zone subnets asserting one translation each
- [x] 2.5 (ADDED — operator review of this change) Translate EVERY network behind the
      firewall, not just the data-plane tiers: celilo's control plane and registered
      trusted sources (the admin VPN) too, minus the LAN the firewall egresses through.
      A downstream firewall's egress leg IS its LAN leg, so the rule that carries a
      network to the internet is the same rule that carries it to a host on the LAN —
      untranslated, `10.0.120.0/24` and `10.255.255.0/24` could reach a LAN device and
      never be answered, because the device replies to the operator's ISP router, which
      has no route to 10-space. Pure `subnetsNeedingTranslation(state)`, reused by
      `checkRenderedSet` so a missing network refuses rather than rendering a silent
      hole. The excluded network is DERIVED, not configured: the renderer takes
      `egressIp` (the egress interface's own address, read off the box) and drops
      whichever known subnet contains it — see design D9. Needs the `frontedSubnets`
      render input from the loader (see 7.2b).

## 3. Render-time completeness checks

- [x] 3.1 Add a pure `checkRenderedSet(rendered, state)` returning structured findings — pure so it is testable without a firewall
      — new `modules/iptables/scripts/ruleset-checks.ts`. Reads the rendered TEXT, so a renderer bug is caught rather than reproduced.
- [x] 3.2 Finding: a zone permitted to egress with no translation covering it
- [x] 3.3 Finding: no rule permitting the control-plane network to reach a managed zone
- [x] 3.4 Finding: the control-plane network is unknown (distinct from "known and absent")
      — severity `warning`, so it reports without blocking; the other two are `error`.
- [x] 3.5 Unit-test each finding fires, and that a correct rendered set produces none
      — `ruleset-checks.test.ts`, incl. the pre-fix ruleset verbatim and a single-zone-missing case.
- [x] 3.6 Run the checks in `config.dryRun` too, reporting findings rather than only logging the rendered text — a preview that says "this would strand the control plane" beats one the operator must read correctly
- [x] 3.7 Note in the code why `iptables-restore --test` does not cover this: it validates syntax, and the ruleset that caused the outage was syntactically perfect
      — in `ruleset-checks.ts`'s header and on `converge()`.

## 4. Diff before apply

- [x] 4.1 Parse the live ruleset into normalised rule specs comparable with rendered output — reuse `buildDnatArgs`/`buildForwardArgs` so both sides share one canonical form
      — `parseRuleset` in `ruleset-diff.ts`. Both sides are already `iptables-restore` text (the renderer builds through `buildDnatArgs`/`buildForwardArgs`), so normalisation is the only gap: counters, whitespace, and `--state` list order, which `iptables-save` reports as `RELATED,ESTABLISHED`.
- [x] 4.2 Compute the removal set: live rules absent from the rendered set
- [x] 4.3 Classify each removal as attributable (follows from a registry change) or not
- [x] 4.4 `converge()` refuses when any removal is unattributable, naming the rules; add `--force`-style override that applies and records what it removed
      — `FirewallConfig.force`. Refusal throws; `force` logs the same message and applies.
- [x] 4.5 Retain the previous rendered set: `applyRenderedConfig` currently `rm -f`s `<path>.celilo-bak` on success — keep it as `<path>.celilo-prev` instead (capabilities change, so it ships via npm, not the module)
- [x] 4.6 Implement attribution as set algebra against `rendered_prev` (D6), not a heuristic
- [x] 4.7 One-time adopt path: with no `rendered_prev`, every live rule is unattributable and the converge refuses — record the current set as baseline instead of forcing an override on first run
      — bootstrap applies and logs; the apply itself retains the baseline, so the NEXT converge diffs for real.
- [x] 4.8 Report live-vs-`rules.v4` drift as a warning; it MUST NOT feed the block/apply decision
- [x] 4.9 Tests: unattributable removal blocks; attributable removal proceeds; override applies and records; bootstrap adopts cleanly
      — `ruleset-diff.test.ts` (pure) + `firewall-functions.test.ts` "safety interlock" (through `converge`, incl. drift-never-blocks).

## 5. Legible failure

- [x] 5.1 Refusal names the firewall, the failed property, and the affected rules/subnets — interpretable without reading live iptables state
- [x] 5.2 An applied converge that produced findings reports them rather than exiting silently green
- [x] 5.3 Assert the message contains the offending subnets, so a future refactor can't reduce it to "converge failed"

## 6. E2E

- [x] 6.1 e2e covering the downstream topology: a firewall with no external edge, a zone box, assert it reaches the simulated internet AFTER a converge (the exact regression — the suite has no downstream-firewall coverage today)
      — `modules/iptables/e2e/downstream-egress-converge.test.ts`, DEFAULT topology (fw-main has only RFC1918 legs; the caddy suites all use `direct-internet`, which is why nothing covered this). The test raises the simulator's fidelity first: it deletes fw-isp's static routes back to the zone subnets, which a real consumer ISP router would not have. Without that the sim answers un-SNAT'd zone traffic and the assertion passes either way.
- [x] 6.2 e2e: deploying a second module does not remove the first's forwards (the caddy-deploy-erases-technitium's-DNS case)
      — same file: knot's DNS-ingress DNATs are captured, caddy is deployed, and every captured rule must still be present.
- [ ] 6.3 e2e: a converge that would strand the control plane refuses and leaves the working ruleset in place
      — NOT DONE, and not deferrable by choice. Both refusal paths are un-inducible in e2e today:
      (a) control-plane stranding — `trustedSubnets` and `controlPlaneSubnet` are derived from the SAME expression in `capability-loader.ts` (`loadControlPlaneSubnet(db) ?? readZoneSubnet(db, 'internal')`), so the control plane is structurally always trusted. There is no honest config that induces it; forcing one would mean corrupting the DB, which tests a scenario the fleet cannot reach.
      (b) unattributable removal — needs `.celilo-prev` on the box, which comes from `applyRenderedConfig` in `@celilo/capabilities`. A module runs the capability code it BUNDLES (modules run their bundled copy, celilo#173), and the bundle is the npm-published copy, so this cannot exist in e2e until task 7.2 publishes capabilities. 7.2 is the operator's.
      Both paths are unit-tested through `converge()` (refusal, force, bootstrap, and "leaves the working ruleset in place" via the no-`iptables-restore` assertion). Re-open this once 7.2 has shipped.

## 7. Ship it

- [x] 7.1 `bunx tsc --noEmit` + `bunx biome check` clean; module unit tests pass
      — tsc clean; biome clean on the CI gate (`apps/celilo/src apps/wellspring/src`) and on every file this change touches. 133/133 iptables module tests, 29/29 `packages/capabilities/src/remote.test.ts`. Note: `bunx biome check modules packages` reports 37 PRE-EXISTING errors in files this change does not touch — CI has never linted those directories. Filed as celilo#582 rather than fixed here.
- [ ] 7.2 Publish `@celilo/capabilities` (the `applyRenderedConfig` change) and republish **every** consuming module — a module runs the capability code it bundles (modules run their bundled copy, celilo#173); shipping only `iptables` leaves the diff with no baseline
- [ ] 7.2b **A THIRD delivery path, added by task 2.5.** The `frontedSubnets` render
      input is injected by `apps/celilo/src/hooks/capability-loader.ts` — that is `@celilo/cli`,
      which reaches celilo-mgr by **.deb → apt**, not by the module registry and not by
      npm. So this change needs all three: publish capabilities (7.2), republish the
      module (7.3), AND build/publish the `.deb` + `apt upgrade` on celilo-mgr. Ship
      only two and the firewall renders without `frontedSubnets` — it still translates
      the tiers, the control plane and every registered trusted source, but a zone known
      ONLY by its declared subnet (no module registration) goes untranslated. The
      `control-plane-vpn` zone is exactly that case, so this is load-bearing for the
      wireguard cutover, not cosmetic.
- [ ] 7.3 Republish the `iptables` module (renderer + converge changes); `module update` on celilo-mgr
- [ ] 7.4 Render a **dry-run converge against the live fleet first** and read the output — `config.dryRun` already exists and would have shown the missing `POSTROUTING` line before the outage
- [ ] 7.5 **Deploy `iptables` FIRST** — its converge renders the corrected set. The fleet is currently on hand-restored rules that any converge erases, so ordering is load-bearing
- [ ] 7.5b **The admin VPN is NOT covered until `wireguard` registers it.** `10.255.255.0/24`
      reaches celilo through neither system config (`network.external.subnet` is unset —
      verified on the live fleet) nor the trusted-source registry, because the wireguard
      module is not deployed. So the corrected converge renders NO translation for it and
      `checkRenderedSet` does not report the absence — the registry has never been told
      that network exists. Its reach today rests on the hand-added rules `fw-keeper.sh`
      re-asserts, which 7.5's converge removes. Decide the order before running 7.5:
      either deploy `wireguard` so it registers the subnet, or set
      `network.external.subnet` first, or accept that the VPN loses LAN reach until one
      of those happens — and do not be holding that VPN as your only way in. See design
      D7 and WALKTHROUGH.md.
- [ ] 7.6 Verify by real signal before deploying anything else: from a zone box, resolve and connect outbound; from the control plane, SSH into a box in each managed zone. Since 2.5, also verify the two networks that are NOT data-plane tiers: from celilo-mgr (`10.0.120.0/24`) reach a host on the LAN, and from an admin VPN client (`10.255.255.0/24`) do the same — those paths were untranslated before this change and a tier-only test will not exercise them.
- [ ] 7.7 Then `module deploy technitium` — re-registers its DNS ingress and backfills the internal records (celilo's ledger holds 28; technitium currently answers empty for every internal zone)
- [ ] 7.8 Then `celilo module run-hook caddy on_install` — writes the real Caddyfile; verify `:443` and the public names return
- [ ] 7.9 Remove the hand-added rules only after 7.6 passes, and confirm the rendered set still satisfies them
- [ ] 7.10 Remove the `# celilo-hairpin-workaround` entries in celilo-mgr's `/etc/hosts` once `recognize-management-network` lands (tracked there, not here)
- [ ] 7.11 **Re-answer the firewall's zone interview.** Two renames land together and
      both orphan stored config on celilo-mgr:
      (a) the per-zone key pattern moved from `zone_ip_{value}` to `zone.{value}.ip`
      (kebab zone names concatenated onto a snake prefix produced
      `zone_ip_secure-mgmt` — two conventions in one identifier);
      (b) the VPN zone is `control-plane-vpn`, so the fleet's `zone_ip_external`
      (`10.255.255.1`) becomes `zone.control-plane-vpn.ip`.
      The five stored `zone_ip_*` rows are read by NOTHING (no template, no script —
      only the interview writes them), so orphaning them breaks no behaviour; the
      interview simply re-prompts. Do it WITH the rollout, not ahead of it, and add
      `secure-mgmt` while there — the firewall fronts `10.0.120.0/24` and could not
      previously say so.

## 8. Preserve zone isolation on a private downstream uplink

- [x] 8.1 Render a tier-to-uplink-network DROP before the broad downstream egress allow, while leaving ESTABLISHED/RELATED first
- [x] 8.2 Treat an explicitly trusted tier as the deliberate exception and leave leaf-firewall rendering unchanged
- [x] 8.3 Pin the rule order, trusted exception, and leaf behavior in renderer unit tests
- [x] 8.4 Clarify that translation provides return-path routability and does not itself authorize uplink-LAN access

### A note for 7.5, from building this

The first converge on the live fleet is a BOOTSTRAP: there is no `.celilo-prev`, so
the diff has no baseline and adopts whatever is in `rules.v4` at that moment. If the
hand-restored rules have been persisted (`iptables-save > rules.v4`), they become the
baseline and the very next converge will refuse to remove them — which is the desired
behaviour but will read as a surprise. Run 7.4's dry run first and read the findings.
