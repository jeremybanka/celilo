# Secure Module Publish — kill the publish-token exfiltration anti-pattern

> **Status:** Design DECIDED (ce-lp0), ready to implement. Peter corrected two
> premises from the first draft (the `vm` provisioning type has shipped;
> Authentik is live in prod), reviewed the options, and made the design
> decisions recorded in §5. This revision keeps the original investigation (it
> was sound), re-frames the threat model, and records the chosen design + a
> migration path + sequenced implementation beads. Investigation was read-only —
> no live secret is touched, nothing is published by this doc.

## 1. Context

Publishing a module to the celilo registry today has **no secure, ergonomic
path**. Every available route forces one of two bad outcomes: a long-lived,
maximum-privilege **admin publish token is copied off the secure host**
(celilo-mgr, where the master key lives) onto **a module contributor's
machine** — or the contributor gives up.

**Threat model, generalized (not "the laptop"):** *a long-lived, high-privilege,
**shared** secret must never have to leave the secure host onto **any** module
contributor's machine — whoever they are, on whatever machine they use.* The
first draft framed this as "the laptop"; the real case is the general one: any
person contributing a celilo module wants to publish it.

The trigger was a real publish session (Peter): *"module secret values aren't
readable by any CLI … and celilo-mgr can't build the site (no node/npm, no
source checkout), so publish has to run locally with a token value in hand. So
'fetch the value' isn't possible."*

## 2. Current state (what the code actually does)

### The publish path

- `celilo module publish <dir>` builds a `.netapp` locally and `PUT`s it to the
  registry. Auth is a **raw token in the `Authorization` header**
  (`apps/celilo/src/registry/client.ts:146` — `Authorization: <token>`, the
  server strips an optional `Bearer ` prefix).
- The build needs the toolchain + source checkout (e.g. the Astro
  celilo-website site build). **celilo-mgr has neither** — by deliberate design
  (`FORGEJO_CI_PUBLISH.md`: "celilo-mgr is no longer a build system … installing
  build tooling on it reads as a security *and* an architecture problem"). So
  publish runs on the **contributor's own machine**.
- Token resolution (`apps/celilo/src/cli/commands/module-publish.ts:78`
  `resolveToken`): **(1)** `--token` flag → **(2)** `CELILO_PUBLISH_TOKEN` env →
  **(3)** local celilo DB `celilo-registry/publish_tokens` secret, first
  non-empty line. On a contributor's machine there is no local celilo DB, so #3
  is empty → the contributor **must** supply the value via #1/#2 → **must copy
  it off celilo-mgr.**

### The token model (more capable than the first premise assumed)

The registry already has a real scoped-token system (build-bus Phase 3 /
ISS-0140, `packages/registry-server/src/auth.ts`):

- `publish_tokens` is a **newline-separated list**. Each line is either
  `<token>` (**admin** scope `*` — publish anything **and mint** scoped tokens)
  or `<token> <package>` (**scoped** to one package, cannot mint).
- Tokens are stored **SHA-256 hashed** server-side; cleartext is never
  persisted (`auth.ts:32-34`, `hashToken`).
- The registry can **mint and revoke** per-repo scoped tokens at runtime:
  `POST /api/v1/modules/tokens/mint {repo, scope}` (admin-only, `server.ts:434`)
  returns the raw token **once** and persists only its hash
  (`scoped-token-store.ts`); `POST …/tokens/revoke {repo}`. The minted-token
  store is **append-safe** and survives a server restart *and* a
  `publish_tokens` overwrite.
- This mint/revoke is exposed as the **`registry_publish` capability**
  (`modules/celilo-registry/scripts/registry-publish-functions.ts`), designed to
  run **on celilo-mgr** where the admin token already lives.

### Premise corrections (found during investigation — still hold)

1. **"Module secret values aren't readable by any CLI" is not quite right.**
   `celilo module secret get <module-id> <key>` exists and decrypts the value
   (`apps/celilo/src/cli/index.ts:1374` → `module-secret-get.ts`). The real
   constraint is that it needs the **master key**, so it only works **on
   celilo-mgr**. Reading the value there and copying it to a contributor's
   machine *is* the exfiltration anti-pattern — so the premise's *conclusion*
   holds; the mechanism is "reading requires being on-mgr," not "no CLI can
   read."
2. **The runtime-mint path is append-safe already.** Minted scoped tokens do
   **not** go through `secret set`; they live in the registry's own store. The
   clobber problem (F2) is specifically about the human-managed **bootstrap /
   admin** token list.

## 3. The two failure modes

### F1 — Long-lived admin key exfiltration (the headline)

The token a contributor ends up holding is the **first line of `publish_tokens`**,
which is (per `firstAdminToken`) the **bare admin token** — maximum privilege
(publish *any* module, *mint* new tokens), **no expiry**, revocable only by
rewriting the whole secret. Copied to a contributor's machine (shell history,
clipboard, `.env`, scrollback), it lives there indefinitely. Blast radius of a
leak: **total control of the registry.** This is the anti-pattern to eliminate.

### F2 — Clobber-on-rotate (silent breakage)

`secret set` (`apps/celilo/src/cli/commands/secret-set.ts`) **fully overwrites**
the value — no read-modify-write, no append. Because `publish_tokens` is a
multi-line list, minting a fresh admin token by `secret set` **clobbers every
other line** — breaking any other holder (external CI token, a scoped token
seeded the same way). There is **no append-safe CLI path** for the bootstrap
token list today. Rotation is a foot-gun.

Also: `authorize()` checks scope only (`auth.ts:95-99`) — **no TTL check**.
`ScopedTokenEntry` records `mintedAt` but nothing reads it, so even scoped
tokens are immortal until explicitly revoked. "Scoped" ≠ "short-lived" yet.

## 4. Corrected premises (the two facts that shaped the decision)

The first draft treated the two strongest options as gated on infrastructure
that hadn't shipped. Both have shipped. Verified against live code:

### 4a. The `vm` provisioning type has shipped — forge-builder is now viable

Precise framing: **`vm` is not a new top-level infra type.** It is a Proxmox
*provisioning variant of `container_service`* — the discriminator
`requires.system.type: lxc | vm` (`apps/celilo/src/manifest/schema.ts:316-322`;
`InfrastructureType` stays `'machine' | 'container_service'`,
`types/infrastructure.ts:111`). As a provisioning path it is **shipped**:
`proxmox_vm_qemu` terraform, generator DNS injection
(`templates/generator.ts:189`), terraform-safety whitelist
(`terraform-safety.ts:20`), and the `vm_template` service-add wiring
(`service-add-proxmox.ts`) are all on `main`.

Consequently the **forge-builder** exists end-to-end:
`modules/forgejo-builder` (a Docker-capable VM runner, multi-label) is
code-complete and has been through real deploy iterations. `.forgejo/workflows/
release.yml` is a real build+publish pipeline that injects `CELILO_PUBLISH_TOKEN`
as a **Forgejo repo Actions secret** via the `source_forge` capability
(`modules/forgejo/scripts/source-forge-functions.ts:156-161`) — the token is
decrypted into the job's masked env at run time and **never leaves the runner**;
the PR-validation (`light`) runner gets none of the secrets. **Caveat:** the
release workflow's `push` trigger is **deliberately disabled** (`workflow_dispatch`
only, pending ISS-0146), and the builder's first `proxmox_vm_qemu` provision is
flagged as not-yet-battle-tested. So the forge-builder is **built, not armed.**

### 4b. Authentik is live in prod — the `idp` capability is real, but registry-side verification is greenfield

**Issuance is ready.** `modules/authentik` **provides the `idp` capability**
(`manifest.yml:23-38`; contract `packages/capabilities/src/idp.ts:71-97`), which
exposes `create_oidc_client → {client_id, client_secret, provider_id,
application_slug}`, `create_token({username, identifier}) → {token}` (a per-user
API token, idempotent), `create_user`, `revoke_oidc_client`, plus static data
`{auth_url (OIDC issuer https://auth.<domain>), api_url, admin_email}`. Authentik
issues **signed OIDC JWTs** (groups claim, 30-day validity) and publishes a
standard discovery document at
`<issuer>/application/o/<app>/.well-known/openid-configuration`. The canonical
in-repo consumer is **`modules/forgejo`** (`scripts/setup.ts` `wireOidc` calls
`idp.create_oidc_client(...)` and wires it into Forgejo's `openidConnect` auth
source with group-based admin mapping). *(Note: `MODULE_PACKAGE_SIGNING.md`
references a "lunacycle setup-web.ts" pattern — that reference is stale; forgejo
is the live example.)*

**Verification is missing — this is the key finding.** The registry today
authenticates a publish with an **opaque SHA-256-hashed bearer token → scope**
(`auth.ts:95-104`, request path `server.ts:138-140`). It has **no JWT verifier,
no JWKS fetch, no issuer/audience validation, no RFC 7662 introspection client,
and no OIDC library** (`jose`/`jsonwebtoken`/`openid-client` are not
dependencies). The registry manifest `requires` only `public_web` +
`dns_registrar`, not `idp`. celilo has **no token-validation code anywhere** —
every existing OIDC consumer (forgejo) *provisions a client* and delegates
verification to the downstream app.

So the idp path is **half-present**: the identity-provider issues verifiable,
group-claim-bearing tokens; the registry has **zero** machinery to trust them.
Bridging the two is entirely a **registry-side build**: verify the token
(introspection), map a claim to a publish scope, and branch the existing
`authorize()` path to it — reusing the scope model that already exists.

`MODULE_PACKAGE_SIGNING.md` already designs this whole model (Authentik-issued,
per-user, revocable tokens + Ed25519 author signatures). Its stated Phase 1
**prerequisite** was "authentik must be deployed before celilo-registry's Phase 1
ships." That prerequisite is now met — which is why the identity-provider path
becomes the chosen design rather than a long-term aspiration.

## 5. The decided design

The options (a–e + a signing overlay) were evaluated in the review draft. The
decisions below (Peter's) select and bound the design.

### Primary path — idp-issued identity, REQUIRED

**A running identity provider is a prerequisite for running a celilo
registry.** There is **no long-lived-token fallback for human contributors** —
the scoped-token "mint-then-publish" fallback (draft option c) is **not built**.
Requiring an idp is a legitimate, clean prerequisite and avoids maintaining a
second, weaker authorization path.

A module contributor authenticates **as themselves** via the idp; the registry
verifies that identity and authorizes the publish by mapping the identity's
claims to publish rights. No shared, long-lived, high-privilege secret ever
leaves the secure host. Because it goes through the **generic `idp` capability**
(issuer discovery + standard OIDC), it works against **any** idp, not just
Authentik.

### Decisions

- **[D-A] Token verification: RFC 7662 introspection (online).** The registry
  POSTs the presented token to the idp's introspection endpoint using its own
  OIDC client credentials and reads back `{active, sub, groups, exp, …}`. No new
  crypto/JWT dependency; **revocation is instant** (revoke at the idp → the next
  publish sees `active:false`); works directly with the token `idp.create_token`
  mints. The availability coupling (idp must be up to publish) and the added
  `requires: idp` on the registry are accepted — publishing is not
  latency-critical and the registry already depends on the idp. *(A JWKS/JWT
  offline verifier was considered and rejected: the juice isn't worth the
  squeeze — a new dependency and weaker revocation for a benefit we don't need.)*

- **[D-B] Sequencing: go straight to the idp path.** No interim scoped-token
  contributor fallback is built (see Primary path). The append-safe token-list
  fix (F2, below) still ships as independent hygiene, and the forge-builder CI
  path is retained, but the human contributor path is idp-only from the start.

- **[D-C] Authorization: hybrid group + owner table.** A verified identity's
  **group** claim gates "may publish at all" (an admin group retains `*`,
  covering the operator); a registry-side **module-owner table** gates "which
  modules" (a verified identity may publish only modules it owns). Ownership is
  **first-publish-claims a name, admin can reassign** (low-friction, npm-style).
  This defends the confused-deputy case (Author-A cannot publish Author-B's
  module) and is the model `MODULE_PACKAGE_SIGNING.md` already assumes.

- **[D-D] Couple identity-authz with Ed25519 signing.** ce-lp0 delivers the
  identity/authorization **and** the author-signing integrity layer together —
  i.e. this design realizes **`MODULE_PACKAGE_SIGNING.md` Phase 1** as one
  effort, not two. Rationale: a stolen token is only *fully* defended when the
  registry also verifies an author signature against a registered pubkey
  (signing-doc threat #3); shipping identity-authz without signing would leave
  that gap and the "registry may substitute bytes" gap open. The
  idp-identity/introspection work is a shared prerequisite for both, so coupling
  wastes nothing.

- **[D-E] Surface: first-class `celilo` CLI verbs.** All the operator- and
  contributor-facing commands (token management, mint, author key management,
  ownership) are **first-class `celilo` CLI commands** for ergonomics and
  discoverability (consistent UX + tab completion), even though the registry
  *server* is what performs verification. celilo core is the front door; the
  registry-server owns the allow/deny decision.

### Retained and rejected

- **Retained — forge-builder for automated/CI publishes.** Now viable (`vm`
  shipped). Automated publishes run on the builder with a machine credential
  injected as a Forgejo Actions secret (a minted scoped token, or an idp machine
  identity via client-credentials — decide at implementation), never the admin
  token; arm the ISS-0146 trigger. This is the CI convergence, tracked with
  `FORGEJO_CI_PUBLISH.md`.
- **Retained — [F2] append-safe token management.** `celilo registry token
  add`/`rm` (read-modify-write on the bootstrap/admin list) so rotating the
  admin/bootstrap or CI token no longer clobbers other holders. Independent
  hygiene; ships first; unaffected by the idp path.
- **Retained — scoped-token infra (ISS-0140)** stays for the forge-builder's
  machine token; it is simply **not** exposed as a human-contributor fallback.
- **Rejected — publish proxy (draft option b).** Marginal gain over the idp
  path for real plumbing cost. Not pursued.
- **Rejected — scoped-token human fallback (draft option c).** Superseded by
  the idp-required decision.

## 6. End-to-end flows (from `MODULE_PACKAGE_SIGNING.md`, adopted)

**Contributor onboarding + publish:**
1. Contributor logs into the celilo portal (OIDC via the idp), obtains a per-user
   API token bound to their identity.
2. `celilo author init` (first-class CLI): generates an Ed25519 keypair locally
   (`~/.config/celilo/author.key`, mode 0600), accepts the token (`--token` /
   `CELILO_PUBLISH_TOKEN`), and registers the pubkey with the registry over the
   authenticated session (registry **introspects** the token, records
   `(user, pubkey, status=active)`).
3. `celilo module publish <dir>`: builds the `.netapp`, signs the bytes with the
   author key, uploads artifact + author signature + token.
4. Registry intake: **introspect** token (must be `active`; `sub` = user) →
   check the user's group grants publish + owns the module name (**D-C**) →
   verify the author signature against the registered pubkey → counter-sign with
   the registry key → store.

**Install (unchanged from the signing doc):** `celilo module import` verifies the
registry signature (hardcoded registry pubkey in the CLI) and the author
signature (fetched active pubkey), strict — drops the `--skip-verify` default.

## 7. Migration path

1. **[F2, independent] `celilo registry token add/rm`** — append-safe
   read-modify-write on the bootstrap/admin token list. Immediately makes
   rotation safe; no behavior change for existing publishes.
2. **Registry gains `requires: idp`** and provisions an introspection OIDC
   client via `idp.create_oidc_client` on install.
3. **Introspection verify-bridge in registry-server** — RFC 7662 client, a
   claim→scope path branched off `authorize()`, the module-owner table (D-C).
   Reuses the existing scope model downstream.
4. **Author signing (D-D)** — author keypair CLI (`celilo author
   init/rotate/revoke`), registry pubkey table + counter-sign on intake, strict
   verify on install (drop `--skip-verify`), hardcoded registry pubkey in the CLI.
5. **Contributor portal token flow** — the celilo portal section to mint/list/
   revoke per-user API tokens (idp-issued).
6. **Deprecate** the "copy the admin token to a contributor machine" guidance;
   drop it from `module-publish.ts` help and the `/ship-alpha` + `/celilo-release`
   skills. Keep the `CELILO_PUBLISH_TOKEN` env fallback for CI/builder injection.
7. **Converge (forge-builder)** — automated publishes move to the builder with a
   machine credential; arm ISS-0146.

## 8. Testing strategy

- **Unit:** introspection verifier accepts an `active` token and rejects
  `active:false`/expired; claim→scope maps a `groups` claim to the right
  packages and denies others; owner-table check (owner publishes; non-owner
  denied; admin group bypasses); `registry token add/rm` read-modify-write
  preserves other lines (F2 regression); author-signature verify (good sig
  passes; wrong/unregistered key refused).
- **Integration:** `packages/registry-server` — idp-token→introspect→
  owner-check→signature-verify→publish; revoked-at-idp → next publish denied;
  confused-deputy (Author-A publishing Author-B's module) denied.
- **E2E (`modules/celilo-registry/e2e/registry-pipeline.test.ts`):** publish end
  to end with an idp-issued identity token + author signature; assert the admin
  token is **never** required on the publishing side; assert install verifies
  both signatures strict.

## 9. Critical files

**Modified:**
- `packages/registry-server/src/auth.ts` — introspection-verified identity →
  claim→scope branch in `authorize()`; owner-table check.
- `packages/registry-server/src/server.ts` — JWT/opaque-token routing; intake
  introspection + signature verification + registry counter-sign.
- `packages/registry-server/src/scoped-token-store.ts` — (retained) admin/CI
  token store; optional TTL if the forge-builder path wants bounded machine
  tokens.
- `modules/celilo-registry/manifest.yml` — add `requires: idp`; provision an
  introspection OIDC client on install.
- `apps/celilo/src/cli/commands/module-publish.ts` — sign before upload; drop the
  "copy the admin token" help guidance; token semantics shift to idp-issued.
- `apps/celilo/src/registry/client.ts` — carry author signature + `Bearer` token.
- `apps/celilo/src/cli/index.ts` (+ `completion.ts`) — register the new verbs.

**New (first-class `celilo` CLI + registry-side, per D-E):**
- `apps/celilo/src/cli/commands/registry-token.ts` — append-safe `registry token
  add/rm` (F2 fix).
- `apps/celilo/src/cli/commands/author.ts` — `celilo author init/rotate/revoke`
  (Ed25519 keypair + pubkey registration).
- `apps/celilo/src/cli/commands/registry-owner.ts` — ownership view/reassign
  (admin).
- Registry-side: RFC 7662 introspection client, module-owner table, author
  pubkey table (versioned history), registry signing key + counter-sign.
- Hardcoded registry pubkey in the CLI (`registry-pubkey.ts`).
- Completion + tests for all of the above.

**Reference:**
- `apps/celilo/designs/MODULE_PACKAGE_SIGNING.md` — the identity + signing model
  this design realizes (Phase 1); read alongside this doc.
- `apps/celilo/designs/FORGEJO_CI_PUBLISH.md` — the forge-builder CI end-state.
- `apps/celilo/designs/VM_INFRA_TYPE.md` — the shipped `vm` provisioning variant.

## 10. Related

- **ce-foa** — npm-package publishing via `release.yml` (the *other* registry,
  npmjs). Same "publish securely" theme; the forge-builder convergence is shared.
- **ISS-0140** — the scoped-token system this design retains for CI.
- **ISS-0146** — the disabled forge-builder release trigger to arm.
- **ISS-0104 / ISS-0100** — delivery-chain gates the redeploy side already handles.

## 11. Implementation beads (to sling — re-sequenced for the decided design)

Because **D-D couples this with signing**, ce-lp0's build == `MODULE_PACKAGE_SIGNING.md`
Phase 1. Proposed sequence (mayor to sling; dedupe with any existing signing-doc
tracking):

1. **[F2, independent — ship first]** `celilo registry token add/rm` append-safe
   management. *(Existing ce-8at covers this — keep.)*
2. **Registry `requires: idp` + introspection OIDC client** provisioned on install.
3. **Introspection verify-bridge** in registry-server: RFC 7662 client + claim→
   scope branch in `authorize()`.
4. **Authorization model (D-C):** module-owner table + first-publish-claims +
   admin-reassign; `celilo registry owner` verbs.
5. **Author signing (D-D):** `celilo author init/rotate/revoke`, pubkey table,
   registry counter-sign, strict verify-on-install (drop `--skip-verify`),
   hardcoded registry pubkey.
6. **Contributor portal token flow** (idp-issued per-user tokens: mint/list/revoke).
7. **Docs/skills:** deprecate admin-token copying; update `/ship-alpha`,
   `/celilo-release`, `module-publish` help.
8. **[CI convergence]** forge-builder automated publish + arm ISS-0146 (tracked
   with `FORGEJO_CI_PUBLISH.md`).

*Superseded by the decisions:* the scoped-token contributor-fallback beads
(previously ce-9xm TTL / ce-ec9 mint-verb-for-humans) are **dropped** as
human-facing work — TTL survives only as an optional bound on the forge-builder's
machine token (folded into step 8 if wanted).
