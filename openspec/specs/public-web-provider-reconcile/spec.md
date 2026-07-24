# Public Web Provider Reconcile

## Purpose

`public_web` is the provider-agnostic capability a module calls to publish an HTTP
route or a static site. This capability holds zero provider-specific code: it
validates the request, records the intent in durable state, and signals the
provider to reconcile. The reverse-proxy provider (e.g. caddy) owns a single
reconcile that turns the recorded routes into a running config, driven identically
by the provider's own deploy and by any route change — so the two paths cannot
diverge and a redeploy can never clobber live routes.

## Requirements

### Requirement: public_web capability is purely abstract

The `public_web` capability SHALL contain no provider-specific code — no Caddyfile
(or any proxy config) generation, no SSH, no filesystem paths, no service-reload
commands. `register_route` and `publishStaticSite` SHALL do exactly three
provider-agnostic things: validate the request, record intent in celilo's durable
state, and emit a reconcile signal.

#### Scenario: Registering a route touches no provider

- **WHEN** a consumer calls `register_route`
- **THEN** the capability SHALL validate, upsert the route into durable state, and
  emit the reconcile signal
- **AND** it SHALL NOT SSH any host, render any proxy config, or write any
  provider filesystem path

### Requirement: Route registration validates before recording

`register_route` / `publishStaticSite` SHALL validate that the hostname is served,
that the hostname resolves in a managed zone, and that the path does not collide,
then upsert the route into the `web_routes` store (and the static-site store for
`publishStaticSite`).

#### Scenario: Invalid route is rejected

- **WHEN** a route is registered for a hostname that is not served or whose path
  collides with an existing route
- **THEN** the capability SHALL reject the request without recording it

### Requirement: Route changes signal the provider via a coarse event

After recording a route change, the capability SHALL emit a coarse
`public_web.routes_changed` event that carries no per-route payload — reconcile
re-reads the whole route set and is idempotent over it.

#### Scenario: Coarse signal drives a full re-read

- **WHEN** any route is added, changed, or removed
- **THEN** `public_web.routes_changed` SHALL be emitted as a signal to re-read the
  full route set, not as a per-hostname delta

### Requirement: Provider owns a single reconcile

The reverse-proxy provider module SHALL own exactly one reconcile function that
reads `web_routes` unioned with the provider's `extra_hostnames`, renders the
proxy config, and ships and reloads it. This SHALL be the only place that knows
provider specifics.

#### Scenario: Reconcile renders from recorded routes

- **WHEN** the provider reconcile runs
- **THEN** it SHALL derive its config from the current `web_routes` set (plus
  `extra_hostnames`), never from an empty or caller-supplied route list

### Requirement: Deploy and route-change run the same reconcile

The provider's install/deploy path and its route-change subscription SHALL invoke
the same shared reconcile, so the two triggers cannot diverge. The provider
manifest SHALL declare a subscription on `public_web.routes_changed` bound to its
reconcile hook; the provider's `on_install` SHALL call the same shared `reconcile()`
(keeping deploy-only steps such as firewall/ACME waits separate from the route
render).

#### Scenario: Redeploy does not clobber live routes

- **WHEN** the provider is redeployed
- **THEN** its deploy path SHALL run the same reconcile that reads the real
  `web_routes`, so existing sites are preserved rather than reset to a placeholder

#### Scenario: A route change reconciles via subscription

- **WHEN** `public_web.routes_changed` is emitted
- **THEN** the dispatcher SHALL run the provider's reconcile hook, executing the
  same reconcile body as deploy

### Requirement: A provider's hooks receive its own capability's routes

The framework SHALL inject a read-only view of `web_routes` into the hooks of the
module that PROVIDES `public_web`, symmetric with how consumers of the capability
receive it. This gives the reconcile hook the recorded routes it needs alongside
the provider's own host and config.

#### Scenario: Provider reconcile can read the routes

- **WHEN** the provider's reconcile hook runs (deploy- or event-triggered)
- **THEN** it SHALL have access to a read-only `web_routes` view without importing
  consumer-side wiring

### Requirement: Served hostnames are derived, not mirrored

The set of served hostnames SHALL be computed at reconcile time as
`distinct(web_routes.hostname)` unioned with the provider's `extra_hostnames` — an
explicit config list for hostnames served with no route behind them (e.g. a
landing page or cert pre-warm). No denormalized `config.hostnames` mirror SHALL be
maintained; DNS, ACME, and the proxy config SHALL all read the same derived set.

#### Scenario: A route-less hostname is still served

- **WHEN** a hostname is listed in `extra_hostnames` with no route recorded for it
- **THEN** it SHALL appear in the derived served-hostname set used for DNS, ACME,
  and the proxy config

### Requirement: The capabilities package stays provider-agnostic

Provider- or module-specific code SHALL NOT live in the shared capabilities
package; capabilities are abstract contracts and providers implement them in their
modules. A recurrence gate SHALL scan the capabilities package source for known
provider/module names in code, excluding doc comments.

#### Scenario: Provider name in capability code is flagged

- **WHEN** a known provider/module name appears in capability package code outside
  a doc comment
- **THEN** the gate SHALL fail
