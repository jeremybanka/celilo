---
---

chore(e2e): bump @celilo/e2e to 0.9.3 by hand (ignored by changesets)

`@celilo/e2e` is on the changesets `ignore` list, so it is versioned manually.
Adding it to a changeset alongside non-ignored packages produces a "mixed
changeset", which changesets rejects outright — that is what failed release run
917 at the `Create or update Version Packages PR` step:

    Found ignored packages: @celilo/e2e
    Found not ignored packages: @celilo/cli @celilo/capabilities
    Mixed changesets that contain both ignored and not ignored packages are
    not allowed

So the offending line is removed from the public-web-route-lifecycle changeset
and the version is bumped directly in packages/e2e/package.json instead. The
bump is what actually gets the DNS-portability fix (commit b9de5859) onto npm:
without it, publish would re-attempt the already-published 0.9.2 and silently
no-op.

Empty changeset: this commit releases nothing on its own.
