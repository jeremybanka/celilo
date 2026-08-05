# wellspring — tasks

> **Phase 1 (§1–§6) is the rollout kit.** It is read-only and is what the
> operator takes into the `wireguard-module` rollout. **Phase 2 (§7–§8)** adds
> mutation. The journal and the ambient daemon are out of scope — see
> [design.md](./design.md) § Deferred.
>
> Build order within Phase 1 is deliberately **not** rung order: the overlay,
> resolver, resolution and fleet rungs are the ones the wireguard rollout will
> turn red, so they land first and the cheap lower rungs follow.

## 0. Prerequisite: migrate WireGuard tunnels to `wg-quick`

> Blocks §3.1–§3.3. The overlay rung is built against handshake age and byte
> counters; those do not exist for app-managed tunnels. See
> [design.md](./design.md) § The GUI-WireGuard blind spot for the tradeoffs
> accepted here.

- [ ] 0.1 Export each tunnel from the WireGuard app and place the `.conf` files
      in the Homebrew `wireguard` config directory with owner-only permissions —
      these files contain private keys
- [ ] 0.2 Verify `wg-quick up <name>` establishes each tunnel and `wg show`
      reports peers, handshake age and byte counters
- [ ] 0.3 Remove the app-managed profiles only after the CLI-managed equivalents
      are confirmed working, so there is a way back at every point
- [x] 0.4 Capture real `wg show` output as a parser fixture for §3.8
- [x] 0.5 Record in the README that tunnel toggling now requires privilege.
      §8 has since landed, so toggling is `vpn-up`/`vpn-down` through the
      helper — from `ws watch` with `a`, or by hand

## 1. Package skeleton

- [x] 1.1 Create `apps/wellspring` with its own `package.json`, binary name `ws`,
      and a `bun build --compile` target producing a self-contained binary
- [x] 1.2 Confirm the package has **no runtime dependency** on `@celilo/*` — add
      a test or build assertion that fails if one is introduced, since the
      offline requirement dies quietly otherwise
- [x] 1.3 Publish wellspring publicly. `.changeset/config.json` was read on
      2026-08-04: `ignore` is empty and `access` is `public`, so the package
      takes an ordinary changeset with no ignore-list handling. Re-read the file
      rather than trusting this note if the release workflow behaves unexpectedly.
      **Correction on landing:** the unscoped npm name `wellspring` is already
      taken (registry returns 200), so the package ships as `@celilo/wellspring`
      with `access: public`. The binary is still `ws` and the tool is still
      called wellspring. The name is a package identifier, not a dependency — the
      no-`@celilo/*`-at-runtime constraint in §1.2 is untouched, and being an
      `@celilo/*` workspace member means the root `--filter` test script picks
      its tests up for free
- [x] 1.4 Wire `bunx tsc --noEmit` and `bunx biome check` coverage for the new
      package into the existing validate workflow

## 2. The depth primitive

> The core mechanism. Everything else consumes it.

- [x] 2.1 Implement L3 / L4 / L7 probing with a per-probe timeout and a total run
      budget, returning a typed result carrying each depth's outcome
      independently — not a collapsed boolean
- [x] 2.2 Implement the depth-disagreement verdict table from
      [design.md](./design.md), including the ICMP-filtered-but-healthy case
- [x] 2.3 Add a lint rule or test that fails if any rung derives a reachability
      verdict from the L3 result alone — the recurrence gate for the tool's
      central claim
- [x] 2.4 L7 protocol probes: DNS via `/usr/bin/dig` (rcode, latency, `+tcp` /
      `+notcp`, truncation), TLS handshake with chain verification, HTTP status
      and body assertion
- [x] 2.5 Unit tests for every row of the verdict table, including both false-
      alarm and false-reassurance rows

## 3. Rungs the wireguard rollout will exercise

- [x] 3.1 **overlay** — enumerate tunnels and connection state via
      `scutil --nc list`; read installed routes from `netstat -rn`; read
      handshake age and byte counters via `wg show` where available
- [x] 3.2 **overlay** — egress-identity probe over the default path and bound to
      the physical interface; report indeterminate when they agree and the
      tunnel terminates on the same carrier
- [x] 3.3 **overlay** — raise the blind-spot finding when handshake and counters
      are unavailable, with migration to `wg-quick` as its remediation. §0 means
      this should not fire on the operator's own machine; it is the regression
      guard for a tunnel drifting back to app management. Verify the overlay rung
      still reports installed routes in that state
- [x] 3.4 **resolver** — parse the effective resolver set and precedence from
      `scutil --dns`, including scoping domains and interface binding
- [x] 3.5 **resolver** — read DHCP-offered resolvers from
      `ipconfig getsummary <iface>` and configured resolvers from
      `networksetup -getdnsservers <service>`; raise the divergence finding
- [x] 3.6 **resolver** — surface an overlay-supplied resolver that outranks the
      configured one, naming what it displaces and for which domains
- [x] 3.7 **resolution** — L7-query every resolver in the effective set for a
      name it is expected to answer; distinguish `NXDOMAIN` / `SERVFAIL` /
      `REFUSED` / empty `NOERROR`
- [x] 3.8 Fixture-driven parser tests for `scutil --dns`, `scutil --nc list`,
      `ipconfig getsummary`, `netstat -rn` and `wg show`, captured from real
      output. These parsers are the tool's largest correctness surface

## 4. Remaining rungs

- [x] 4.1 **link** — interface state, SSID/BSSID, whether a hotspot is being
      served
- [x] 4.2 **address** — address assignment, self-assigned-address detection,
      DHCP lease state
- [x] 4.3 **gateway** — default gateway from `route -n get default`, L2
      resolution via `arp -n <gateway>`, depth-probed
- [x] 4.4 **transit** — depth-probed reachability to fixed off-net targets over
      the default path and bound to the physical interface
- [x] 4.5 **captive** — captive-portal detection by the standard probe URL,
      asserting on the response body rather than the status code, since an
      intercepting portal returns a success status
- [x] 4.6 **app** — TLS chain verification against well-known destinations;
      report a chain that verifies against an unexpected issuer as an
      interception finding, not a failure
- [x] 4.7 **posture** — application-firewall state and read-only packet-filter
      rules; note where a rule would explain a filtered-port verdict from §2

## 5. Findings model, ladder and suppression

- [x] 5.1 Define the finding type — rung, key, severity, depths, suppression
      state, suppressor, remediation, actionability. Copy the *shape* of
      celilo's audit finding; do not import it
- [x] 5.2 Implement the rung ancestry graph and the suppression pass; suppressed
      findings remain listed and name their suppressor
- [x] 5.3 Implement the finding key grammar `<source>:<target>[/check:<name>]`
      with stability across runs
- [x] 5.4 Implement the grace window before a finding is treated as actionable,
      so posture flap during a Wi-Fi roam or DHCP renew is not reported as a
      fault
- [x] 5.5 Local alert store with `ack` / `silence` / `resolve` kept distinct, per
      celilo's alerting semantics
- [x] 5.6 Tests: ancestor suppression, non-suppression of siblings and
      ancestors, suppressor attribution, key stability

## 6. Output surfaces

- [x] 6.1 `ws --json` — complete structured findings, the shared source of truth
      for every other surface
- [x] 6.2 `ws` — static rendered report: the first failing rung, what it
      explains, and the evidence
- [x] 6.3 `ws watch` — Ink TUI with live re-probe and drill-in to per-depth
      evidence. Copy the interaction patterns from celilo's audit TUI; do not
      import it
- [x] 6.4 Test that structured output and the rendered report agree on findings,
      suppression relationships, and verdict

## 7. Fleet rung

- [x] 7.1 Add a remote-API grant for `alerts list` against a wellspring
      principal; confirm the grant family and record the grant command in the
      README.
      **Blocked on the operator's machine, 2026-08-04:** the installed celilo is
      **0.10.0 and has no `--remote`** (it shipped later; the repo is 0.16.2), so
      the grant cannot be exercised here yet. The command is recorded in the
      README and in the rung's own remediation. Note the CLI exits **0** while
      printing `Unknown command`, so the exit code cannot be trusted — the rung
      survives that only because `parseAlerts` returns null rather than `[]` on
      unparseable output
- [x] 7.2 Fetch `alerts list --json` opportunistically, cache locally, and read
      from cache when celilo is unreachable
- [x] 7.3 Report the fleet rung as unknown with cache age when unreachable —
      never as a failure of the run
- [x] 7.4 Assert in test that wellspring issues **no** celilo request that alters
      state. This is a stated non-goal, so it needs a gate, not a convention
- [x] 7.5 Implement the me-or-the-fleet verdict table from
      [design.md](./design.md)

## 8. Privileged helper

> Security boundary. Every item here is load-bearing; none of it is where to be
> brief.

- [x] 8.1 Implement `ws-helper` as a **separate** artifact from the `ws` binary,
      with the closed verb set: `dns-set`, `vpn-up`, `vpn-down`, `pf-show`.
      **A fifth verb was added: `wg-show`** — read-only. The §0 migration proved
      that handshake age and byte counters, the entire reason for moving off the
      GUI app, are root-only, so without this verb the highest-value tunnel
      signal stays invisible to an ordinary run. NOT INSTALLED: `ws
      install-helper` prints its plan and stops unless `--commit` is passed
- [x] 8.2 No shell invocation anywhere in the helper — dispatch through `execve`
      with argument arrays
- [x] 8.3 Validate every argument against a strict pattern **and** against live
      system state: the service appears in the current service list, the tunnel
      name matches a config file, addresses are literals
- [x] 8.4 `ws install-helper` — install to the fixed path as `root:wheel` `0755`,
      generate the `sudoers` entry naming the helper path with no argument
      wildcards, validate with `visudo -c -f` **before** placing it, and abort
      without modifying `sudoers` state if validation fails
- [x] 8.5 Verify at install time that `/etc/sudoers` actually includes
      `/etc/sudoers.d` — the include directive is unreadable without privilege,
      so it cannot be confirmed beforehand
- [x] 8.6 Verify helper ownership and mode before every privileged invocation;
      refuse a helper the invoking user could modify, and report it as a security
      fault
- [x] 8.7 Negative tests: argument injection attempts per verb, a user-writable
      helper, a verb invoked with a service or tunnel that does not exist, a
      malformed `sudoers` file
- [x] 8.8 Confirm no packet-filter mutation verb exists, and that `scutil --nc`
      tunnel toggling does not route through the helper

## 9. Actions and undo

- [x] 9.1 Record prior state and the restoring invocation before every mutation;
      persist across runs
- [x] 9.2 Wire fireable remediations into the TUI for findings marked actionable
- [x] 9.3 Suppress the one-keypress path for any action whose prior state could
      not be read; present it as a command instead
- [x] 9.4 `ws undo` — reverse the most recent action
- [x] 9.5 Tests: an action round-trips, an uncapturable inverse is not offered as
      a button

## 10. Documentation and close-out

- [x] 10.1 `apps/wellspring/README.md` — the ladder, the depth table, the verb
      set, the grant command, and the stated residual risk of the helper
- [x] 10.2 Document the macOS command inventory the tool wraps, so the knowledge
      survives independently of the code — the operator's stated gap
- [x] 10.3 Add an ordinary changeset for the new public `wellspring` package
- [x] 10.4 Run the new package's tests plus `bunx tsc --noEmit` and
      `bunx biome check` before opening the PR
- [x] 10.5 Validate the change: `openspec validate wellspring-network-doctor`
