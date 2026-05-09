# Module Package Signing

## Context

Today, `celilo module install <name>` from the registry hardcodes
`--skip-verify` because there is no working signature-verification
chain. This is the wrong default at exactly the worst boundary: a
registry install is precisely when the operator needs to know the
bytes they're running came from a publisher they trust and weren't
modified in transit or at rest.

The current state has *some* of the moving parts — `.netapp` builds
already include a `signature.sig` file, the registry stores and
serves it, and `--skip-verify` is a flag rather than the only path.
What's missing is the trust model and key-distribution story that
would let verification actually mean something.

This doc lays out the chain-of-custody from module author to
destination machine, the architectural choices we made to get there,
and the concrete Phase 1 scope.

## What we're protecting against

Threat model, in rough priority order:

1. **Tampering in transit.** TLS already covers the wire from
   registry → client, but we don't want to rely on TLS alone (a
   compromised registry, a malicious mirror, a CDN cache poisoning
   issue). Signing means the client verifies the bytes match what
   was published, regardless of how they arrived.

2. **Tampering at rest on the registry.** A registry compromise
   shouldn't let an attacker swap a benign `caddy@2.0.0+1` for a
   malicious one. If the *publisher* signed the artifact and the
   client verifies the publisher's signature, a compromised registry
   can't substitute bytes the publisher didn't sign.

3. **Spoofed publishes.** Someone steals an API token (or it escapes
   via a leaked CI log, mis-scoped secret, etc.). They can push to
   the registry — but they shouldn't be able to push bytes the
   legitimate publisher would have signed. (This requires
   author-signing, not registry-signing, to defend against. It also
   requires *token revocation* — the ability to invalidate a stolen
   token immediately without rotating the author's signing key —
   which we get for free by issuing tokens via authentik.)

4. **Confused-deputy via accidental upload.** Author-A accidentally
   pushes a build of Author-B's module. Without signing, the registry
   has no way to refuse. With author-signing, the registry verifies
   the signature against a registered pubkey and refuses if the
   author doesn't have publish rights for that name.

What we're **not** trying to defend against (yet):
- A compromised author. If the author's private key leaks, that
  publisher's modules are toast until rotation. We don't try to
  detect this in-flight.
- Backdoored source. Signing proves "this came from the publisher,"
  not "this is safe." Code review and reproducible builds are
  separate problems.

## The actors and what they hold

| Actor              | What they have                                       |
| ------------------ | ---------------------------------------------------- |
| **Authentik**      | Source of truth for user identity (OIDC IdP)         |
| **celilo-website** | Authenticated portal (OIDC-protected). Issues API    |
|                    | tokens tied to authentik users. UI for rotating /    |
|                    | revoking tokens, registering pubkeys.                |
| **Module author**  | Authentik account; API token (issued by website);    |
|                    | private signing key (kept on dev machine / CI)       |
| **Registry**       | Author pubkeys per authentik-user, with history;     |
|                    | registry's own signing key. Trusts authentik to      |
|                    | introspect API tokens (RFC 7662).                    |
| **Client (CLI)**   | Trust root: registry's pubkey, baked into the CLI.   |

**Critical separation**: the API token answers "who is this and are
they allowed to push?" (authorization + identity). The signing key
answers "did this user actually produce these bytes?" (authenticity).
They live in different layers and are independently rotatable —
losing the token doesn't compromise signed artifacts; losing the key
doesn't grant unbounded publish rights.

## Decision 1: Author keys are author-generated, never registry-issued

The registry never sees private keys. Authors generate their own
keypair locally; the registry only ever sees pubkeys.

Why:
- If the registry handed out private keys, anyone with admin on the
  registry (or anyone who exfiltrates the registry's DB) impersonates
  every author. The whole point of signing collapses.
- Authors lose the ability to rotate their own keys without the
  registry's involvement. Bad for the author's autonomy and bad for
  the registry's blast radius.
- It conflates "I authorize you to publish under this name" (the
  registry's job) with "I am the author" (the author's job). These
  should be distinct.

**The flow:**
1. Author logs into `celilo.computer` portal (OIDC via authentik),
   generates an API token tied to their authentik identity.
2. Author runs `celilo author init` locally:
   - Generates a fresh Ed25519 keypair.
   - Stores private key at `~/.config/celilo/author.key` (mode 0600).
   - Prompts for the API token from step 1, stores it (or accepts
     `--token <t>`).
   - Uploads pubkey to the registry over an authenticated session
     (registry validates token via authentik introspection, records
     `(authentik-user, pubkey, status=active, valid-from=<now>)`).
3. Subsequent `celilo module publish` signs locally and attaches the
   signature to the upload.

## Decision 2: Both author + registry signatures, strict verification

The author signs. The registry verifies the author's signature on
intake (refuses bad signatures, refuses author keys not registered
for that authentik-user). The registry then *also* signs and stores
both signatures alongside the artifact. The client verifies both.

Considered alternatives:
- **Author-only**: clean end-to-end but gives the client the hard
  problem of distributing every author's pubkey. We dodge that by
  having the registry vouch for authors as part of its second
  signature.
- **Registry-only**: simpler client (one trust root) but a registry
  compromise = full break with nothing to fall back on. Defeats the
  defense-in-depth point of signing in the first place.
- **Both**: gets us E2E author identity AND a single trust root the
  client ships with. Registry compromise loses the registry-sig
  property but the author-sig property still holds — partial
  degradation rather than total break.

**Verification mode: strict from day one.** Both signatures must
verify or the install fails. This means every author must have a
registered pubkey before they can publish, but since the registry
*requires* an authentik-issued token to accept any publish, the
"register a pubkey" step naturally happens during `celilo author
init` before the first `module publish`. There is no chicken-and-egg
to soften.

## Decision 3: Registry pubkey is hardcoded in the CLI

Two options were realistic:

1. **Hardcoded** — `REGISTRY_PUBKEY = '<hex-bytes>'` in CLI source.
   Trivially simple. Trust is rooted in whoever you trust to publish
   `@celilo/cli` to npm. No bootstrap problem.
2. **Fetched from a well-known URL** — flexible rotation, but TOFU on
   first fetch. Trust depends on TLS, which is the thing we said we
   didn't want to depend on alone.

**Phase 1: hardcoded.** Future direction is option 2 once we have
appetite for a rotation flow that doesn't require shipping a CLI
release for every key change.

The downside (rotation requires a CLI release) is real but
manageable: registry-key rotation is rare, the CLI ships from npm
quickly, and operators already routinely run `bun update -g
@celilo/cli`. The hardcoded approach also means a leaked registry
key is a "ship a patch release within hours" emergency rather than a
"hope everyone's caching layer flushes" emergency.

## Decision 4: Algorithm is Ed25519

Considered ECDSA-P256 as an alternative. Both are 128-bit security
level under classical attacks, both break equally under quantum
attack (Shor's algorithm). True post-quantum future-proofing requires
a different family entirely (ML-DSA / SLH-DSA / hybrid schemes) —
not a curve swap.

Ed25519 wins on:
- Speed: 5–10× faster sign, ~3× faster verify on most hardware.
- Key size: 32-byte pubkey vs. 64-byte for P256.
- Ecosystem: signify, age, ssh-keygen, sigstore, openssl, libsodium —
  all default to Ed25519 now.
- Simplicity: deterministic signatures, no nonce-reuse foot-guns.

P256 wins on:
- Older FIPS approval (FIPS 186-4); Ed25519 is FIPS-approved as of
  FIPS 186-5 (2023).
- Slightly more legacy compatibility (npm uses ECDSA-P256 for its
  registry signatures).

For a homelab tool that doesn't need FIPS, Ed25519 is strictly
better. PQC is a future migration regardless of which classical
curve we pick now.

## Decision 5: Author keys have history; tokens are revocable

Author keys are stored as a versioned history per authentik-user,
not atomically replaced.

Schema concept (one row per pubkey, multiple rows per user):

| field         | meaning                                              |
| ------------- | ---------------------------------------------------- |
| `user_id`     | authentik user this key belongs to                   |
| `pubkey`      | the Ed25519 public key                               |
| `status`      | `active` \| `rotated-out` \| `revoked`               |
| `valid_from`  | when this key was registered                         |
| `valid_until` | NULL while active; set when rotated or revoked       |
| `notes`       | optional reason ("rotated via portal 2026-04-12")    |

- `celilo author rotate` adds a new `active` row, marks the previous
  active row as `rotated-out` with `valid_until = now`. Old artifacts
  signed with the rotated-out key still verify (the verifier accepts
  any non-revoked historical key). New publishes must use the active
  key.
- `celilo author revoke <key-fingerprint>` (or via the portal) marks
  the row as `revoked`, which makes the verifier refuse old artifacts
  signed with that key. For compromise scenarios, not graceful
  rotation.

API tokens are tracked separately in the celilo-website + authentik
auth layer. Authentik supports token revocation natively via its
admin API; the registry's introspection call (RFC 7662) returns
`active: false` for revoked tokens, blocking publish attempts
immediately. **Token revocation never affects already-signed
artifacts** — it only blocks new publishes — which is exactly what we
want. A leaked token is a "revoke the token in the portal, mint a
new one" recovery, not a "rotate every signing key" emergency.

## The full publish flow, end to end

1. Author logs into `celilo.computer` (OIDC via authentik), generates
   an API token in the portal. Token is bound to their authentik
   user identity.
2. On their dev box, author runs `celilo author init`:
   - Generates Ed25519 keypair, stores private key at
     `~/.config/celilo/author.key` (mode 0600).
   - Prompts for the API token (or accepts `--token <t>` /
     `CELILO_PUBLISH_TOKEN` env var).
   - Uploads pubkey to the registry. Registry calls authentik
     introspection on the token, gets back `active: true, sub:
     <user>`, records `(user, pubkey, status=active)`.
3. Author runs `celilo module publish ./modules/mything`:
   - Builds the `.netapp` (existing flow).
   - Signs the tarball bytes with the author's private key →
     `signature.author.sig`.
   - Uploads `.netapp` + author signature + API token.
4. Registry intake:
   - Calls authentik introspection. Token must be `active`. Sub claim
     identifies the authentik-user.
   - Looks up the active pubkey for that user. Verifies
     `signature.author.sig` against it. Refuses on mismatch.
   - Verifies the author has publish rights for `mything` (the
     module-name → owner mapping is also stored registry-side).
   - Signs the `.netapp` bytes with the registry's private key →
     `signature.registry.sig`. Stores `.netapp` + both signatures.
5. Publish returns success.

## The full install flow, end to end

1. Operator runs `celilo module install caddy`.
2. CLI fetches the index entry, downloads `.netapp` +
   `signature.author.sig` + `signature.registry.sig`.
3. CLI verifies `signature.registry.sig` against the
   hardcoded-in-CLI registry pubkey. Refuses on mismatch.
4. CLI fetches the author's active pubkey from the registry's
   `/authors/<user>/keys?status=active` endpoint. Verifies
   `signature.author.sig` against it. Refuses on mismatch (or on a
   `revoked` historical key match — important for compromise
   recovery).
5. CLI extracts and installs the module. No `--skip-verify` involved.

## Concrete first-iteration scope

Phase 1 (target: 3–5 weeks, depends on authentik deployment first):

**Prerequisite:** authentik must be deployed before celilo-registry's
Phase 1 ships. The deployment chain is Caddy → DNS → iptables →
authentik → celilo-registry. The OIDC client for celilo-website +
celilo-registry is provisioned automatically during their `on_install`
hooks via `capabilities.idp.create_oidc_client(...)` — see the
lunacycle module's `setup-web.ts` for the canonical pattern.

**celilo-website** gains an authenticated portal section:
- `/portal` (or similar) protected by OIDC. Authentik users with the
  appropriate group (e.g., `celilo-authors`) can access.
- Mint API token: stable identifier per user, displayed once on
  creation, stored hashed server-side.
- List / revoke API tokens.
- (Stretch) Register / list / rotate author pubkeys.

**Registry server** gains:
- Authentik client config: introspection endpoint, client credentials.
  Provisioned via `capabilities.idp.create_oidc_client(...)` during
  the registry's deploy hook (introspection-only, machine-to-machine).
- Author table (versioned key history) + module-owner table.
- `POST /authors/keys` — register new pubkey for the authenticated
  user. Validates token via introspection. Adds row.
- `GET /authors/<user>/keys?status=active` — pubkey lookup for
  client-side verification.
- `POST /authors/keys/rotate` — atomic add-new-active +
  mark-old-rotated-out.
- `POST /authors/keys/<id>/revoke` — mark as revoked.
- Updated publish endpoint: introspect token → look up author pubkey
  → verify signature → counter-sign → store.

**`@celilo/cli`** gains:
- `celilo author init` — generate keypair, register pubkey.
- `celilo author rotate` — generate new keypair, register, mark old.
- `celilo author revoke <key-id>` — mark a key revoked.
- `module publish` signs before upload (uses the existing token
  resolution chain — flag → env var → secret store — but the
  semantics of the token shift from "raw shared secret" to
  "authentik-issued JWT/opaque token").
- `module install` verifies both signatures, fails strict on either
  mismatch. Drops the `'skip-verify': true` hardcode.
- Hardcoded registry pubkey (separate `registry-pubkey.ts` file
  imported as a constant; rotating means a patch release).

Phase 2 (deferred, when there's appetite):

- Pubkey distribution change: from hardcoded to fetched-from-URL with
  rotation flow.
- Hardware-key support (YubiKey, etc.) for author signing.
- Multi-author / co-maintainer modules.
- Reproducible builds → registry verifies the source matches the
  artifact, not just the signature.
- PQC migration (ML-DSA hybrid signatures) when the ecosystem
  catches up.

## Open questions (still TBD)

These are technical details for the implementer to settle during
Phase 1 — none are blocking the design.

1. **Where does the registry's signing key live in Phase 1?**
   Encrypted at rest with the registry's master key, stored on disk —
   same threat model as the existing `publish_tokens` secret. HSM /
   cloud KMS is overkill for now.

2. **What does the `.netapp` signature cover?** The whole tarball
   bytes — simplest to verify, doesn't require unpacking before the
   verification can start.

3. **Multiple signatures in one artifact.** Separate
   `signature.author.sig` and `signature.registry.sig` files inside
   the `.netapp` archive. Easier to add more later (a third "build
   provenance" signature, a notary, etc.) without changing the
   serialization format.

4. **Trust on first publish.** First publish for a module name
   auto-registers the authentik-user as the owner of that name (TOFU
   at the registry level). For a private homelab registry this is
   fine. A future public registry might want a manual approval step
   for new module names.

5. **Token <-> user binding details.** RFC 7662 introspection returns
   `sub` (subject), but we should also record the token's `jti`
   (JWT ID) per publish so we can correlate which token signed which
   artifact for forensics. Optional enhancement.

## Critical files (for the implementer)

When this design is approved, these are the files that'll need
touches:

**New (CLI):**
- `apps/celilo/src/secrets/author-key.ts` — generate / read / use the
  author keypair (Ed25519, mode-0600, OS keychain optional later).
- `apps/celilo/src/cli/commands/author-init.ts` — `celilo author
  init` command.
- `apps/celilo/src/cli/commands/author-rotate.ts` — `celilo author
  rotate` command.
- `apps/celilo/src/cli/commands/author-revoke.ts` — `celilo author
  revoke <key-id>` command.
- `apps/celilo/src/registry/signing.ts` — sign / verify primitives
  shared between client and server (Ed25519 wrapper).
- `apps/celilo/src/registry/registry-pubkey.ts` — hardcoded registry
  pubkey constant. Rotating means a patch release.

**New (registry server):**
- `packages/registry-server/src/authors.ts` — author + key tables,
  registration / rotation / revocation endpoints.
- `packages/registry-server/src/authentik.ts` — RFC 7662
  introspection wrapper with caching.

**New (celilo-website):**
- `modules/celilo-website/site/src/pages/portal/*` — OIDC-protected
  portal pages (login, mint token, list/revoke tokens, manage keys).
- The website's deploy hook gains a `capabilities.idp.create_oidc_client(...)`
  call (cf. `lunacycle/celilo/scripts/setup-web.ts:132`).

**Modified:**
- `apps/celilo/src/cli/commands/module-publish.ts` — sign before
  upload.
- `apps/celilo/src/cli/commands/module-import.ts` — drop
  `skip-verify: true` hardcode; verify both signatures strictly.
- `apps/celilo/src/registry/client.ts` — pass signature on publish,
  fetch both signatures on download.
- `packages/registry-server/src/server.ts` — verify token via
  authentik introspection, verify author signature on intake,
  counter-sign, store both signatures, serve them.
- `packages/registry-server/src/storage.ts` — schema for stored
  signatures + author pubkeys (with history) + token-issuance audit.
- `modules/celilo-registry/manifest.yml` — add `idp` capability
  requirement.
- `modules/celilo-registry/scripts/setup.ts` — provision OIDC
  introspection credentials via `capabilities.idp.create_oidc_client`
  in the deploy hook.

## Reference / prior art

- npm signing: <https://docs.npmjs.com/about-registry-signatures>
  (uses ECDSA-P256, package-level signing, single-key model).
- crates.io: doesn't sign currently, uses TLS only (cautionary tale).
- sigstore: more complex but the right end-state for an open
  ecosystem.
- Sigsum / The Update Framework (TUF): more rigorous but a lot of
  scaffolding.
- **Lunacycle's authentik integration** (`lunacycle/celilo/scripts/setup-web.ts:132`):
  the canonical pattern for creating an OIDC client + service-account
  token via the `idp` capability during a deploy hook. celilo-registry
  and celilo-website's portal will follow the same shape.
