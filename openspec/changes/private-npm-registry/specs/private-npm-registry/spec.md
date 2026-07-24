## ADDED Requirements

### Requirement: Private fleet publish with local-origin authority

The npm-cache-node SHALL accept authenticated publishes via a `PUT /<pkg>` endpoint and store
them as **local-origin** tarballs, distinct from cached-upstream tarballs. A locally published
version SHALL be authoritative: it SHALL NOT be re-validated against, nor overwritten by, an
upstream registry. Publishes SHALL require a valid SHA-256 publish token; reads SHALL follow
the `public_read` setting.

#### Scenario: Fleet publish resolves locally

- **WHEN** `@celilo/cli@1.2.3` is published to the cache node and a fleet machine with an
  `.npmrc` pointing at the cache resolves `@celilo/cli`
- **THEN** the cache node SHALL serve the locally published version, not an upstream copy

#### Scenario: Local wins on name collision

- **WHEN** a package name exists both as a local-origin publish and on the configured upstream
- **THEN** the served packument SHALL present the local-origin version merged over upstream
  with the local version winning

#### Scenario: Publish requires a token

- **WHEN** a `PUT /<pkg>` request arrives without a valid publish token
- **THEN** the cache node SHALL reject the publish

### Requirement: npm_registry capability

The npm-cache-node SHALL provide an `npm_registry` capability exposing `url_external`,
`url_internal`, `public_read`, and `allowed_publish_scopes` data, plus `issue_publish_token`
and `revoke_publish_token` functions. It SHALL provide a `managed_scope` ensure that adds a
consumer-declared npm scope to `allowed_publish_scopes` when that scope is not yet accepted.

#### Scenario: Consumer scope is admitted on deploy

- **WHEN** a consumer module declares `requires.capabilities[name: npm_registry].scope: "@celilo"`
  and `@celilo` is not yet in `allowed_publish_scopes`
- **THEN** the `managed_scope` ensure SHALL append `@celilo` and redeploy the cache node

#### Scenario: Publish token issued and revoked

- **WHEN** a consumer calls `issue_publish_token` scoped to its npm scope, and later the
  consumer module is uninstalled
- **THEN** a scoped token SHALL be minted on issue and invalidated via `revoke_publish_token`
  on uninstall

### Requirement: Security-scan quarantine

A scheduled security scan SHALL match cached `<pkg>@<version>` pairs against known-bad lists.
On a match it SHALL move the tarball to `.quarantine/`, emit an
`npm.cache.quarantine.<pkg>@<version>` event on the celilo bus, and notify the operator. A
quarantined version SHALL fail loud on request and SHALL NOT fall through to upstream.

#### Scenario: Compromised version is quarantined and alerts

- **WHEN** the scan matches a cached version against a known compromise
- **THEN** the tarball SHALL move to `.quarantine/` and a quarantine bus event SHALL fire

#### Scenario: Quarantined version fails loud

- **WHEN** a client requests a quarantined `<pkg>@<version>`
- **THEN** the cache node SHALL return an explicit error, not a 404 that routes to upstream

### Requirement: Upstream-forwarding atomicity

When forwarding local publishes upstream, the cache node SHALL apply the configured
per-package forwarding policy and SHALL honour the `npm-publish-set-id` header so that all
publishes sharing one set id forward as a single all-or-none unit.

#### Scenario: Hold-alpha keeps pre-releases local

- **WHEN** an `-alpha.*` version is published under a hold-alpha policy
- **THEN** the cache node SHALL serve it to fleet consumers but SHALL NOT forward it upstream
  until promotion

#### Scenario: Workspace bundle forwards all-or-none

- **WHEN** several packages sharing one `npm-publish-set-id` are promoted and the upstream
  push fails partway
- **THEN** the cache node SHALL stop and surface a clear error rather than leaving a
  half-forwarded set

### Requirement: Peer-to-peer trust chaining

The node SHALL support chaining to a peer cache node via an `upstream` list ahead of npmjs, and
SHALL re-validate `sha512` integrity at every hop so a compromised intermediate cannot swap
bytes undetected. Trust SHALL carry one hop only — a downstream peer SHALL NOT inherit the
operator's upstream credentials.

#### Scenario: Integrity re-validated through the chain

- **WHEN** a package is pulled through a peer node before npmjs
- **THEN** each hop SHALL re-validate the `sha512` integrity hash and reject a mismatch

#### Scenario: Trust does not transit

- **WHEN** a peer trusts this operator's node and pulls through it
- **THEN** the peer SHALL NOT receive this operator's upstream tokens

### Requirement: Publish events flow on the build bus

The node SHALL emit publish events (`publish.npm.*`) onto the celilo event bus when it accepts
a publish, and downstream consumer modules SHALL be able to subscribe, verify against the new
version, and file a verification signal that can inform promote/forward timing.

#### Scenario: Downstream consumer verifies a new publish

- **WHEN** the node accepts a publish and emits a `publish.npm.*` event
- **THEN** a subscribed consumer module SHALL be able to install the new version, run its
  checks, and file a `verify.passed` / `verify.failed` signal
