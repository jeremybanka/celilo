## 1. Registry as a celilo module (primary target)

- [ ] 1.1 Package the self-hosted npm registry as a deployable celilo module
- [ ] 1.2 Make it the operator's primary publish target; relegate npmjs to a policy-forwarded upstream
- [ ] 1.3 Keep `install.sh` npmjs-bound for cold-start; deployed consumers point `.npmrc` at the node's internal name

## 2. Scan + quarantine (self-defending mirror)

- [ ] 2.1 Pass-through-cache upstream packages
- [ ] 2.2 Scheduled scan of served content against supply-chain-attack feeds
- [ ] 2.3 Quarantine matches and notify the operator; fail loud on request (never serve poison)

## 3. Peer-to-peer trust chaining

- [ ] 3.1 Support `upstream: <list>` pointing at a peer cache node before npmjs
- [ ] 3.2 Re-validate `sha512` integrity at every hop
- [ ] 3.3 Carry trust one hop only — a peer never inherits the operator's upstream tokens

## 4. Publish-event build-bus flow

- [ ] 4.1 Emit `publish.npm.*` events on the celilo event bus when the node accepts a publish
- [ ] 4.2 Let downstream consumer modules subscribe, verify against the new version, and file a verification signal
- [ ] 4.3 Feed accumulated verification signals into promote/forward timing

## 5. Verify

- [ ] 5.1 `bun test && bun run test:integration`
- [ ] 5.2 cele2e: publish-to-node flow, quarantine loud-fail, peer-chain integrity, downstream verify signal
