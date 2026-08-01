---
---

CI only — no package release.

The .deb build, apt publish and Forgejo release were gated on `should_publish`,
which asks whether npm is missing a version. Once npm caught up, that went false
and the .deb could never be built — apt stayed on 1:0.15.0 while npm served
0.16.1, and no number of dispatches would fix it. Delivery now keys off the
release tag for main's version, which is the question it was always asking.
