## 1. Manifest schema

- [ ] 1.1 Add optional `version_source` (`kind: pin | changeset | recipe`, `resolver` path) to the manifest schema
- [ ] 1.2 Default unmigrated modules to `recipe` so existing behaviour is preserved

## 2. Stamp + check verbs

- [ ] 2.1 Implement `celilo module version` — run the declared resolver and write `manifest.yml#version`
- [ ] 2.2 Implement `celilo module check` — run the resolver and fail on drift (pin ≠ resolved, or pending changesets)
- [ ] 2.3 Replace `checkModuleStale` source-after-manifest heuristic (`git-hygiene.ts`) with the drift check
- [ ] 2.4 Register both verbs in `completion.ts` and pass `bun run test:completion`

## 3. Changeset mechanism (the standard app path)

- [ ] 3.1 Ship the changeset consumer once in `@celilo/cli` (or a shared module hook): read `.changeset/*.md`, bump version + CHANGELOG
- [ ] 3.2 Wire `celilo module version` for `changeset` kind to apply pending changesets

## 4. Deploy posture

- [ ] 4.1 Derive posture from payload semver delta for `pin`/`changeset` modules
- [ ] 4.2 Default `recipe`/`+N` changes to fast; honour a per-release posture override

## 5. Migration

- [ ] 5.1 Add `pin` resolvers to wrapper modules (caddy, authentik, forgejo, technitium); stamp real upstream versions
- [ ] 5.2 Adopt `changeset` on first-party apps (lunacycle, celilo-website)
- [ ] 5.3 Leave payload-less modules (iptables) as `recipe`

## 6. Verify

- [ ] 6.1 `bun test && bun run test:integration`
- [ ] 6.2 Confirm a large one-time wrapper jump (caddy 2.1.0 → real Caddy) orders cleanly in the registry and poll-CD
