---
'@celilo/cli': patch
---

The Ansible-collection integrity check can now report a failure (celilo#524).

`verifyCollectionIntegrity` had three independent fail-open paths and returned
`true` on all of them, so a tampered collection verified clean: an unparseable
`MANIFEST.json` (the catch returned `true` behind a comment claiming it logged,
which it did not), a manifest declaring no `FILES.json` checksum — the one field
an attacker shipping the artifact fully controls — and a file set with nothing on
disk to sample, where verifying zero files counted as verifying.

It now returns one of three outcomes rather than a boolean. `unverifiable` is the
state that was missing: a check that could not run tells you nothing about
integrity, and folding it into `verified` is what let the check be switched off
from inside the artifact it was checking. `mismatch` — something was checked and
refuted — is reported distinctly, because the two send an operator to different
places.

Reporting stays **non-fatal**, deliberately. Whether a failed check should abort
the install is a policy decision this change does not make: the check has never
been able to fail, so there is no evidence about its false-positive rate.
Escalating is now a one-line change at a single call site.

Also fixes a bare `catch {}` in `getInstalledCollections` that silently dropped
any collection with an unparseable version, so it read as not installed and was
reinstalled on every run.
