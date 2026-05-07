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

This doc explores how to do that **right** — chain-of-custody from
the module author to the destination machine — and lays out the
trade-offs of each major design choice so we can pick deliberately.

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

3. **Spoofed publishes.** Someone steals a publish token (or the
   token escapes via a leaked CI log, mis-scoped secret, etc.). They
   can push to the registry — but they shouldn't be able to push
   bytes the legitimate publisher would have signed. (This requires
   author-signing, not registry-signing, to defend against.)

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
| **Module author**  | Private signing key (kept on dev machine / CI)       |
|                    | Publish token (HTTP credential, separate from key)   |
| **Registry**       | Author pubkeys registered per module-name            |
|                    | (Optionally) registry's own signing key              |
| **Client (CLI)**   | Trust root: registry's pubkey, or a fingerprint, or  |
|                    | a list of allowed author pubkeys per module          |

**Critical separation**: the publish token is for *authorization* (who
can push), not *authenticity* (who created the bytes). They live in
different layers and shouldn't be conflated. Today we have one
(token) without the other (signing); we need both.

## Question 1: Where do author private keys come from?

The user's question: "Should we be handing out private keys to authors
to sign their packages and the registry stores the public key?"

**Strong opinion: no, the registry should never see private keys.**
Authors generate their own keypair locally; the registry only ever
sees pubkeys.

Why:
- If the registry hands out private keys, anyone with admin on the
  registry (or anyone who exfiltrates the registry's DB) impersonates
  every author. The whole point of signing collapses.
- Authors lose the ability to rotate their own keys without the
  registry's involvement. Bad for the author's autonomy and bad for
  the registry's blast radius.
- It conflates "I authorize you to publish under this name" (the
  registry's job) with "I am the author" (the author's job). These
  should be distinct.

**The flow instead:**
1. Author runs `celilo author init` (or similar) which generates a
   fresh Ed25519 keypair, stores the private key in the OS keychain
   (or `~/.config/celilo/author.key` with mode 0600 fallback), and
   prints the pubkey.
2. Author registers the pubkey with the registry the first time they
   publish — either by uploading it during `module publish`, or via
   a one-time `celilo registry register-author --pubkey <hex>`
   command. The registry stores `(author-id, pubkey)` and from then
   on accepts signatures only from that key for that author's modules.
3. Subsequent publishes sign locally and attach the signature to
   the upload.

## Question 2: Should the registry counter-sign?

The user's question: "When celilo receives the package, should it ALSO
sign it so that it has proven that it has taken custody of the
module?"

This is the most interesting design question. There are three
positions:

### Option A: Author-signed only

The author signs; the registry stores the author's signature and the
package; the client verifies the *author's* signature against the
*author's* pubkey.

**Pros:**
- True end-to-end. The registry is just a CDN — even a fully-malicious
  registry can't substitute bytes that the author hasn't signed.
- Simplest threat model: "did this come from the author?" No
  ambiguity.
- The registry's compromise is *contained* — attackers can drop
  packages but can't forge new ones.

**Cons:**
- Client needs the author's pubkey for every author whose modules
  it installs. That's a key-distribution problem of its own.
- TOFU on first install is the natural answer ("trust whoever was
  registered first") but TOFU has its own pitfalls (blind first-use,
  no recovery from bad first use).
- Multi-author modules and key rotation get complex fast.

### Option B: Registry counter-signed only

The registry signs every package on intake (verifying the author's
signature first, but not preserving it). The client verifies only the
registry's signature.

**Pros:**
- Client only needs *one* trust root: the registry's pubkey. Trivial
  to ship in the CLI.
- Key rotation is the registry operator's problem, which they can
  handle without coordinating with every module author.
- Hides author keys from the client entirely — the registry vouches
  for who's who.

**Cons:**
- Registry compromise = full break. An attacker who controls the
  registry's key can sign anything.
- Less interesting threat model: we're really just signing the
  TLS-delivered artifact a second time, redundant if you trust TLS.
- Loses the property that a registry-resident attacker can't
  substitute artifacts.

### Option C: Both signatures, defense in depth

The author signs. The registry verifies the author's signature on
intake (refuses bad signatures, refuses author keys not registered
for that module name). The registry then *also* signs and stores both
signatures alongside the artifact. The client verifies both.

**Pros:**
- Get both properties: end-to-end author identity AND a single trust
  root that's easy to ship.
- Registry-side compromise loses the registry-sig property but the
  author-sig property still holds — partial degradation rather than
  total break.
- Bootstrapping is easy: client trusts the registry pubkey out of
  the box; author-sig verification is layered on once author keys are
  registered.

**Cons:**
- More moving parts. Two signature files per artifact, two
  verifications per install, two key-rotation schedules.
- More attack surface: any single broken-signature path can refuse
  legitimate packages.
- Author UX: they need a key, even though most authors won't think
  about it — needs good bootstrap UX.

**Recommendation: Option C**, but rolled out in two phases — start
with B (registry-only counter-signing, ship trust root in CLI), add
author-signing as Phase 2 once the registry knows how to track
per-author pubkeys. This gets us 90% of the benefit immediately with
1-week of work, and the harder threat model lands as a Phase-2
upgrade without breaking already-signed packages.

## Question 3: How does the client get the registry's pubkey?

The user's question: "When the module is downloaded, does the celilo
client ship with the public key of the celilo server so that it can
easily verify the signature?"

Three options here too:

### Option 1: Bake the pubkey into the CLI source

Hardcoded constant: `REGISTRY_PUBKEY = '<hex-bytes>'`.

**Pros:**
- Trivially simple. Trust is rooted in whoever you trust to publish
  `@celilo/cli` to npm (i.e., the npm registry's auth + your trust in
  the publisher).
- No bootstrap problem — the trust root is present the moment the
  CLI is installed.

**Cons:**
- Rotating the registry's key requires a CLI release, which means
  every operator has to `bun update -g @celilo/cli` before they can
  install new modules. This is a hard coupling.
- A leaked registry key means urgent CLI rotation. Bad day for
  everyone.

### Option 2: Fetch from a well-known URL

Client fetches `https://celilo.computer/.well-known/celilo-pubkey`
on first run, caches locally. TLS bootstraps trust.

**Pros:**
- Rotation is trivial — operator publishes a new key at the URL.
- No CLI release coupling.

**Cons:**
- TOFU on first fetch. If an attacker controls celilo.computer at
  the moment of bootstrap, they win — and "first fetch" might be
  every fresh install.
- Trust depends on TLS, which is the thing we said we didn't want
  to depend on alone.

### Option 3: Pinned fingerprint, fetched key

Hardcoded *fingerprint* (e.g., 32-byte SHA-256 of the pubkey) in the
CLI; the actual pubkey is fetched from the well-known URL on
first run, then verified against the pinned fingerprint.

**Pros:**
- Rotation works (publish new key at URL, but fingerprint pin
  still anchors trust to the CLI release).
- Ship a fingerprint, not 32 bytes of pubkey — same threat model as
  Option 1 but allows out-of-band publication of the actual key.
- Good story for hardware-key cases: pubkey in the CLI is a fingerprint
  of the offline-stored signing key, the actual key material lives
  somewhere else.

**Cons:**
- More moving parts. Fingerprint mismatch is a confusing error mode.
- Doesn't solve key rotation by itself — ANY rotation still requires
  a CLI release with the new fingerprint, same as Option 1. The win
  is just being able to *change* the on-the-wire pubkey format
  without changing the CLI; the trust root is unchanged.

**Recommendation: Option 1** for now. Simplest, least confusing, and
the trust we're rooted in (you publishing to npm) is the same trust
operators already have when they `bun add -g @celilo/cli`. We can
upgrade to Option 3 later if we want to support multiple registries
or hardware keys.

## Question 4: Do we verify both signatures?

If we go with Option C above (both author and registry sigs), the
client has two signatures to verify. Three modes:

1. **Strict**: both must verify. Maximum security; hardest to
   roll out (failed author lookups break installs).
2. **Registry required, author best-effort**: registry sig must
   verify; author sig verified if present, warned if missing,
   refused if wrong. This is what most package ecosystems land on.
3. **Author required, registry advisory**: opposite. Less common.

**Recommendation: mode 2.** The registry's job is to refuse bad
publishes; once it has, the registry sig is your trust handle. The
author sig is a defense-in-depth check that's nice when present but
shouldn't be a hard fail in the early days when not every module
author has a registered pubkey.

## Question 5: What about the publish token?

Tokens still exist; their job changes slightly. Today the token
authorizes "you may publish." With signing layered in, the token's
job is the same, but the registry now ALSO checks: "the signature on
the upload matches a pubkey registered for this module's owner."

Concretely on `module publish`:
1. Client signs the `.netapp` with the author's private key.
2. Client uploads the `.netapp` + the signature + the publish token.
3. Registry verifies the token (existing behavior).
4. Registry verifies the signature against the author's registered
   pubkey for this module name.
5. If both pass, registry stores the artifact, stamps its own
   signature on it, and returns success.

Token loss is now less catastrophic — an attacker with the token
can only push *signed-by-the-real-author's-key* artifacts, which
they don't have. Unless they steal both, in which case we're back
to the same problem signing was supposed to fix; signing isn't a
substitute for token hygiene, it just contains the blast radius.

## Question 6: Key rotation and revocation

Out of scope for the initial design — but the model should at least
not paint us into a corner.

- Author key rotation: `celilo author rotate` generates a new key,
  uploads the new pubkey to the registry, registry replaces the
  current pubkey for that author atomically. Old artifacts remain
  signed by the old key, which the registry kept on file (maybe
  marked "rotated-out: <date>") so historic verification still
  works.
- Registry key rotation: harder. Easiest case: registry serves
  *both* the old and new sigs for a transition window; clients
  accept either; old CLI versions verify against the old key; new
  CLI versions accept either. Eventually drop the old key.
- Compromise / revocation: we'd need a registry endpoint that
  publishes "these author keys are revoked" — a CRL-style
  mechanism. Defer to the rotation design later.

## Concrete first-iteration scope

Phase 1 (target: 1-2 weeks, no breaking changes for existing modules):

1. Author keypair generation: `celilo author init` writes
   `~/.config/celilo/author.key` (Ed25519, mode 0600), prints the
   public key.
2. Sign on publish: `module publish` signs the `.netapp` with the
   author key before upload.
3. Registry intake: registry verifies the signature against the
   author's registered pubkey (auto-registered on first publish for
   that name; subsequent publishes must match). Registry rejects
   mismatches.
4. Registry counter-sign: registry signs every accepted artifact
   with its own key, stores both signatures.
5. CLI ships with the registry's pubkey hardcoded.
6. `module install` verifies the registry signature; warns if
   author signature is present but author pubkey isn't pinned;
   refuses on registry-sig mismatch. Drop `--skip-verify` from the
   install path.

Phase 2 (deferred, when there's appetite):

- Multiple authors per module
- Author-pubkey pinning per module ("strict" mode)
- Key rotation flows
- Revocation (CRL)
- Hardware-key support (YubiKey, etc.)

## Open questions

<!-- Inline comments welcome — comment by editing this file and
     adding `<!-- COMMENT ... -->` blocks. -->

1. **Algorithm**: Ed25519 is my default (small, fast, modern, ~99% of
   ecosystems use it). Worth confirming we don't need ECDSA-P256 for
   FIPS reasons or hardware-key compatibility?

2. **Where does the registry's signing key live?** On the
   celilo-registry container's disk (encrypted at rest)? In a HSM /
   cloud KMS? For Phase 1 I'd lean toward "encrypted with the
   registry's master key, stored on disk" — same threat model as the
   publish_tokens secret that's already there.

3. **What does the .netapp signature cover?** The whole tarball?
   The contents pre-tarball? I'd lean toward the tarball bytes —
   simplest to verify, doesn't require unpacking.

4. **Multiple signatures in one artifact**: do we ship a separate
   `signature.author.sig` and `signature.registry.sig`, or one
   manifest file containing both? I'd lean separate files, easier to
   add more later.

5. **Trust on first publish**: on the very first publish for a name,
   the registry has no pubkey to verify against — it just records
   whatever the author sent. Is this OK (TOFU at the registry
   level), or do we want a manual approval step for new modules?
   Manual approval feels right for a public registry; auto-TOFU is
   probably fine for a private one.

## Critical files (for the implementer)

When this design is approved, these are the files that'll need
touches:

**New:**
- `apps/celilo/src/secrets/author-key.ts` — generate / read / use
  the author keypair
- `apps/celilo/src/cli/commands/author-init.ts` — `celilo author
  init` command
- `apps/celilo/src/registry/signing.ts` — sign / verify primitives
  shared between client and server

**Modified:**
- `apps/celilo/src/cli/commands/module-publish.ts` — sign before
  upload
- `apps/celilo/src/cli/commands/module-import.ts` — drop
  `skip-verify: true` hardcode; verify registry signature
- `apps/celilo/src/registry/client.ts` — pass signature on publish,
  fetch signature on download
- `packages/registry-server/src/server.ts` — verify on intake,
  counter-sign, store both signatures, serve them
- `packages/registry-server/src/storage.ts` — schema for stored
  signatures + author pubkeys
- `apps/celilo/package.json` — pin the registry pubkey somewhere
  (likely a separate file imported as a constant; rotating means a
  patch release)

## Reference / prior art

- npm signing: <https://docs.npmjs.com/about-registry-signatures>
  (uses ECDSA-P256, package-level signing, single-key model)
- crates.io: doesn't sign currently, uses TLS only (cautionary tale)
- sigstore: more complex but the right end-state for an open
  ecosystem
- Sigsum / The Update Framework (TUF): more rigorous but a lot of
  scaffolding
