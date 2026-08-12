## Why

`manifest.yml#version` is a required semver read at publish and used by the registry
to order releases and by the poll-CD to derive deploy posture. It looks like it means
"the version of the thing this module installs" — but it doesn't. On wrapper modules
(caddy, authentik, forgejo) it is a hand-typed rumour that tracks *recipe* churn, while
the real upstream version hides in a config var (`authentik_version`, `forgejo_version`)
invisible to celilo. Two concrete costs: (1) bumping `authentik_version` 2024.6 → 2024.10
doesn't change the manifest version, so the registry sees nothing new and the fleet keeps
running the old (possibly-CVE'd) build; (2) "fast vs safe by semver delta" posture is
computed off a number unrelated to what actually changed.

Nothing here is shipped — this is a fleet-wide redefinition of the `version` field. The
compatibility semver already lives separately in `provides.capabilities[].version`
(consumers bind to the capability, never to `module@x`), which frees `manifest.yml#version`
to mean one honest thing: the payload version.

## What Changes

- `manifest.yml#version` SHALL mean the version of the **payload** the module delivers,
  *sourced* from a real thing, not asserted. `+N` remains the recipe revision (the Debian
  `upstream-revision` split celilo already has).
- Every module SHALL declare a `version_source` with `kind: pin | changeset | recipe`:
  - `pin` — wrapper modules ship a small resolver that reads the *same pin they deploy*
    (image tag, `apt` version, `forgejo_version` var) so `version` == what's installed by
    construction.
  - `changeset` — first-party apps author the version via `.changeset/*.md`, consumed by a
    standard celilo mechanism shipped once (apps get it for free).
  - `recipe` — payload-less modules (iptables) stop pretending to have a meaningful semver;
    `+N` does the ordering.
- New `celilo module version` verb SHALL run the declared resolver and stamp
  `manifest.yml#version`.
- New `celilo module check` verb SHALL run the resolver and **fail on drift** (pin: manifest
  ≠ resolved pin; changeset: un-applied changesets would change the version), replacing the
  `checkModuleStale` "source-after-manifest" heuristic.
- Deploy posture SHALL derive from the payload semver delta for `pin`/`changeset` modules;
  `recipe`/`+N` changes default fast, with a per-release override as the escape hatch.

## Capabilities

### New Capabilities

- `module-version-semantics`: the sourced-payload-version model (`version_source` kinds,
  the stamp verb, the drift-check verb, posture derivation).

### Modified Capabilities

<!-- none: the capability-contract semver in provides.capabilities[].version is untouched. -->

## Impact

- Manifest schema — add optional `version_source` (default `recipe` so unmigrated modules
  keep today's behaviour).
- `apps/celilo/src/.../module-publish.ts` and `git-hygiene.ts` (`checkModuleStale`) — replace
  the stale heuristic with the drift check.
- New CLI verbs `celilo module version` / `celilo module check` (+ completion registration).
- The `changeset` mechanism ships once in `@celilo/cli` (or a shared module hook).
- Wrapper modules (caddy, authentik, forgejo, technitium) each add a `pin` resolver; apps
  (lunacycle, celilo-website) adopt `changeset`; payload-less modules stay `recipe`.
- Related: celilo#232 (app-CD trips the stale-manifest gate every merge) becomes the narrow app-side rider (app modules skip the stale gate,
  order by `+N`, use changesets for changelog/posture) on top of this model.
