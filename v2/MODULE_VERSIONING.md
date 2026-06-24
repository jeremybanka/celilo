# Module Versioning — what `manifest.yml#version` means, and how to make it true

## Status

**Proposed. 2026-06-24.** A fleet-wide redefinition of the module `version`
field, from a hand-typed number that means different things on different modules
into a single, sourced, honest fact: **the version of the software the module
delivers.** Spun out of the ISS-0149 discussion (app-CD stale-manifest gate) once
it became clear the gate was a symptom of an unstated `version` semantics, not
the disease. ISS-0149 becomes the narrow app-side rider on top of this.

## Context

`manifest.yml#version` is a required semver (`^\d+\.\d+\.\d+$`), read directly at
publish (`module-publish.ts`), used by the registry to order releases and by the
poll-CD to derive deploy posture (fast/safe by semver delta, ISS-0138). It looks
like it should mean "the version of the thing this module installs." It doesn't:

| module | `manifest.yml#version` | what it actually deploys |
|---|---|---|
| `caddy` | `2.1.0` | some Caddy (unknown — the number tracks *recipe* churn) |
| `authentik` | `1.2.0` | `ghcr.io/goauthentik/server:2024.6` |
| `forgejo` | `0.2.0` | forgejo `v{{forgejo_version}}` (a real Codeberg release) |
| `lunacycle` | `1.0.1` | its own app code |

Every wrapper module's `version` is an **unsubstantiated rumour** — hand-typed,
starting near `1.0.0`/`0.1.0`, bumped on recipe changes, correlated with nothing
a consumer or operator can check. The real upstream version lives in a config var
(`authentik_version`, `forgejo_version`) and is invisible to celilo. Two concrete
costs:

1. **Upstream updates don't propagate.** Bump `authentik_version` 2024.6 → 2024.10
   and the manifest version doesn't change, so the registry sees nothing new and
   the fleet keeps running the old (possibly-CVE'd) authentik until someone *also*
   hand-bumps the manifest.
2. **Posture is noise.** "fast vs safe by semver delta" is computed off a number
   unrelated to what's actually changing.

## The three concerns hiding in one field

The confusion is that one field is being asked to carry up to three independent
things. They move independently and belong in three places:

| concern | question it answers | where it belongs |
|---|---|---|
| **Capability contract** | "what interface do I promise consumers?" | `provides.capabilities[].version` (already!) |
| **Payload version** | "what version of the deployed thing is this?" | `manifest.yml#version` |
| **Recipe revision** | "did the packaging change without the payload?" | the `+N` auto-revision |

The key unlock: **the capability contract is already versioned separately.**
caddy's manifest says `version: 2.1.0` *and* `provides: public_web@3.1.0`, and
consumers bind to the capability — lunacycle says `requires: public_web@3.0.0`,
never `caddy@2.x`. So the load-bearing compatibility semver lives in `provides`
and is **untouched by this design.** That frees `manifest.yml#version` to mean one
honest thing.

## Decision

**`manifest.yml#version` is the version of the payload the module delivers, and it
is *sourced*, not asserted. `+N` is the recipe revision.**

This is the Debian model (`caddy_2.8.4-2`: upstream `2.8.4`, packaging `-2`), and
celilo already has both halves — it was just pointing the upstream half at the
wrong thing.

- **Payload bump** (Caddy 2.8.4 → 2.8.5) → `version` changes → registry sees newer
  → fleet upgrades. Posture is correct (major upstream → safe + backup).
- **Recipe-only change** (you fixed the Caddyfile template, Caddy unchanged) →
  `version` stays, `+N` increments → still propagates, fast. Proven: lunacycle
  published `1.0.1+1…+4` — same version, incrementing `+N` — on recipe/content
  changes, so recipe fixes ship without touching `version`.
- **Capability contract** stays in `provides.capabilities[].version`, bumped on
  contract change, consumed by negotiation. Orthogonal to all of the above.

### The central primitive: every module declares a *version source*

A module's payload version must come from a real thing, or it's a rumour again.
So every module declares **how to resolve the version it delivers**, and celilo
*stamps* that into `manifest.yml#version` and *checks* it never drifts. There are
three kinds, keyed to the module's nature (this is the capability-vs-application
axis surfacing as a versioning axis):

```yaml
# manifest.yml
version_source:
  kind: pin | changeset | recipe
  # kind: pin       → resolver returns the upstream version it installs
  resolver: ./celilo/scripts/resolve-version.ts
```

1. **`pin`** — *wrapper modules* (caddy, authentik, forgejo, technitium). The
   payload is external software the module installs at a pinned version. The
   module ships a small **resolver** that reads *the same pin it deploys* and
   returns it — e.g. the `forgejo_version` var, the container image tag, the
   `apt` version. Because the resolver and the deploy read the same pin, `version`
   == what's installed *by construction*. **Each wrapper writes its own resolver**
   (caddy reads its Caddy pin, technitium reads its tag) — there's no universal
   way to know "what version of X am I installing," and that's expected.

2. **`changeset`** — *first-party apps / content* (lunacycle, celilo-website,
   `@celilo/cli` itself). The payload is the module's own code; there's no external
   pin to read. The version is *authored* via changesets, and a **standard celilo
   mechanism** (shipped once — see below) consumes `.changeset/*.md` and stamps
   `manifest.yml#version`. This is the "standard way for TypeScript apps" — apps
   get it for free; they don't each reinvent a resolver.

3. **`recipe`** — *payload-less modules* (iptables firewall rules, pure
   orchestration/config). There's no software version to track. `version` is
   honestly just a recipe/ordering number; `+N` does the ordering. We stop
   pretending these have a meaningful semver.

### Stamp + check (what makes it honest)

- **`celilo module version`** (new verb) runs the declared resolver and writes
  `manifest.yml#version`. For `pin`, it's the resolved upstream version; for
  `changeset`, it consumes the changesets (bump + CHANGELOG); for `recipe`, no-op
  beyond an optional changeset-driven bump.
- **`celilo module check`** runs the resolver and **fails on drift**: for `pin`,
  if `manifest.version` ≠ the resolved pin (you bumped `forgejo_version` but not
  the manifest); for `changeset`, if un-applied changesets would change the
  version. This *replaces* the current `checkModuleStale` "source-after-manifest"
  heuristic (`git-hygiene.ts`) with a check that's about the real thing.

### Deploy posture under the new model

- `pin` / `changeset`: posture from the payload semver delta (Caddy 8→9 = safe +
  backup; patch = fast). Now meaningful.
- recipe-only (`+N`) changes: fast. A *risky* recipe change that wants a safe
  deploy uses the per-release posture override (release metadata, ISS-0138) — the
  escape hatch, not the default.
- `recipe`-kind modules and `changeset` apps where semver is ordinal: default
  fast, ordered by `+N`; a changeset can still mark a release "major" to request
  a safe deploy (the bump axis, freed from compatibility duty for apps, is reused
  as a *blast-radius* signal — see ISS-0149).

## Application modules and ISS-0149 (the rider)

For `changeset`-kind app modules the payload is self-defined and, as you noted, a
full semver is mostly theatre — celilo only needs *newer*, which `+N` already
gives. So:

- The old `checkModuleStale` **source-after-manifest gate does not apply to app
  modules** — there's no contract whose version it protects. This is the
  principled form of PR #56's `--app` "skip the stale gate": apps are ordered by
  `+N`, so the gate has nothing to guard.
- Changesets stay useful for apps as **changelog + a posture/risk signal**, not a
  contract semver. `major/minor/patch`, freed from compatibility meaning, denotes
  blast radius.

ISS-0149 is therefore the *narrow* app-side piece — "app modules skip the stale
gate, order by `+N`, use changesets for changelog/posture" — riding on top of this
broader `version_source` model. The lunacycle pr-validate "freshness gate" built
in the build-bus work was the wrong instrument for an app (it imposes
contract-versioning ritual where no contract exists) and should be downgraded to,
at most, a "changeset present" nudge.

## Migration

1. **Add `version_source` to the manifest schema** (optional at first;
   default `recipe` so unmigrated modules keep today's behaviour).
2. **Ship the `changeset` mechanism** (the standard app path) in `@celilo/cli` (or
   a shared module hook) so apps adopt it without bespoke code.
3. **Migrate wrappers one at a time:** add a `pin` resolver, run
   `celilo module version` to stamp the real upstream version. caddy `2.1.0` →
   its actual Caddy (a big one-time jump; the registry just sees "newer" and the
   poll deploys it — harmless, possibly a one-time safe deploy). `module check`
   then keeps it honest forever.
4. **Leave payload-less modules** (`iptables`) as `recipe`.
5. **lunacycle** adopts `changeset` and proceeds immediately — it needs none of
   the wrapper migration (see below).

## Considered & rejected

- **Overload `version` to mean payload *and* recipe.** Rejected — that's the
  current conflation, just relabeled. Package managers split these (deb's
  `upstream-revision`, brew's `revision`) for good reason; celilo already has the
  split (`version` + `+N`).
- **Move the contract semver into `version`.** Rejected — the contract is already
  in `provides`, consumers bind to it, and caddy's contract churn is essential
  (per maintainer: must not be lost). `version` must *not* carry it.
- **One universal "detect the installed version" mechanism.** Rejected — there's
  no generic way to know what version of arbitrary software a module installs;
  wrappers genuinely each need their own resolver. The universal part is the
  *interface* (`version_source`), not the implementation.

## Open questions

- **`version_source.kind` — declared or inferred?** It correlates with "does the
  module `provide` a capability?" but not perfectly (a content module could
  provide one). Lean: explicit `kind`, with a sane default (`recipe`).
- **Big one-time version jumps on wrapper migration** (caddy `2.1.0` → `2.8.x`):
  confirm the registry ordering + poll treat a large forward jump cleanly (expect
  yes — it's strictly newer).
- **Multi-payload wrappers** (a module installing two pinned things): which is
  *the* version? Likely the primary payload, with the rest as informational.

## Related

- Docs: [BUILD_BUS.md](./BUILD_BUS.md), [APP_CI_REFERENCE.md](./APP_CI_REFERENCE.md)
- Issues: ISS-0149 (app-side stale-manifest rider), ISS-0138 (deploy posture),
  ISS-0104 (bundled-capability staleness), ISS-0146 (changesets release flow)
