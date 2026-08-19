## Why

The operator's six split-horizon domains resolve only through the resolver in the
`dmz` zone. Today the only thing pointing macOS at that resolver is a `DNS =`
line in a `wg-quick` tunnel config, and on macOS that line is expensive in a way
nothing warns you about: while the tunnel is up, `wg-quick`'s monitor re-applies
the resolver to **every** network service every ~2 seconds, forever. Measured on
the authoring machine on 2026-08-19: 114 `networksetup` processes per 10 seconds,
sustained for 5h31m, holding `airportd` at 66.7% CPU, `configd` at 11.3%,
`opendirectoryd` at 5.3%, and load average at 122.

`/etc/resolver/<domain>` does the same job statically, for free. But it moves the
problem rather than solving it, and the operator named the new problem exactly:

> "I'm afraid I'll lose track of some random directory in `/etc`."

That is a fair objection. Six files in `/etc`, written once, silently shaping
every lookup, are precisely the configuration nobody remembers — and the domain
list grows as new domains are added, so the drift is continuous rather than
one-off.

wellspring already reports what `/etc/resolver` contains and whether each entry
is actually in effect (shipped: `resolver:etc-resolver/check:declared` and the
`override-empty` / `override-inert` / `override-displaced` faults). That is the
read half. This change adds the write half: a **declaration** the operator owns,
in a file they can keep in version control, and remediations that bring the
machine into line with it — on confirmation, never automatically.

## What Changes

- **A `splitHorizon` block in `~/.config/wellspring/config.json`** declaring the
  desired nameserver, the domains it serves, and the search domains. Validated
  by the existing config loader, whose problems already print loudly on stderr.
- **Drift findings on the `resolver` rung**, comparing declared against actual:
  a declared domain with no `/etc/resolver` file, a file naming the wrong
  nameserver, a file for a domain no longer declared, and a missing search
  domain on a service that should carry it.
- **Two new helper verbs**, `resolver-set` and `resolver-clear`, added to the
  privileged helper's fixed allowlist in the same shape as the existing
  `dns-set`: they take a validated domain and validated address literals, and
  the helper itself composes both the path and the file body. Neither verb ever
  accepts a path or file content from the caller.
- **Remediations behind the existing confirmation flow** — armed with `enter`,
  confirmed with a second `enter`, and recorded in the undo ledger with their
  inverse, exactly like `vpn-up` and `dns-set` today.

## What Does NOT Change

- **wellspring never writes `/etc/resolver` unprompted.** Enforcement without
  confirmation is explicitly rejected; see design.md § Decision 3 for why it
  would recreate the defect this work exists to fix.
- **The domain list is not fetched from celilo.** wellspring's reason to exist
  is working when nothing else does.
