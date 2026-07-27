---
---

fix(ci): write a real .npmrc so release publishes can authenticate to npm

The publish step passed the npm token as
`NPM_CONFIG_//registry.npmjs.org/:_authToken`. npm lowercases and de-underscores
NPM_CONFIG_* names (NPM_CONFIG_FOO_BAR -> foo-bar), so a registry-scoped key
containing `//` and `:` cannot be expressed as an env var at all — the line was
silently a no-op. npm saw no credential and every package failed ENEEDAUTH.

Release run 930 is the proof: @celilo/cli@0.12.0, capabilities@0.7.0, e2e@0.9.3,
mcp-dev-server@0.2.0 and visualizer@0.2.0 all failed to publish, and the module
registry / .deb / apt steps never ran. Nothing was half-published.

Write ~/.npmrc (umask 077, removed on exit) before publishing instead, and fail
fast with a clear message if NPM_TOKEN is empty rather than surfacing it as a
confusing "you need to authorize this machine".

Empty changeset: CI-only, no package release.
