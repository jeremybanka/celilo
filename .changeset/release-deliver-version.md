---
---

CI-only: release.yml now decides the fleet's delivery version after the publish step, so a run that both versions and publishes builds the .deb, uploads to apt and tags the release for the version it actually published (celilo#681). Ships no package.
