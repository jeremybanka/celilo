---
'@celilo/cli': patch
---

fix: republish with resolved @celilo/* dependency specs

@celilo/cli@0.12.0 was published by `changeset publish`, which shells out to
`npm publish`. npm does not understand bun workspaces, so the tarball shipped
`"@celilo/capabilities": "workspace:^"` and friends verbatim, making the package
uninstallable — the .deb postinst's `bun add @celilo/cli@0.12.0` failed with
"@celilo/capabilities@workspace:^ failed to resolve" and left dpkg in `iF` on
celilo-mgr.

The code in 0.12.0 is fine; only its published metadata is wrong. 0.12.0 cannot
be unpublished after 72h, so this republishes the same code as 0.12.1 through
`bun publish`, which rewrites the specs correctly.
