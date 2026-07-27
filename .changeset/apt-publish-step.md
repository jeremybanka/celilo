---
---

fix(ci): repair the apt publish step — shell, path and filename

Three bugs in a step that had never executed until release run 966, because
every earlier stage failed first:

1. `${DEB_VERSION//-alpha./.alpha.}` is bash-only; the step ran under dash and
   died with "Bad substitution".
2. It looked for the .deb in `packaging/celilo/dist/`, but build-deb.sh writes
   to `<repo-root>/dist/`.
3. The filename omitted the Debian epoch, so it wanted `celilo_0.12.0_arm64.deb`
   while the real artifact is `celilo_1:0.12.0_arm64.deb`.

Empty changeset: CI-only, no package release.
