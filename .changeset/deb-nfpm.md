---
---

fix(ci): materialize nfpm in the release container so the .deb can build

build-deb.sh shells out to `nfpm`, pinned in .mise.toml (2.46.3). The host-mode
runners have mise preinstalled, but the release job runs inside a plain
node:20-bookworm container that doesn't — release run 961 failed with
"nfpm: command not found" after npm and all 21 modules had already published.

Bootstrap mise in that step and let it resolve the pinned version, rather than
hardcoding an nfpm version that would drift from .mise.toml.

Empty changeset: CI-only, no package release.
