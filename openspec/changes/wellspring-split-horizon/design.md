# wellspring — declaring split-horizon DNS

## Context

Six domains — `buildyourowninternet.dev`, `celilo.computer`,
`dj-incarnadine.org`, `iamtheinternet.org`, `lunacycle.net`, `peterbanka.org` —
have an internal view served by the resolver in the `dmz` zone. The operator
needs them resolved whether they are on the `internal` VLAN or remote, and the
domain list grows as new domains are added.

Two mechanisms can point macOS at that resolver.

A tunnel's **`DNS =` line** is what is in use today. `wg-quick`'s
`monitor_daemon` calls `set_dns` on every route event *and* re-arms itself on a
two-second timer (`sleep 2 && kill -ALRM`). `set_dns` walks every network
service and runs four `networksetup` invocations against each — read the current
nameservers, read the search domains, write both. With five services that is
~20 process spawns every two seconds, for as long as the tunnel is up, and
nothing converges it. It also rewrites services that have nothing to do with the
tunnel, which is why the Wi-Fi daemon is implicated in what presents as a DNS
problem.

**`/etc/resolver/<domain>`** (`man 5 resolver`) is the static equivalent. Each
file is named after a domain and names the resolver for it. It is read on demand
by `mDNSResponder`, needs no restart, costs nothing ongoing, and — being scoped
to one domain — cannot take the rest of DNS down with it the way a global `DNS =`
line can. That last property matters: `src/helper/main.ts` records the operator
repeatedly bringing tunnels down by hand "because it rewrites DNS to an
unreachable resolver and cut their internet."

The tradeoff is discoverability. `/etc/resolver` is obscure, root-owned, and
outside anything the operator routinely reads. `scutil --dns` does show the
resulting resolvers, but shows them indistinguishably from a VPN's supplemental
ones: it answers "what is scoped" and never "which of these did I write."

wellspring already closes the read half of that gap (shipped in this branch). It
lists the overrides and checks each against `scutil --dns`, separating three
faults that have three different fixes. What remains is that nothing states
*intent*, so "a domain I meant to add and never did" is invisible — there is no
declared state to be missing from.

## User's Vision

Verbatim:

> "can wellspring manage the /etc/resolver overrides itself? Maybe there is a
> `~/.config/wellspring` and it manages both the /etc/resolver updates and the
> search-domain. what do you think?"

And, on the underlying worry:

> "this is not an easy question to answer as domains are being added fairly
> routinely."

So the requirement is not merely "write the files." It is that the domain list
becomes something the operator maintains in one reviewable place, and the
machine is checked against it continuously, so adding a domain is a one-line
edit rather than a remembered ritual in `/etc`.

## Design Decisions

### Decision 1 — the declaration extends the existing config, it does not get its own file

`~/.config/wellspring/config.json` already exists (`src/config.ts:73`), is
already schema-checked, and `loadConfig()` already returns `problems` that
`index.ts` prints loudly on stderr. A second file would be a second source of
truth for no gain (Rule 4.3).

```jsonc
"splitHorizon": {
  "nameserver": "10.0.10.13",
  "domains": ["celilo.computer", "lunacycle.net", "..."],
  "searchDomains": ["lunacycle.net"]
}
```

A single `nameserver` rather than a list per domain, because that is the actual
topology and per-domain resolvers would be speculative generality. If a second
resolver is ever needed the field becomes a union; nothing here forecloses it.

**Absent block means absent feature.** No declaration, no drift findings, no
remediations. The read-half findings already shipped continue to work on their
own, so an operator who never writes this block loses nothing they have today.

### Decision 2 — the helper gets two verbs, in the shape of `dns-set`, not a file-writer

The privileged helper is a fixed allowlist of five verbs (`dns-set`, `vpn-up`,
`vpn-down`, `pf-show`, `wg-show`) reached through a passwordless-root sudoers
entry. Its install prompt states that its safety "rests entirely on the helper's
argument validation," and the author held that line deliberately: `pf-show` and
`wg-show` are read-only because accepting `pfctl -f` would be "passwordless root
by another name."

Writing under `/etc` is a larger capability than anything currently on that
list, so it is added in the same shape:

```
resolver-set   <domain> <address>...
resolver-clear <domain>
```

- `<domain>` is validated against a strict hostname pattern — an **allow-list**
  match, never a scan for bad characters. A "domain" of
  `../../etc/sudoers.d/anything` must be impossible to express, and a deny-list
  is the wrong tool for making something impossible.
- `<address>...` is validated by the existing `isAddressLiteral`, already used
  by `dns-set`.
- The helper composes the path (`/etc/resolver/` + validated domain, fixed
  prefix) and the file body itself. **Neither verb accepts a path or file
  content from the caller.**

Search domains need no new verb: `networksetup -setsearchdomains` is the same
family as the existing `dns-set` and is a single static write, not a loop.

### Decision 3 — REJECTED: automatic enforcement

The tempting version is a wellspring that simply keeps the machine matching the
declaration. It is rejected for two reasons, and the second is decisive.

The first is that unprompted remediation is what caused the incident this whole
line of work came from. wellspring's overlay rung brought up `wg-local` on its
own judgement — it was available, and availability was the only thing weighed —
and produced a 5h31m problem nobody saw. Doing that to root-owned files under
`/etc` is the same failure with higher stakes.

The second is mechanical. **An enforcing wellspring would fight `wg-quick`
directly.** If a tunnel with a `DNS =` line comes up, it rewrites the search
domains on every service every two seconds. A wellspring enforcing its declared
search domains would rewrite them back. Two daemons, each undoing the other,
both calling `networksetup` — a second storm, this one of wellspring's own
making, and worse than the first because both parties would be behaving
correctly by their own rules.

Under the confirmation model this cannot happen: drift is *reported*, the
operator looks at it, and the report names the tunnel as the cause.

### Decision 4 — the domain list is hand-maintained, not read from celilo

These are celilo's fleet domains and celilo knows them, so having celilo supply
the list is tempting. It is rejected: wellspring's entire reason to exist is
working when nothing else does, and a dependency on celilo being reachable
undermines the tool exactly when it is needed.

A later finding of the form "celilo knows a domain that is not in your list"
would be a genuine addition and degrades safely to silence when celilo is
unreachable. Out of scope here.

### Decision 5 — drift is four findings, not one

Each has a different fix, and collapsing them would make the report say less
than it knows:

| finding | meaning | fix |
|---|---|---|
| `declared-missing` | declared domain has no `/etc/resolver` file | write the file |
| `declared-mismatch` | file exists, names a different nameserver | rewrite the file |
| `undeclared` | file exists for a domain not declared | delete it, or declare it |
| `search-domain-missing` | a service lacks a declared search domain | one `setsearchdomains` write |

`undeclared` is `info`, not `warn`: a file the operator wrote deliberately and
has not got round to declaring is not a fault, and treating it as one would
punish adoption. The other three are `warn`.

## Implementation Plan

1. `splitHorizon` block: schema, defaults, validation problems. Absent block
   disables everything downstream.
2. Pure drift computation — declared state plus `state.etcResolver` plus
   `state.configuredDns` in, the four finding kinds out. No I/O, so the whole
   decision table is unit-testable.
3. Helper verbs `resolver-set` / `resolver-clear`, with the domain-pattern
   allow-list and its adversarial tests.
4. Wire the drift findings to remediations through the existing action plumbing,
   recording inverses in the undo ledger.
5. Search-domain drift and its remediation.
6. README: the `splitHorizon` block, and the tradeoff that a scoped resolver for
   an unreachable nameserver times out rather than failing fast.

## Testing Strategy

- **Drift table**: every cell of Decision 5's table, both directions. These are
  pure functions over fixtures, so they are cheap and exhaustive.
- **Path traversal, adversarially**: `../`, absolute paths, `..`, embedded
  slashes, null bytes, empty string, a leading dot, unicode homoglyphs of `/`.
  Each must be *rejected by the validator*, asserted at the validator rather
  than by observing that no file appeared — a test that checks the outcome would
  pass for a validator that accepted the input and failed for an unrelated
  reason.
- **The `pfctl -f` precedent**: assert `resolver-set` rejects any argument that
  is not a validated domain or address literal, so the verb cannot drift toward
  accepting content.
- **Rule 7.6**: every guard above is watched failing before it is trusted. The
  storm work in this branch produced two guards that passed with their logic
  removed; the same discipline applies here.
- **No enforcement**: a test asserting the drift findings are `actionable` but
  that nothing in the run writes without confirmation.

## Critical Files

| file | role |
|---|---|
| `apps/wellspring/src/config.ts` | the `splitHorizon` block and its validation |
| `apps/wellspring/src/state.ts` | `readEtcResolverDir` (shipped) — the actual side |
| `apps/wellspring/src/rungs/resolver.ts` | drift findings (`etcResolverFindings` shipped) |
| `apps/wellspring/src/helper/verbs.ts` | the allowlist; where `resolver-set` lands |
| `apps/wellspring/src/actions.ts` | remediation wiring and undo inverses |

## Deferred

- Reading the domain list from celilo (Decision 4).
- Any form of automatic enforcement (Decision 3).
- Per-domain nameservers (Decision 1).
