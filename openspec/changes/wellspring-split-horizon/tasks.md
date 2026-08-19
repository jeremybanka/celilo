# wellspring — split-horizon declaration: tasks

> Prerequisite (SHIPPED in this branch): `/etc/resolver` is read into
> `SystemState.etcResolver` and reported by `etcResolverFindings`, including the
> `override-empty` / `override-inert` / `override-displaced` faults. This change
> adds the declaration and the write half on top of that.

## 1. The declaration

- [ ] 1.1 `splitHorizon` block in the config schema: `nameserver`, `domains[]`,
      `searchDomains[]`. Validation problems surface through the existing
      `loadConfig()` `problems` channel.
- [ ] 1.2 An absent block disables every downstream behaviour in this change.
      Asserted, not assumed.
- [ ] 1.3 README: the block, and the "times out rather than fails fast" tradeoff
      when the nameserver is unreachable.

## 2. Drift detection (pure)

- [ ] 2.1 `declared-missing` — declared, no file.
- [ ] 2.2 `declared-mismatch` — file exists, wrong nameserver.
- [ ] 2.3 `undeclared` — file exists, not declared. `info`, not `warn`.
- [ ] 2.4 `search-domain-missing` — a service lacks a declared search domain.
- [ ] 2.5 A tunnel imposing its own resolver is named as the cause instead of
      offering a write it would immediately undo.
- [ ] 2.6 Every cell of the drift table tested both directions, each guard
      watched failing (Rule 7.6).

## 3. Helper verbs

- [ ] 3.1 `resolver-set <domain> <address>...` and `resolver-clear <domain>`
      added to `VERBS`.
- [ ] 3.2 Domain validated by allow-list hostname pattern. Path composed by the
      helper from a fixed prefix.
- [ ] 3.3 Nameservers validated with the existing `isAddressLiteral`.
- [ ] 3.4 Adversarial validator tests: `../`, absolute path, embedded slash,
      leading dot, null byte, empty string, unicode homoglyphs. Asserted **at the
      validator**, not by observing that no file appeared.
- [ ] 3.5 A test that the verbs cannot be handed file content.

## 4. Remediation

- [ ] 4.1 Each drift finding gets a remediation behind the existing arm/confirm
      flow.
- [ ] 4.2 Inverses recorded in the undo ledger before the change runs.
- [ ] 4.3 A test asserting no run writes without confirmation.

## 5. Search domains

- [ ] 5.1 Drift finding and remediation via `networksetup -setsearchdomains`.
- [ ] 5.2 Per-service, since the operator uses more than one.

## Out of scope

- Automatic enforcement of the declaration (design.md § Decision 3).
- Reading the domain list from celilo (§ Decision 4).
- Per-domain nameservers (§ Decision 1).
