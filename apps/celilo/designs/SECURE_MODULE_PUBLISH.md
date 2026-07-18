# Secure Module Publish — kill the publish-token exfiltration anti-pattern

> **Status:** Draft for review (ce-lp0). Investigation + design. Implementation
> is follow-on beads (filed separately). No live secret is touched by this doc.

## Context

Publishing a module to the celilo registry today has **no secure, ergonomic
path**. Every available route forces one of two bad outcomes: a long-lived
admin publish token is **copied off the secure host** (celilo-mgr) onto a dev
laptop, or the operator gives up. This doc analyzes the current state, names
the exact failure modes, evaluates the fixes, and recommends one with a
migration path.

The trigger was a real publish session (Peter): *"module secret values aren't
readable by any CLI … and celilo-mgr can't build the site (no node/npm, no
source checkout), so publish has to run locally with a token value in hand. So
'fetch the value' isn't possible."*

## Current state (what the code actually does)

### The publish path

- `celilo module publish <dir>` builds a `.netapp` locally and `PUT`s it to the
  registry. Auth is a **raw token in the `Authorization` header**
  (`apps/celilo/src/registry/client.ts:146` — `Authorization: <token>`, not even
  `Bearer`).
- The build needs the toolchain + source checkout (e.g. the Astro
  celilo-website site build). **celilo-mgr has neither** — by deliberate design
  (`FORGEJO_CI_PUBLISH.md`: "celilo-mgr is no longer a build system … installing
  build tooling on it reads as a security *and* an architecture problem"). So
  publish runs on the **laptop**.
- Token resolution (`apps/celilo/src/cli/commands/module-publish.ts:78`
  `resolveToken`): **(1)** `--token` flag → **(2)** `CELILO_PUBLISH_TOKEN` env →
  **(3)** local celilo DB `celilo-registry/publish_tokens` secret, first
  non-empty line. On a laptop there is no local celilo DB, so #3 is empty →
  the operator **must** supply the value via #1/#2 → **must copy it off
  celilo-mgr.**

### The token model (more capable than the premise assumed)

The registry already has a real scoped-token system (build-bus Phase 3 /
ISS-0140, `packages/registry-server/src/auth.ts`):

- `publish_tokens` is a **newline-separated list**. Each line is either
  `<token>` (**admin** scope `*` — publish anything **and mint** scoped tokens)
  or `<token> <package>` (**scoped** to one package, cannot mint).
- Tokens are stored **SHA-256 hashed** server-side; cleartext is never
  persisted.
- The registry can **mint and revoke** per-repo scoped tokens at runtime:
  `POST /api/v1/modules/tokens/mint {repo, scope}` (admin-only,
  `server.ts:434`) returns the raw token **once** and persists only its hash
  (`scoped-token-store.ts`); `POST …/tokens/revoke {repo}`. The minted-token
  store is **append-safe** and survives a server restart *and* survives a
  `publish_tokens` overwrite.
- This mint/revoke is exposed as the **`registry_publish` capability**
  (`modules/celilo-registry/scripts/registry-publish-functions.ts`), designed to
  run **on celilo-mgr** where the admin token already lives. Its documented
  purpose is exactly "mint one per-repo token so a compromised runner can ship
  only its own module, never another."

### Premise corrections (found during investigation)

1. **"Module secret values aren't readable by any CLI" is not quite right.**
   `celilo module secret get <module-id> <key>` exists, is wired
   (`apps/celilo/src/cli/index.ts:1373` → `module-secret-get.ts`), and decrypts
   the value. The real constraint is that it needs the **master key**, so it
   only works **on celilo-mgr**. Reading the value there and copying it to the
   laptop *is* the exfiltration anti-pattern — so the premise's *conclusion*
   holds, but the mechanism is "reading requires being on-mgr," not "no CLI can
   read."

2. **The mint path is append-safe already.** Runtime-minted scoped tokens do
   **not** go through `secret set`; they live in the registry's own store. The
   clobber problem below is specifically about the human-managed **bootstrap /
   admin** token list.

## The two failure modes

### F1 — Long-lived admin key exfiltration (the headline)

The token the laptop ends up holding is the **first line of `publish_tokens`**,
which is (per `firstAdminToken`) the **bare admin token** — maximum privilege
(publish *any* module, *mint* new tokens), **no expiry**, revocable only by
rewriting the whole secret. It is copied to a laptop (shell history, clipboard,
`.env`, scrollback) and lives there indefinitely. Blast radius of a leak: total
control of the registry. This is the anti-pattern to eliminate.

### F2 — Clobber-on-rotate (silent breakage)

`secret set` (`apps/celilo/src/cli/commands/secret-set.ts:101-117`) **fully
overwrites** the value — no read-modify-write, no append. Because
`publish_tokens` is a multi-line list, minting a fresh admin token by
`secret set` **clobbers every other line** — breaking any other holder (e.g. an
external CI token, a scoped token seeded the same way). There is **no
append-safe CLI path** for the bootstrap token list today. Rotation is
therefore a foot-gun: the safe operation (add a new token, remove the old one
later) is impossible through the CLI.

Also worth noting: `authorize()` checks scope only
(`auth.ts:96`) — there is **no TTL check**. `ScopedTokenEntry` records
`mintedAt` but nothing reads it, so even scoped tokens are immortal until
explicitly revoked. "Scoped" ≠ "short-lived" yet.

## Options evaluated

| # | Option | Kills F1? | Cost | Notes |
|---|--------|-----------|------|-------|
| a | **Forge builder** builds+publishes; token is an org secret on the runner | ✅ for CI | High (needs `vm` infra type) | The strategic end-state (`FORGEJO_CI_PUBLISH.md` Phase 2). Doesn't help the *interactive* operator today. |
| b | **Publish proxy**: laptop builds, uploads `.netapp` to on-mgr, mgr pushes with its token | ✅ (token never leaves) | Medium-High | New upload/relay endpoint + `publish --artifact` skip-build mode + streaming big tarballs. Strongest, but most plumbing. |
| c | **Scoped + short-lived tokens** minted on-mgr, handed to the laptop | ✅ (only a narrow, expiring token leaves) | **Low** — mint/revoke + remote API already exist; needs only TTL + a thin verb | Half-built. What briefly touches the laptop is single-module + expiring + revocable. |
| d | **Append-safe token management / clobber fix** | — (prerequisite) | Low | Needed regardless of a–c; unblocks safe rotation. |
| e | **Signing + authentik identity** (`MODULE_PACKAGE_SIGNING.md`) | Partially (revocable per-user tokens) | High (needs authentik deployed) | Orthogonal identity/integrity layer; complements, doesn't replace, authorization. |

### Why not (b) as the primary

(b) is the most secure — literally zero secret material on the laptop. But over
(c) it buys marginal security (a scoped, minutes-long, single-module token is
already low blast radius) for real cost: a new artifact-upload path through the
remote API, a skip-build publish mode, and streaming multi-MB `.netapp`s. Keep
it documented as the option to reach for if we ever want *no* secret on the
laptop at all — but it's not the cheapest correct fix.

### Why not (a) or (e) as the primary *now*

Both are the right long-term shape and both are **already designed** in sibling
docs. But (a) is gated on the not-yet-built `vm` infra type and only serves
automated CI publishes; (e) is gated on an authentik deployment. Neither helps
the operator who wants to publish one module from their laptop this week. They
are the convergence targets, not the near-term deliverable — and, crucially,
**(c) is the substrate both build on**: (a)'s per-repo runner secret is a minted
scoped token, and (e) swaps the scoped token's *issuance* for authentik without
changing the "narrow, revocable token authorizes the push" shape.

## Recommendation

**Adopt (c) as the near-term deliverable, on top of the (d) prerequisite,
converging to (a) for automated publishes, with (e) as the long-term identity
layer.** Concretely:

### The flow (interactive operator, laptop)

```bash
# Laptop asks celilo-mgr to mint a narrow, expiring token for ONE module.
# The admin token never leaves celilo-mgr; the mint runs there.
celilo --remote celilo-api@celilo-mgr registry mint-token \
  --module celilo-website --ttl 15m
# → prints a fresh token scoped to celilo-website, expiring in 15 minutes.

# Laptop publishes with that token (existing --token path). Build happens
# where the toolchain is (laptop); auth happens with a throwaway key.
celilo module publish ./modules/celilo-website --token <scoped-token>
```

What touches the laptop is a token that can publish **one module** and
**auto-expires in minutes** — a leak is near-worthless and self-healing. The
long-lived admin token stays on celilo-mgr, always. This satisfies the hard
requirement: *no long-lived publish key leaves the secure host.*

### What has to be built (minimal, mostly wiring)

1. **(d, ship first — independent) Append-safe admin-token management.**
   Stop hand-editing `publish_tokens` through the clobbering `secret set`. Add
   `registry token add`/`registry token rm` (read-modify-write on the list, run
   on-mgr) so rotating the admin/bootstrap token no longer clobbers other
   holders. Backward compatible; unblocks safe rotation today regardless of the
   rest.

2. **(c1) TTL on scoped tokens.** Add `expiresAt` to `ScopedTokenEntry`, an
   optional `ttl` to the mint endpoint/capability, and an **expiry check in
   `authorize()`**. Fully backward compatible — no `expiresAt` means no expiry,
   so existing tokens and the admin token are unaffected.

3. **(c2) A thin `registry mint-token` CLI verb** wrapping the existing
   `registry_publish` mint capability (which already reads the admin token from
   the on-host secret). Policy/planning/execution stay separated (Rule 10.1): the
   verb is a thin adapter over the capability.

4. **(c3) A remote-API grant** so a laptop principal can trigger *only* the mint
   (`celilo api grant <principal> --can registry:mint-token`), never a shell,
   never the admin token (`v2/API_COMMUNICATION.md` principal→grants model).

5. **Docs/skills:** update `/ship-alpha` and `/celilo-release` to *mint-then-
   publish* instead of "copy `publish_tokens` to the laptop," and drop that
   guidance from `module-publish.ts`'s help text.

Note the `CELILO_PUBLISH_TOKEN` env fallback (resolution #2) **stays** — it's how
the forge builder (a) and external CI inject their (now scoped, minted) token
without a DB. This design doesn't remove it; it removes the *human* copying the
*admin* token.

## Migration path

1. **(d)** Ship append-safe admin-token add/rm. Immediately makes rotation safe;
   no behavior change for existing publishes.
2. **(c1)** Add TTL to scoped tokens (backward compatible).
3. **(c2 + c3)** Add `registry mint-token` + the `registry:mint-token` remote
   grant. Document the laptop mint-then-publish flow; update the two skills.
4. **Deprecate** the "copy the admin token to the laptop" guidance. Keep the env
   fallback for CI/builder.
5. **Converge (a):** automated publishes move to the forge builder, each repo's
   Actions secret set to a **minted per-repo scoped token** (the documented
   purpose of the mint API), not the admin token.
6. **Long-term (e):** authentik + Ed25519 signing (`MODULE_PACKAGE_SIGNING.md`)
   replaces the scoped token's *issuance* with introspectable, per-user,
   revocable tokens and adds author signatures on top. The "narrow revocable
   token authorizes the push" shape from steps 2–3 is unchanged; only the issuer
   and an added signature layer change.

## Testing strategy

- **Unit:** TTL expiry in `authorize()` (fresh token authorizes; past-`expiresAt`
  token rejected); `registry token add/rm` read-modify-write preserves other
  lines (regression test for F2 clobber); `mint-token` verb returns a
  scope-restricted token that cannot mint.
- **Integration:** `packages/registry-server` mint→publish-scoped→publish-other-
  module-denied; expired-token-denied.
- **E2E (`modules/celilo-registry/e2e/registry-pipeline.test.ts`):** extend to
  mint a scoped+TTL token and publish with it; assert the admin token is never
  required on the publishing side.

## Critical files

**Modified:**
- `packages/registry-server/src/scoped-token-store.ts` — `expiresAt` field, TTL
  on `mint`.
- `packages/registry-server/src/auth.ts` — expiry check in `authorize()`.
- `packages/registry-server/src/server.ts` — `ttl` on the mint endpoint.
- `modules/celilo-registry/scripts/registry-publish-functions.ts` — pass `ttl`
  through the capability.
- `apps/celilo/src/cli/commands/module-publish.ts` — drop the "copy the admin
  token" help guidance.

**New:**
- `apps/celilo/src/cli/commands/registry-mint-token.ts` — thin `registry
  mint-token` verb over the `registry_publish` capability.
- `apps/celilo/src/cli/commands/registry-token.ts` — append-safe `registry token
  add/rm` for the bootstrap list (F2 fix).
- A `registry:mint-token` remote-API grant (`v2/API_COMMUNICATION.md` surface).
- Completion + tests for the above.

**Reference:**
- `apps/celilo/designs/FORGEJO_CI_PUBLISH.md` — the (a) builder end-state.
- `apps/celilo/designs/MODULE_PACKAGE_SIGNING.md` — the (e) identity/signing
  layer.

## Related

- **ce-foa** — npm-package publishing via `release.yml` (the *other* registry,
  npmjs). Same "publish securely" theme, different pipeline; the forge-builder
  convergence (a) is shared.
- **ISS-0140** — the scoped-token system this design extends.
- **ISS-0104 / ISS-0100** — delivery-chain gates (bundle freshness, migration
  apply) that the redeploy side already handles.
