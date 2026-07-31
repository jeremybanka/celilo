---
'@celilo/cli': patch
---

Stream backup artifact encryption instead of buffering the whole thing in memory.

Backing up a module of any real size was impossible. `createModuleBackup` read the
envelope tar into a Buffer, converted it to a base64 string, encrypted that to a
**hex** string, and `JSON.stringify`d the result — roughly 9x the artifact live in
memory. forgejo (774 MB of artifacts) was OOM-killed on celilo-mgmt after its
`on_backup` hook had already succeeded. The old path also had a ceiling no amount of
RAM could raise: hex-of-base64 is 2.67 chars per input byte against a ~2^31 max
string length, so it could not represent a tar over ~805 MB at all. Restore had the
identical problem in reverse, so an artifact near the limit was unrestorable even if
it had been written.

Encryption now runs file-to-file through `createCipheriv` as a stream, in constant
memory regardless of artifact size. Both intermediate encodings are gone, so an
artifact is now slightly *smaller* than its tar rather than 2.67x larger.

The on-disk format changes (`magic | version | iv | ciphertext | GCM tag`).
Artifacts written by earlier versions still restore — `decryptFileToFile`
discriminates on the magic bytes and falls back to the old JSON envelope.
