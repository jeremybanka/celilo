## 1. Builder VM for release e2e (ISS-0129)

- [ ] 1.1 Provision a dedicated builder VM sized for the release e2e/build suite (address the under-RAM gap)
- [ ] 1.2 Register the builder VM as a Forgejo runner reachable by app release workflows
- [ ] 1.3 Wire an app's release workflow (lunacycle first) to run its e2e/build job on the builder on merge

## 2. Unattended publish past the stale-manifest gate (ISS-0149)

- [ ] 2.1 Decide the standing answer: deterministic staleness resolution in CI, or a CI-scoped non-interactive bypass of the release-touch prompt
- [ ] 2.2 Implement so `release.yml`'s publish never blocks on the interactive prompt
- [ ] 2.3 Ensure the bypass (if used) is auditable and scoped to CI, never the operator's local publish path

## 3. Prove the hands-off loop end-to-end

- [ ] 3.1 Merge an app PR; confirm CI builds, runs e2e on the builder, and publishes a new `.netapp` unattended
- [ ] 3.2 Confirm celilo-mgr's registry poll picks up the new version and `module upgrade` runs with the derived posture
- [ ] 3.3 Verify the live module serves the new version with no operator keystroke in the loop
