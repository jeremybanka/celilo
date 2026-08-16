---
'@celilo/cli': patch
---

A refuted Ansible collection now refuses the import (celilo#524, policy half).

`verifyCollectionIntegrity` was made able to fail; this decides what a failure
means. The two states are treated differently on purpose:

- **`mismatch`** — files on disk do not match the collection's own manifest.
  Ansible is about to execute that content and celilo cannot account for it, so
  `module import` refuses with a message naming the collection and the file.
- **`unverifiable`** — the check could not run, most often because the
  collection ships no `file_manifest_file` checksum. That is a property of the
  publisher, not evidence of tampering, and blocking on it would refuse ordinary
  collections forever. It stays a warning.

Refusing is cheap at this point specifically: collections are installed during
`module import` and nowhere in the deploy path, so a false positive means "this
module did not import", not "the fleet stopped deploying". No `modules` row
exists yet either, so nothing is left half-created — which is why this is an
import refusal rather than an ERROR state.

Note this is self-attestation, not provenance: the checksums live inside the
artifact being checked. It catches corruption and post-install modification, not
a coherently re-signed tampered collection.
