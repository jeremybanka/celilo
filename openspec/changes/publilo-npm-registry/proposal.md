## Why

celilo ships five `@celilo/*` packages to the public npm registry and modules as `.netapp`s
to `celilo.computer`. The operator's framing (openspec/changes/publilo-npm-registry/proposal.md) reframes publishing as a
**flow**, not a one-shot: a publish event is emitted, flows through registries (npm, apt, the
celilo module registry), and third-party consumers verify they still work in that flow — the
"build bus." The load-bearing vision piece is a **self-hosted npm registry hosted as a celilo
module** that becomes the operator's primary registry: you go to your own repository first, it
pass-through-caches npmjs, scans everything it serves for supply-chain attacks, quarantines
compromises itself, and — as operators come to trust each other's scanners — chains
peer-to-peer into a decentralized npm where each hop re-validates integrity.

Nothing in this vision is shipped as a whole. This change captures the **registry-as-a-node-in-
the-build-bus-flow** contract: the decentralized peer-trust model and the publish-event flow
that closes "ship a release without ever touching npmjs from a developer machine."

Overlaps deliberately with two sibling changes (both about publishing): `publilo-cli` is the
**client** (`celilo publish`) that starts the flow, and `private-npm-registry` is the
**concrete `npm-cache-node` module design** (endpoints, storage, the `npm_registry`
capability). This change is the **vision/flow layer** that frames why those exist and how the
node participates in the build bus and peer-trust chain.

## What Changes

- A self-hosted npm registry SHALL be deployable **as a celilo module** and act as the
  operator's **primary publish target**, with npmjs relegated to an upstream the node forwards
  to under policy (not a direct developer-machine target).
- The node SHALL pass-through-cache upstream packages, **scan served content** against
  supply-chain-attack feeds on a schedule, and **quarantine + notify itself** on a match
  (fail loud, never silently serve poison).
- The node SHALL support **peer-to-peer trust chaining**: `upstream` may point at another
  operator's cache node before npmjs, and every hop SHALL re-validate `sha512` integrity so a
  compromised intermediate cannot swap bytes silently. Trust carries **one hop only** (a peer
  never inherits the operator's upstream tokens).
- Publishing SHALL emit **publish events onto the build bus**; downstream consumer modules
  SHALL be able to subscribe, verify against the new version, and file a verification signal —
  making the registry node part of the flow-verification process.

## Capabilities

### New Capabilities

- `publilo-npm-registry`: the self-hosted-registry-as-primary-target model, decentralized
  peer-trust chaining, and the publish-event build-bus flow.

### Modified Capabilities

<!-- none -->

## Impact

- Realized by the `npm-cache-node` module (see `private-npm-registry` for concrete endpoints,
  storage, and the `npm_registry` capability) and driven by `celilo publish` (see
  `publilo-cli`).
- Build bus — publish events (`publish.npm.*`) and quarantine events
  (`npm.cache.quarantine.*`) on the celilo event bus; downstream consumers subscribe + verify.
- `install.sh` stays npmjs-bound for cold-start bootstrap; deployed runtime consumers point
  `.npmrc` at the node's internal name.
- Peer-trust config (`upstream: <list>`) and integrity re-validation through the chain.
