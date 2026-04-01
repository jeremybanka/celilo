# Package Signing for .netapp Files

## Context

`.netapp` packages are meant to be portable -- built by one person, shared with others, installed on different Conductor instances. The current signing mechanism uses HMAC with the local master key, which means packages can only be verified by the same installation that created them. This defeats the purpose of distributable packages.

## Problem Statement

The current HMAC approach conflates two concerns:

1. **Integrity** -- have the files been corrupted or modified since packaging? (checksums answer this)
2. **Authenticity** -- who built this package, and do I trust them? (signing answers this)

HMAC with a shared secret handles both, but only when the signer and verifier share the same key. For distributable packages, the signer and verifier are different people on different machines.

## Design: Optional Asymmetric Signing

### Principles

- **Packages work unsigned by default.** Signing is opt-in for authors who want to provide authenticity guarantees.
- **Integrity checking always happens.** Checksums verify files haven't been corrupted, regardless of signing.
- **Verification is trust-based.** Recipients choose which author public keys to trust, similar to GPG/apt key management.
- **No central authority.** There is no package registry or CA. Trust is direct (you trust a specific person's key).

### Package States

| State | Checksums | Signature | On Import |
|-------|-----------|-----------|-----------|
| **Unsigned** | Yes | None | Integrity check only (checksums verified) |
| **Signed** | Yes | Ed25519 | Integrity + authenticity (if author's public key is trusted) |
| **Signed, untrusted** | Yes | Ed25519 | Integrity passes, warns that signature can't be verified (no matching trusted key) |

### Author Keypair Management

Authors generate a keypair with:

```bash
conductor keys generate
```

This creates:
- `~/.conductor/keys/signing.key` -- Ed25519 private key (never leaves the author's machine)
- `~/.conductor/keys/signing.pub` -- Ed25519 public key (shared with recipients)

The public key includes a fingerprint (truncated SHA-256 of the public key bytes) for easy identification:

```
$ conductor keys show
Signing key fingerprint: a1b2c3d4e5f6
Public key: MCowBQYDK2VwAyEA...
```

### Packaging Flow

**Unsigned (default):**

```bash
conductor package ~/hobby/lunacycle
```

1. Collect files, compute checksums
2. Write `checksums.json` into the archive
3. No `signature.sig` file
4. Package is ready

**Signed:**

```bash
conductor package ~/hobby/lunacycle --sign
```

1. Collect files, compute checksums
2. Sign `checksums.json` with author's Ed25519 private key
3. Write `checksums.json` and `signature.sig` into the archive
4. Embed the author's public key fingerprint in `signature.sig`

### Signature File Format

```json
{
  "version": 1,
  "algorithm": "Ed25519",
  "fingerprint": "a1b2c3d4e5f6",
  "signature": "<base64-encoded Ed25519 signature of checksums.json>"
}
```

The fingerprint identifies which public key was used, so the verifier knows which trusted key to check against.

### Import Flow

```
┌─────────────────────────────┐
│ conductor module import     │
│ package.netapp              │
└──────────┬──────────────────┘
           │
           ▼
   ┌───────────────┐
   │ Extract .tar  │
   └───────┬───────┘
           │
           ▼
   ┌───────────────────┐
   │ checksums.json    │──── Always present
   │ exists?           │
   └───────┬───────────┘
           │ Yes
           ▼
   ┌───────────────────┐
   │ Verify checksums  │──── Compare file hashes
   │ (integrity)       │     Fail → reject package
   └───────┬───────────┘
           │ Pass
           ▼
   ┌───────────────────┐
   │ signature.sig     │
   │ exists?           │
   └───┬───────────┬───┘
       │ No        │ Yes
       ▼           ▼
   ┌────────┐  ┌──────────────────┐
   │ Import │  │ Find trusted key │
   │ (ok)   │  │ by fingerprint   │
   └────────┘  └───┬──────────┬───┘
                   │ Found    │ Not found
                   ▼          ▼
          ┌────────────┐  ┌──────────────────┐
          │ Verify     │  │ Warn: signed by  │
          │ signature  │  │ untrusted key    │
          └──┬─────┬───┘  │ (import anyway)  │
             │     │      └──────────────────┘
          Pass   Fail
             │     │
             ▼     ▼
       ┌────────┐  ┌──────────────┐
       │ Import │  │ Reject:      │
       │ (ok)   │  │ tampered     │
       └────────┘  └──────────────┘
```

Key behaviors:
- **No signature** → import succeeds (integrity-only check)
- **Signature, trusted key** → verify signature, reject if tampered
- **Signature, untrusted key** → warn but import (user can `--require-signature` to make this fail)
- **Signature, trusted key, bad sig** → reject (files were modified after signing)

### Trust Management

Recipients add trusted author keys with:

```bash
# Add a trusted key (from a file or pasted)
conductor keys trust <public-key-file-or-string> --name "alice"

# List trusted keys
conductor keys list
# Fingerprint    Name     Added
# a1b2c3d4e5f6   alice    2026-03-15
# f7e8d9c0b1a2   bob      2026-03-20

# Remove trust
conductor keys untrust a1b2c3d4e5f6
```

Trusted keys are stored in `$CONDUCTOR_DATA/trusted-keys/` as individual files:

```
trusted-keys/
  a1b2c3d4e5f6.pub   # Alice's key
  f7e8d9c0b1a2.pub   # Bob's key
```

### CLI Changes

**New commands:**

```bash
# Keypair management
conductor keys generate              # Create signing keypair
conductor keys show                  # Show public key + fingerprint
conductor keys export                # Export public key for sharing

# Trust management
conductor keys trust <key> --name <name>   # Add trusted public key
conductor keys list                         # List trusted keys
conductor keys untrust <fingerprint>        # Remove trusted key
```

**Modified commands:**

```bash
# Package with optional signing
conductor package <path>              # Unsigned (default)
conductor package <path> --sign       # Sign with author's key

# Import with verification options
conductor module import <path>                    # Default: check checksums, verify sig if present + trusted
conductor module import <path> --skip-verify      # Skip all verification (development)
conductor module import <path> --require-signature # Fail if unsigned or untrusted
```

### Crypto Implementation

Use Node.js built-in `crypto` module with Ed25519:

```typescript
import { generateKeyPairSync, sign, verify, createHash } from 'node:crypto';

// Generate keypair
const { publicKey, privateKey } = generateKeyPairSync('ed25519');

// Sign
const signature = sign(null, Buffer.from(checksumJson), privateKey);

// Verify
const isValid = verify(null, Buffer.from(checksumJson), publicKey, signature);

// Fingerprint (first 12 hex chars of SHA-256 of public key)
const fingerprint = createHash('sha256')
  .update(publicKey.export({ type: 'spki', format: 'der' }))
  .digest('hex')
  .slice(0, 12);
```

Ed25519 is:
- Fast (no RSA key generation wait)
- Small keys (32 bytes) and signatures (64 bytes)
- Deterministic (same input always produces same signature)
- Widely supported in Node.js 16+

### Migration Path

1. **Phase 0 (now):** `--skip-verify` flag unblocks development. Existing HMAC packages still work on the same installation.
2. **Phase 1:** Implement Ed25519 signing + trust management. HMAC code removed.
3. **Phase 2:** Package registry (optional, future) could distribute public keys automatically.

### What Happens to the Master Key

The master key continues to be used for its original purpose: encrypting secrets in the database (AES-256-GCM). It is no longer used for package signing. The two concerns are fully separated:

- **Master key** → encrypts secrets at rest (local to each installation)
- **Signing key** → authenticates package author (portable across installations)

## Implementation Plan

### Phase 1: Core Signing
1. Add `conductor keys generate` command (Ed25519 keypair)
2. Add `conductor keys show` command (display fingerprint + public key)
3. Update `conductor package --sign` to use Ed25519
4. Update `signature.sig` format to include fingerprint
5. Remove HMAC signing code

### Phase 2: Trust Management
6. Add `conductor keys trust` command
7. Add `conductor keys list` command
8. Add `conductor keys untrust` command
9. Update import verification to check trusted keys
10. Add `--require-signature` flag to import

### Phase 3: Cleanup
11. Remove `--skip-verify` stopgap (or keep as development convenience)
12. Update integrity storage in database (separate checksums from signature)
13. Update documentation

## Open Questions

1. **Key rotation**: Should there be a mechanism for authors to rotate keys? The simple answer is: generate a new key, re-sign packages, tell recipients to trust the new key. But a more formal process could link old and new keys.

2. **Key distribution**: For now, keys are shared out-of-band (email, chat, git repo). Should we support a `conductor keys fetch <url>` command?

3. **Multiple signing keys**: Should an author be able to have multiple keys (e.g., one per project)? The current design supports this naturally since `--sign` could take a `--key <path>` option.

4. **Checksums algorithm**: Currently using xxHash for speed. Should we switch to SHA-256 for the integrity checksums to align with the signing workflow? SHA-256 is slower but more widely trusted.
