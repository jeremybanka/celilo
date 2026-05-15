# Build Bus — Cross-Machine Publish-Event Flow

## Status

**Draft.** 2026-05-12. The most ambitious of the v2 ideas. Captures the
"celilo as event flow" mental model that gave the project its name.

## Context

A bug fix flows through the celilo system today like this:

```
turnip (laptop)
  fix code in apps/celilo
  bun run publish               → @celilo/cli@0.3.31 on npmjs
                                → bumps lunacycle/package.json's pin
                                → upgrades turnip's global @celilo/cli
                                → publishes affected modules to celilo.computer

celilo-mgmt
  manual: bun update -g @celilo/cli           ← out-of-date global
  manual: celilo module update --all          ← stale modules
  manual: celilo module deploy <each>         ← stale deployments

lunacycle build-machine
  manual: bun install                         ← stale npm deps
  manual: cele2e build-infra && cele2e run    ← stale e2e
  manual: bun run publish (lunacycle)         ← only if e2e green
```

Every "manual" step in that flow is a place where a fix stops moving.
The operator has to push it forward by typing a command. With three
machines involved, that's six manual steps per fix. With ten consumers
of `@celilo/cli`, it's 30+. This doesn't scale.

User's framing (2026-05-12):

> We are identifying a new node finally in celilo. The build bus.
> Perhaps that's publilo, or perhaps it's just another aspect of celilo.
> Publish events are events. When we publish npm modules, we emit
> events. All of our modules are consumers of those events. They
> instantly update themselves, they run unit tests, they hopefully even
> run e2e tests. Once they verify they work, they update themselves
> and they publish new versions of themselves.
>
> There is a daemon on celilo deployment servers that notices when there
> are new celilo modules published. They download them. They run
> backups, they run post-install hooks and database migrations, etc.
> Changesets flow through the entire process.

## User's Vision

Publish events flow on a bus. Consumers subscribe to events for things
they depend on. When a relevant event arrives, the consumer does its
work autonomously — pulls, tests, deploys, republishes. The operator
sets up the subscription topology once; the actual fix-propagation
happens without per-iteration babysitting.

**Critical clarification from the user (2026-05-12)** — the event bus
itself does NOT extend across machines. The existing
`@celilo/event-bus` is per-machine, SQLite-backed, and that's correct:

> I don't think the local-ness of the event bus is a problem. I don't
> think the bus extends to other machines. What extends to other
> machines is publishing events. Webhooks, etc. That is how those
> things happen now and continue to happen. So that's why the event-bus
> is always local. So the lunacycle build machine has a celilo
> event-bus. It can listen for npm publish events for things it depends
> on. When it hears those events, it can reinstall deps, run tests,
> and publish itself. The celilo-mgmt box is another machine. The daemon
> on the celilo-mgmt server listens for updates on the celilo registry
> and will notify packages when they get updates. That will cause them
> to wake up, make a backup, deploy new code, migrate databases, etc.
> None of that infrastructure took an event-bus that spanned the
> different systems.

The right model: **two layers**.
- **Local event bus** (per machine, SQLite, unchanged). Modules running
  on that machine emit/consume local events.
- **Publish-event relay** (cross-machine, over HTTP). An event on a
  publisher (turnip, celilo.computer, npmjs.com) becomes a webhook to
  subscribing machines. The webhook handler on the receiver translates
  the cross-machine event into a local-bus event. From there,
  everything is local.

## Design Decisions

1. **Local bus stays local.** `@celilo/event-bus` doesn't grow a
   network layer. Cross-machine distribution happens at a different
   layer (HTTP webhooks, signed). The bus is a localhost primitive
   that lots of cross-machine code uses; we don't want to entangle
   the two concerns.

2. **Publishers emit cross-machine events via HTTP.** When
   `celilo publish` ships a new version, it:
   - Emits a local bus event (`publish.npm.@celilo/cli@0.3.31`).
   - Fires HTTP POSTs to every registered subscriber URL with a signed
     payload (HMAC-SHA256 with a shared secret, or Ed25519 signature —
     decide in implementation).

   Subscriber URLs come from two places:
   - **Registry-tracked subscribers**: when a machine deploys a celilo
     module, the management server can register interest in upstream
     publish events for that module's dependencies. celilo-registry
     stores the subscription list; on publish, registry fans out the
     notification.
   - **Static config**: an operator can pin `subscribers: [<urls>]` in
     a publisher's config for ad-hoc cross-machine notifications
     (lunacycle dev box subscribing to `@celilo/cli` events without
     needing a deployed module).

3. **Subscribers translate webhooks to local-bus events.** Every
   celilo node runs a tiny HTTP daemon (could be the same daemon that
   already serves the bus). On receiving a signed webhook, verify
   signature, deduplicate (by event ID), emit a local bus event with
   the same name/payload. From there, any local subscriber (Ansible
   hook, deploy daemon, test runner) sees it on the local bus and acts.

4. **Reuse celilo's existing module-hook framework.** Modules already
   support `on_install` and similar hooks via the capability system.
   Add `on_upstream_publish: <event-pattern>` as a hook type — runs
   when a matching publish event lands on the local bus.

   ```yaml
   # in modules/lunacycle/manifest.yml
   hooks:
     on_upstream_publish:
       - event: publish.npm.@celilo/cli@*
         action: ./hooks/on-celilo-cli-publish.sh
       - event: publish.npm.@celilo/e2e@*
         action: ./hooks/on-celilo-e2e-publish.sh
   ```

   The hook script gets the new version as `$CELILO_EVENT_PAYLOAD` and
   decides what to do (reinstall, re-run tests, republish, send a
   notification, ignore based on version range, whatever).

5. **Three concrete subscriber roles to design for.**

   - **Build-box subscriber** (lunacycle dev box): consumes npm publish
     events for declared deps. On event: `bun install` the new version,
     run unit + e2e tests, if green republish own package. If red,
     emit `verify.failed.@celilo/cli@0.3.31` so the upstream publisher
     is notified.

   - **Management-box subscriber** (celilo-mgmt): consumes
     celilo-registry publish events for installed modules. On event:
     `celilo module update <name>`, run pre-deploy hooks (backup,
     migration plan), deploy, run post-deploy hooks, emit
     `deployed.<module>@<version>` locally for observability.

   - **NPM cache subscriber** ([[v2/NPM_CACHE_NODE.md]]): consumes npm
     publish events for cached packages. On event: pre-fetch the new
     tarball, verify integrity, run security scan, serve from cache.

6. **Discovery: how does a publisher know who to notify?**
   - **Registry as switchboard.** Every celilo-registry instance keeps
     a `subscribers` table: `(package_name, callback_url, secret_hash,
     created_at, last_delivered_at)`. Machines register interest via
     an authenticated POST to `/api/v1/subscribe`. On publish, registry
     iterates relevant subscribers and POSTs the webhook.
   - **Static fallback.** Publishers can also write `subscribers:` in
     their local config and call them directly (covers the case where
     a machine subscribes to an npm package not hosted on a celilo
     registry).
   - **npmjs.com is unaware** — npmjs has no webhook API for arbitrary
     subscribers. For events about npmjs publishes, either:
     - The publisher (turnip running `celilo publish`) ALSO fans out
       webhooks for its own publishes (works for any consumer of
       turnip-as-publisher).
     - A celilo cache node polls npmjs and emits derived events
       (works when the cache node is the package's effective registry
       for the consumer).

7. **Authentication via HMAC.** Each subscriber registers with a
   shared secret. Publisher signs every webhook (`X-Celilo-Signature:
   sha256=<hex>`) with that subscriber's secret over the payload.
   Receiver verifies before processing. Single-hop trust; secrets don't
   transit further.

8. **Replay protection and idempotency.** Webhook payload includes
   `event_id: <uuid>` and `timestamp`. Receivers store a
   `processed_events` table keyed on event_id (TTL'd to keep size
   bounded). Duplicate deliveries (publisher retry on transient
   network failure) become no-ops. Timestamp older than N hours
   gets rejected as a replay.

9. **Delivery semantics: at-least-once, with operator-visible failure.**
   Publishers retry on `5xx` / network failures with exponential
   backoff. After max retries, the delivery is recorded as failed in
   the registry's `subscribers` table and emitted as a local event on
   the publisher (`webhook.failed.<subscriber>.<event>`). Operator can
   inspect via `celilo subscribers status` and re-deliver manually.

## Implementation Plan

**Phase 1 — Cross-machine event payload + signature spec.**
- Document the JSON shape for publish events: `{event_id, timestamp,
  name, payload, signature}`.
- Pick HMAC vs. asymmetric signing (probably HMAC for simplicity in
  v1; asymmetric in v2 if we ever want untrusted intermediaries).
- TypeScript types + JSON schema validation.

**Phase 2 — Publisher side.**
- Add subscriber-registration table to `packages/registry-server/`.
- Add a fan-out step to the publish handler: on successful publish,
  enumerate subscribers, fire webhooks with retry.
- New CLI: `celilo publish subscribers list / add / remove`.

**Phase 3 — Subscriber daemon.**
- Tiny HTTP service that runs alongside the local event-bus daemon.
  Receives signed webhooks, verifies, translates to local bus.
- Lives in `packages/event-bus/` (or a new `packages/event-relay/`).
- Started by the celilo-mgmt module's Ansible role (or by lunacycle's
  own deploy, since it's just a service).

**Phase 4 — Module hooks.**
- Add `on_upstream_publish` hook type to the manifest schema.
- Wire celilo's hook executor to listen for `publish.*` events on
  the local bus and dispatch to matching modules.

**Phase 5 — Concrete subscribers.**
- lunacycle: subscribes to `@celilo/cli`, `@celilo/e2e`. Hook reruns
  e2e and republishes lunacycle.
- celilo-mgmt: subscribes to registry events for installed modules.
  Hook is the existing module-update + deploy flow.
- npm cache node ([[v2/NPM_CACHE_NODE.md]]): subscribes once it exists.

**Phase 6 — Operator UX.**
- `celilo subscribers status` — what's subscribed to what, last-delivery
  state, recent failures.
- `celilo subscribers test <subscriber>` — fire a synthetic event for
  end-to-end test of the relay.

## Migration Notes

This is purely additive. Nothing breaks if we don't ship it. Modules
that don't declare `on_upstream_publish` hooks are unaffected.
Publishers that don't have subscribers registered keep working as
today.

Migration order: ship the publisher side first (so events start
flowing), then subscribers can be added incrementally.

## Testing Strategy

- **Unit-test the signature + replay-protection logic.** No network
  required; just pure functions.
- **Integration-test publisher + subscriber in-process.** Spin up
  both as bun servers in a test, fire a publish, assert the subscriber's
  local bus received it.
- **E2E in the simulated internet.** Add a test scenario: deploy
  `lunacycle` + `celilo-mgmt` in the simulator. `celilo publish` from a
  third machine inside the simulator. Assert lunacycle's e2e hook
  ran, assert celilo-mgmt deployed the new module version.
- **Failure-mode tests**: subscriber returns 500 → publisher retries →
  eventually marks failed → operator can inspect. Subscriber signature
  invalid → publisher logs + drops. Duplicate event_id → subscriber
  no-op.

## Open Questions

- **Should there be event ordering guarantees?** Probably no — too
  expensive to enforce across asynchronous webhook delivery. Hooks
  must be idempotent.
- **Versioned event schemas?** Yes — `event.name` carries a version
  suffix (`publish.npm.v1.<pkg>@<v>`). Subscribers can advertise
  what versions they understand; publisher emits all advertised
  versions in parallel.
- **What about deploy events, not just publish events?** Out of
  scope for v1. The bus already supports local deploy events; the
  cross-machine version of that is a much bigger fish. Publish events
  cover the bulk of the fix-propagation use case.
- **Backpressure** — if a subscriber is slow, does the publisher's
  queue grow unboundedly? Probably bound the queue per-subscriber and
  drop oldest, recording the drop as a failure event. (Or fail the
  publisher's publish call, depending on operator preference.)

## Critical Files

**New:**
- `packages/registry-server/src/subscribers.ts` — subscriber registry
  + fan-out logic.
- `packages/event-bus/src/webhook-relay.ts` (or a separate
  `packages/event-relay/`) — the HTTP receiver daemon.
- `apps/celilo/src/cli/commands/subscribers/` — operator UX.

**Modified:**
- `apps/celilo/src/cli/commands/publish/` — emits webhooks after
  successful publish.
- `apps/celilo/src/services/module-loader/` — wires
  `on_upstream_publish` hooks.
- `apps/celilo/src/services/module-validator/manifest-schema.ts` —
  recognizes new hook type.

## Related

- [[v2/PUBLILO_CLI.md]] — `celilo publish` is the natural emit-point
  for publish events.
- [[v2/FIRST_PUBLILO_ALPHA_TAGGING.md]] — alpha publishes emit events
  too; subscribers can filter on dist-tag.
- [[v2/MODULES_SHIP_E2E_FIXTURES.md]] — once fixtures are
  per-module, the build-bus can also propagate fixture changes.
- [[v2/NPM_CACHE_NODE.md]] — cache nodes are first-class subscribers
  for npm publish events.
- [[v2/MANAGEMENT_AS_NETAPP.md]] — celilo-mgmt's deploy daemon is the
  reference implementation of a build-bus subscriber.
