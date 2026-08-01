# Rolling out alerting

How this feature reaches the live fleet, in the order it has to happen, with
the verification that proves each step rather than assuming it.

The shape of the problem: **four layers ship by four different paths**, and
sending one down the wrong path silently fails to deliver. That is the whole
reason this document exists.

| what changed | how it reaches the fleet |
|---|---|
| `@celilo/cli` (`apps/celilo/src/**`) | CI `release` workflow: npm + `.deb` + apt_publish → `apt-upgrade` on celilo-mgr |
| `@celilo/capabilities` | CI publishes it, then **every consuming module must be republished** (a module runs the capability code it *bundles* — ISS-0104) |
| the `signal` module | CI publishes to the registry → `module update` + `module deploy` on-server |
| the libsignal native | **manual** `bun run publish:libsignal` on aarch64 → apt repo → installed by the role at deploy (#424) |
| DB migration `0017_alerting.sql` | rides the cli `.deb`, but apt does **not** apply it (ISS-0100) |

`/celilo-release` drives most of this chain; this document is the alerting-
specific ordering and the checks that matter.

---

## Preconditions

- [ ] PR #420 merged to `main` (done — merge commit `045d3c39`).
- [ ] The VPN is up: `git.celilo.computer` and `apt.celilo.computer` are on the
      internal network, and every stage below needs one or both.
- [ ] An **aarch64** machine available to build the native (any of the fleet, or
      the workstation). x86_64 cannot produce it and does not need it.
- [ ] `celilo-apt-repo` deployed and its `upload_token` retrievable.
- [ ] A Signal account to link as the secondary device, and a phone with the
      Signal app to scan the QR.

Note what is **not** required: the transport declares no capability
dependencies. It does not need caddy, DNS, or the firewall — deliberately, so
that a transport can still tell you those are broken.

---

## Stage 1 — Release the packages (CI does this, not you)

**Do not run `bun run publish`.** This repo releases through a two-phase
changesets flow in `.forgejo/workflows/release.yml`, and that workflow also
builds the `.deb` and pushes it to the apt repo. Publishing by hand puts npm out
of sync with what changesets thinks it has released.

The trigger is **manual** (`workflow_dispatch`) — the push-to-main trigger is
deliberately disabled (ISS-0146).

1. **Run the `release` workflow.** With changesets pending and no open Version
   Packages PR, it creates/updates one: version bumps + CHANGELOG, nothing
   published yet.
2. **Merge the Version Packages PR.** Its checks run on their own merits (the
   workflow authors those pushes with a real PAT precisely so they do).
3. **Run the `release` workflow again.** Now it publishes:
   - `@celilo/*` to npm,
   - the modules to the celilo registry (so `celilo module update signal` finds
     the new version),
   - builds the **arm64** `.deb` (celilo-mgr is arm64),
   - pushes it to `apt.celilo.computer` via `apt_publish`,
   - cuts a Forgejo release.

Alerting contributes four changesets (`add-alerting-foundation`,
`alerting-delivery-and-interviews`, `signal-aarch64`, plus the module bump), so
expect `@celilo/cli` and `@celilo/capabilities` to both move.

⚠️ **`@celilo/capabilities` changed, so every consuming module must be
republished.** A module executes the capability code it *bundles*, not the copy
in the main install — the trap ISS-0104 exists for. The registry publish above
covers modules in this repo; verify `signal` actually got a new version rather
than assuming.

**Verify** before moving on:
```bash
npm view @celilo/cli version
npm view @celilo/capabilities version
curl -fsI https://apt.celilo.computer/pool/celilo_1:<version>_arm64.deb | head -1
```

---

## Stage 2 — Get it onto celilo-mgr

CI published the `.deb`; nothing has installed it. On celilo-mgr:

```bash
celilo apt-upgrade
```

⚠️ **Apply the migration.** `0017_alerting.sql` creates nine tables and rides
the `.deb`, but apt will not run it (ISS-0100). Nothing in alerting works
without it, and the failure is an opaque "no such table".

Note the number: it was renumbered from `0016` during the merge with main,
because main's `0016_trusted_sources` landed first and drizzle applies by index.

```bash
celilo --remote celilo-api@celilo-mgr system migrate
```

**Verify:** the new commands exist and the schema landed.
```bash
celilo --remote celilo-api@celilo-mgr alerts list      # empty, not an error
celilo --remote celilo-api@celilo-mgr monitor list     # empty, not an error
```

An empty list is the pass condition. An error mentioning a missing table means
the migration did not apply.

---

## Stage 3 — Build and publish the libsignal native

On an aarch64 machine:

```bash
bun run build:libsignal
CELILO_APT_TOKEN=<token> bun run publish:libsignal
```

Full runbook, including the version-pairing rule: `modules/signal/build/README.md`.

**Verify** it is actually servable — a 200 from the publish endpoint only means
the file was accepted, and reprepro processes `incoming/` asynchronously:

```bash
curl -fsI https://apt.celilo.computer/pool/libsignal-jni_0.96.3_arm64.deb | head -1
```

Skipping this step does not fail loudly at deploy — it fails *during* the
ansible run, on a half-configured host.

---

## Stage 4 — Deploy the signal transport

Publish the module, then deploy it. Use `/celilo-deploy`, which handles
placement and the interview prompts.

```bash
celilo module update signal
celilo module deploy signal
```

The module needs one secret before deploying:
```bash
celilo module secret set signal account_number '+1...'   # YOUR Signal number
```

**Expect the deploy to report the transport DEGRADED.** That is correct and not
a failure: the device is not linked yet.

### Link the device — the one manual step

Linking cannot be automated; it is a QR scan. On the signal host:

```bash
signal-cli link -n celilo
```

Scan the printed QR with **Signal → Settings → Linked Devices → Link New
Device**.

We enrol as a *secondary device* of an existing account rather than registering
a new number: Signal blocks most VOIP ranges and bans bot-ish registrations, so
a fresh number is the least reliable path. The trade-off is that alerts appear
to come from your own account (design R2).

**Verify** the link took:
```bash
celilo --remote celilo-api@celilo-mgr monitor run signal
celilo --remote celilo-api@celilo-mgr alerts list
```

`account_linked` should be gone from the alert list. While unlinked it shows as
a **warning**, not a failure — a fresh install awaiting the QR scan is expected,
and failing it would make every first deploy look broken. A *revoked* link is a
failure, because that is a transport that used to work and silently cannot send.

---

## Stage 5 — Configure who gets told

```bash
celilo person add peba --timezone America/Los_Angeles --quiet-hours 22:00-07:00
celilo route add peba signal --address '+1...' --can-ack
celilo escalation-policy add oncall
celilo escalation-policy step oncall peba signal --after 0
```

Full guide: `apps/celilo/docs/ALERTING.md`.

**Verify end to end — send yourself a real page.** This is the step that proves
the thing actually works, and it is the only one that exercises Signal's real
network:

```bash
celilo alerts silence <some-key> --for 1m    # or wait for a real one
```

Better: temporarily stop a monitored service and let the sweep page you. If a
message arrives on your phone, every layer is working. **Reply with the token**
and confirm the ack lands:

```bash
celilo alerts list          # state should be `acked`
```

If you never get a message, that is the whole feature not working — do not move
on.

---

## Stage 6 — Turn on monitoring

Modules declaring `hooks.health_check.interval` get a monitor on first deploy.
For everything already deployed, add them deliberately:

```bash
celilo monitor add caddy --interval 15m
celilo monitor add machines_reachable --interval 5m
celilo escalation-policy assign oncall caddy
```

`machines_reachable` is unsuppressible on purpose — it is how you find out the
fleet is unreachable, so nothing may explain it away.

The sweep registers itself as an ordinary bus subscriber on `timer.tick.5m` the
first time a monitor is created — no new scheduler, and it survives restarts
because the dispatcher already does.

**Verify** the sweep is actually attached and running:
```bash
celilo events list-subscribers | grep celilo-alerting
celilo alerts sweep                  # run one by hand
celilo module list                   # health column populated
```

Two subscribers should be present: `celilo-alerting-sweep` and
`celilo-alerting-inbound`.

---

## Rollback

Alerting is **additive and inert**: with no monitors and no routes configured,
nothing changes. So rollback is graduated rather than all-or-nothing.

| symptom | action |
|---|---|
| too noisy | `celilo monitor disable <target>` — stops the check running |
| one alert is noise | `celilo alerts silence <key> --for 24h` |
| paging the wrong person | remove the escalation step; alerts still record |
| transport broken | `celilo route` remove — alerts record, nobody is paged |
| worse | `celilo module remove signal`; alerting keeps recording state |

Only a `@celilo/cli` downgrade needs the apt path, and the migration is additive
— nine new tables, no existing table altered — so an older CLI ignores them
rather than breaking.

---

## Known sharp edges

- **The native is built by hand.** Until [#424](https://git.celilo.computer/celilo/celilo/issues/424),
  a libsignal version bump means someone runs `bun run publish:libsignal` on an
  aarch64 box. The build script refuses to produce a mismatched artifact, so the
  failure mode is a loud build error rather than a native that will not load.
- **Signal is the only transport.** A single point of failure for the subsystem
  whose job is to work when other things do not — [#423](https://git.celilo.computer/celilo/celilo/issues/423)
  tracks an SMTP second channel.
- **Ack turnaround is five minutes**, because the inbound poll rides the same
  fixed `timer.tick.5m`. `celilo alerts poll` by hand is immediate. A tighter
  loop can be added later without changing anything else.
- **No dead-man's switch yet.** Nothing currently proves the alert path still
  works when there is nothing to alert about — filed at MVP time, still open.
- **Quiet hours defer, they do not drop.** A page raised at 03:00 arrives when
  the window ends *if it is still a problem*. Worth knowing before the first
  morning it happens.
