## 1. Reproduce the failure in the renderer's own tests

- [ ] 1.1 Add a renderer unit test for the DOWNSTREAM topology (`externalIface: null`, `egressIface: 'vlan192'`, zone tiers set) asserting the current output permits egress but emits no translation — the missing rule, pinned as a failing test before any fix
- [ ] 1.2 Add the leaf-topology counterpart (`externalIface` set) asserting today's behaviour is unchanged, so the fix can't regress it
- [ ] 1.3 Add a test that the rendered set contains no rule permitting the control-plane network to reach a managed zone when `trustedSubnets` omits it — the second half of the outage

## 2. Emit egress translation on a downstream firewall

- [ ] 2.1 `ruleset-renderer.ts`: emit `POSTROUTING -s <zone subnet> -o <egressIface> -j MASQUERADE` when `externalIface` is null and `egressIface` is set, one rule per zone subnet
- [ ] 2.2 Keep the existing leaf behaviour (`-o externalIface`) exactly as is; assert the two paths never both fire for the same traffic
- [ ] 2.3 Update the `externalIface` doc comment — "upstream does it" is the assumption that caused the outage and must not be restored by a later reader
- [ ] 2.4 Tests from 1.1/1.2 now pass; add a case with several zone subnets asserting one translation each

## 3. Render-time completeness checks

- [ ] 3.1 Add a pure `checkRenderedSet(rendered, state)` returning structured findings — pure so it is testable without a firewall
- [ ] 3.2 Finding: a zone permitted to egress with no translation covering it
- [ ] 3.3 Finding: no rule permitting the control-plane network to reach a managed zone
- [ ] 3.4 Finding: the control-plane network is unknown (distinct from "known and absent")
- [ ] 3.5 Unit-test each finding fires, and that a correct rendered set produces none
- [ ] 3.6 Run the checks in `config.dryRun` too, reporting findings rather than only logging the rendered text — a preview that says "this would strand the control plane" beats one the operator must read correctly
- [ ] 3.7 Note in the code why `iptables-restore --test` does not cover this: it validates syntax, and the ruleset that caused the outage was syntactically perfect

## 4. Diff before apply

- [ ] 4.1 Parse the live ruleset into normalised rule specs comparable with rendered output — reuse `buildDnatArgs`/`buildForwardArgs` so both sides share one canonical form
- [ ] 4.2 Compute the removal set: live rules absent from the rendered set
- [ ] 4.3 Classify each removal as attributable (follows from a registry change) or not
- [ ] 4.4 `converge()` refuses when any removal is unattributable, naming the rules; add `--force`-style override that applies and records what it removed
- [ ] 4.5 Retain the previous rendered set: `applyRenderedConfig` currently `rm -f`s `<path>.celilo-bak` on success — keep it as `<path>.celilo-prev` instead (capabilities change, so it ships via npm, not the module)
- [ ] 4.6 Implement attribution as set algebra against `rendered_prev` (D6), not a heuristic
- [ ] 4.7 One-time adopt path: with no `rendered_prev`, every live rule is unattributable and the converge refuses — record the current set as baseline instead of forcing an override on first run
- [ ] 4.8 Report live-vs-`rules.v4` drift as a warning; it MUST NOT feed the block/apply decision
- [ ] 4.9 Tests: unattributable removal blocks; attributable removal proceeds; override applies and records; bootstrap adopts cleanly

## 5. Legible failure

- [ ] 5.1 Refusal names the firewall, the failed property, and the affected rules/subnets — interpretable without reading live iptables state
- [ ] 5.2 An applied converge that produced findings reports them rather than exiting silently green
- [ ] 5.3 Assert the message contains the offending subnets, so a future refactor can't reduce it to "converge failed"

## 6. E2E

- [ ] 6.1 e2e covering the downstream topology: a firewall with no external edge, a zone box, assert it reaches the simulated internet AFTER a converge (the exact regression — the suite has no downstream-firewall coverage today)
- [ ] 6.2 e2e: deploying a second module does not remove the first's forwards (the caddy-deploy-erases-technitium's-DNS case)
- [ ] 6.3 e2e: a converge that would strand the control plane refuses and leaves the working ruleset in place

## 7. Ship it

- [ ] 7.1 `bunx tsc --noEmit` + `bunx biome check` clean; module unit tests pass
- [ ] 7.2 Publish `@celilo/capabilities` (the `applyRenderedConfig` change) and republish **every** consuming module — a module runs the capability code it bundles (ISS-0104); shipping only `iptables` leaves the diff with no baseline
- [ ] 7.3 Republish the `iptables` module (renderer + converge changes); `module update` on celilo-mgr
- [ ] 7.4 Render a **dry-run converge against the live fleet first** and read the output — `config.dryRun` already exists and would have shown the missing `POSTROUTING` line before the outage
- [ ] 7.5 **Deploy `iptables` FIRST** — its converge renders the corrected set. The fleet is currently on hand-restored rules that any converge erases, so ordering is load-bearing
- [ ] 7.6 Verify by real signal before deploying anything else: from a zone box, resolve and connect outbound; from the control plane, SSH into a box in each managed zone
- [ ] 7.7 Then `module deploy technitium` — re-registers its DNS ingress and backfills the internal records (celilo's ledger holds 28; technitium currently answers empty for every internal zone)
- [ ] 7.8 Then `celilo module run-hook caddy on_install` — writes the real Caddyfile; verify `:443` and the public names return
- [ ] 7.9 Remove the hand-added rules only after 7.6 passes, and confirm the rendered set still satisfies them
- [ ] 7.10 Remove the `# celilo-hairpin-workaround` entries in celilo-mgr's `/etc/hosts` once `recognize-management-network` lands (tracked there, not here)
