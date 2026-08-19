## Context

See `proposal.md` for the defect. The facts that shape the design, each measured
rather than assumed:

**The current implementation** (`packages/capabilities/src/remote.ts`, ~line 470):

```ts
const cmd = `curl -s --connect-timeout 5 --max-time 10 -o /dev/null -w '%{http_code}' … ${shellEscape(check.url)}`;
const r = remoteExec(target, cmd, opts, runner);   // → ssh <user>@<ip> '<cmd>'
```

**The other probe kinds are fine, and are useful precedent.** `systemd` runs
`systemctl is-active`, which is present on every systemd host by definition.
`command` runs a string the caller supplied, so the caller owns the dependency.
Only `http` invents a dependency the caller never asked for. This is a targeted
defect, not a case for redesigning `probe()`.

**A module already reaches an app from the management server.**
`modules/authentik/scripts/health-check.ts:62` does exactly what this change
proposes:

```ts
const resp = await fetchImpl(`http://${containerIp}:9000/api/v3/admin/version/`, {
  headers: token ? { Authorization: `Bearer ${token}` } : {},
  signal: AbortSignal.timeout(10_000),
});
```

…and then, forty lines later, probes *the same host on the same port* through
the curl path (`kind: 'http', url: 'http://localhost:9000/'`). One module, one
service, two mechanisms — and the author reached for local `fetch` the moment
they needed auth headers and a real error message. The `catch` arm there already
distinguishes "unreachable" from "wrong status", which is the taxonomy this
design generalises.

**The fetch behaviours this depends on were verified on Bun**, not assumed
(hooks run under Bun on celilo-mgr):

| Behaviour | Result |
|---|---|
| `headers: { Host: 'app.example.com' }` reaches the server | passes through verbatim |
| `redirect: 'manual'` observes a 308 rather than following it | `r.status === 308` |
| connection refused | throws; caught and reported |

The Host-header case matters because caddy's probe checks a named vhost, and the
308 case because caddy's HTTP→HTTPS redirect is a *healthy* answer. `fetch`
follows redirects by default, so `redirect: 'manual'` is load-bearing, not
decoration.

**`waitFor` already accepts an async predicate** (`predicate: () => boolean |
Promise<boolean>`), so making the HTTP check async costs the two `waitFor`
callers nothing but an `await`.

**Nothing in the celilo backend consumes `probe()`** — it is exported from
`@celilo/capabilities` for module hooks. The blast radius is the six call sites,
their unit tests, and the package's own `remote.test.ts`.

## User's Vision

peba, on being shown the failure:

> "why would you EVER use curl from the target host rather than from
> celilo-mgr?"

> "path not reachable is not particularly interesting. sure, we could probe that
> after we find something didn't come up, but I would take a robust test from
> celilo-mgr any day."

So: **run the check from celilo-mgr, whose toolchain celilo owns.** The two
arguments for target-side probing were both checked and both failed:

- *"an app might bind loopback-only."* Measured on the affected host: the only
  loopback-only listeners are `systemd-resolved` (127.0.0.53:53) and `postfix`
  (127.0.0.1:25). No celilo module service binds loopback-only;
  `wireguard-manager` binds `*:3000`. If one ever does, that is a new check
  kind, not a reason to keep this one broken (D7).
- *"mgr-side probing conflates liveness with zone routing."* celilo-mgr is
  `secure-mgmt`, which by design reaches every tier by trust. It is the one box
  that can see everything.

## Goals / Non-Goals

**Goals**

- A health probe that cannot fail because of its own tooling.
- A signature where WHERE and WHAT are the same decision, owned by the
  primitive.
- A typed distinction between "could not connect" and "answered wrong".
- All six callers migrated; no compatibility shim.

**Non-Goals**

- Redesigning `probe()`'s `systemd` / `command` kinds. They are correct.
- Reachability *diagnosis* on failure (D7 — deliberately deferred, with the
  reasoning recorded).
- HTTPS / TLS options (D6 — no caller needs them today).
- The stale-`generated/` deploy bug, filed separately.

## Design Decisions

### D1 — HTTP leaves `probe()` and becomes its own primitive, `probeHttp()`

The brief asks whether target-side execution should become a separate *kind*.
The answer is the reverse: **the HTTP check is the one that no longer belongs in
`probe()`.**

`probe()` means "run a read-only command on the box over SSH". Every remaining
kind does that, synchronously, through `remoteExec`, with a `Runner` seam. The
new HTTP check does none of those things: no SSH, no command, no `Runner`, and
it is asynchronous. Keeping it as a fourth `kind` would mean one function whose
mechanism, dependencies, failure modes and return type all depend on the
discriminator — which is exactly the incoherence being fixed.

```ts
export async function probeHttp(
  target: { ipv4_address: string },
  check: HttpProbe,
  fetchImpl: Fetcher = fetch,
): Promise<HttpProbeResult>
```

`kind: 'http'` is **deleted** from `ProbeCheck` — no deprecated alias, no
accept-both shim (Rule 3.9). Deleting it from the type is what makes the
compiler enumerate the six call sites.

**Cost:** the two `waitFor` sites and four health checks gain an `await`. All
six are already inside `async` functions.

**Alternative rejected:** make `probe()` itself async and keep one entry point.
That forces `await` onto every `systemd`/`command` caller across the module tree
to solve a problem none of them have.

### D2 — No URL. `port` + `path`, and the primitive builds the address

This is the non-negotiable half of the fix, and the trap the brief warns about:
flipping execution to the management server while callers still pass
`http://localhost:3000/` would probe **celilo-mgr's own port 3000** — green
whenever anything happens to be listening, meaningless, and silent. Strictly
worse than the bug being fixed.

<!-- how do you distinguish between http and https? -->


```ts
export interface HttpProbe {
  /** TCP port the app listens on, on the target system. */
  port: number;
  /** Request path. Default '/'. */
  path?: string;
  /** Acceptable HTTP status(es). Default 200. */
  expectStatus?: number | number[];
  /** Extra request headers, e.g. `{ Host: 'app.example.com' }` for a vhost. */
  headers?: Record<string, string>;
  /** Request budget. Default 10_000. */
  timeoutMs?: number;
}
```

The primitive builds `http://${target.ipv4_address}:${port}${path}`. A caller
cannot name a host, so WHERE is decided once, by the target argument, and cannot
disagree with WHAT. `http://localhost` and `https://example.com` become
unrepresentable rather than merely discouraged.

### D3 — The target parameter is the structural minimum, not `RemoteTarget`

`RemoteTarget` is `{ ipv4_address, user?, port?, identityFile? }` — SSH login,
SSH port, SSH key. None apply here, and `RemoteTarget.port` (SSH) sitting beside
`HttpProbe.port` (the app) is a footgun in exactly the code that just got bitten
by an ambiguous address. Accepting `{ ipv4_address: string }` inline keeps the
signature honest about what it uses; `DeployedSystem` and `RemoteTarget` both
satisfy it structurally, so no call site is inconvenienced.

**Recommendation:** as written above. No new named interface for one field.

### D4 — Typed failure: `'unreachable' | 'status'`

```ts
export interface HttpProbeResult {
  healthy: boolean;
  /** Human-readable detail for the health report. */
  detail: string;
  /** Why it failed. Absent when healthy. */
  failure?: 'unreachable' | 'status';
}
```

- `fetch` throws (refused, timeout, no route) → `failure: 'unreachable'`, and
  `detail` carries the thrown message.
- `fetch` returns an unaccepted status → `failure: 'status'`, `detail` names
  observed vs wanted.

**There is no third bucket for a tooling failure, because there is no tool.**
That is the point of the change rather than an omission: the original defect was
a missing binary collapsing into the `unreachable` bucket, and it cannot recur
when the request is made in-process by the same runtime that is asking the
question. The residual distinction that *is* meaningful — got an answer vs did
not — is now typed, so a caller can branch on it (D7) instead of parsing prose.

### D5 — `redirect: 'manual'`, always

caddy accepts `[200, 308]`, where 308 is its HTTP→HTTPS redirect and a healthy
answer. `fetch` follows redirects by default and would report the *followed*
response, so the probe would silently stop measuring what it was written to
measure. Non-negotiable, and verified above.

### D6 — HTTP only; no `scheme` / TLS knob

All six callers are plain HTTP against a service port. Adding `scheme`,
`rejectUnauthorized`, or a CA bundle now would be building for a caller that
does not exist. **Skipped; add when a module actually terminates TLS on its own
service port** — one field and one branch when that day comes.

### D7 — Reachability diagnosis on failure: designed, deliberately not built

peba's aside — *"we could probe that after we find something didn't come up"* —
is right about ordering: diagnosis is a second step on failure, not a first
check. `failure: 'unreachable'` (D4) is the hook that makes it a one-liner
whenever a caller wants it, using primitives that already exist:

```ts
if (r.failure === 'unreachable') {
  const log = tailLog({ target: system, unit: MANAGER_UNIT, lines: 20, runner: run });
  throw new Error(`… did not answer on :${port}. Last log lines:\n${log.stdout}`);
}
```

**Recommendation: do not build a `diagnose()` primitive in this change.** Only
one of the six callers (`wireguard-manager`'s deploy-blocking wait) has an
operator staring at the failure, and its brief explicitly limits this change to
its single probe call site while a fleet rollout is in flight. Generalising a
helper for one hypothetical caller is the abstraction this codebase does not
need yet; the typed `failure` field is the part that has to exist now, and it
does.

Note also that the obvious diagnostic — `ss -lntp` on the target — is the *same
class of assumption* that caused this bug (a binary on someone else's box).
`tailLog`/`systemctl` are safe because systemd guarantees them. Worth saying out
loud so the follow-up does not reintroduce the defect in a diagnostic.

### D8 — The e2e rig cannot gate this; the unit test is the gate

`packages/e2e/docker/Dockerfile.target-machine` installs curl, so every target
in the rig has the binary the production LXC lacks. **A green e2e run proves
nothing about this bug, and did not, for as long as the bug existed.** This is
the same shape as celilo#626 (a thorough gate that could only ever exercise the
rows it could produce): the harness was structurally incapable of holding the
failing condition.

The gate is therefore a unit test with a fake `Fetcher` (Rule 7.6 — watched to
fail first). Adding curl-less targets to the rig is a real improvement and a
different change; it is not a prerequisite here, because the fix removes the
dependency rather than tolerating its absence.

## Implementation Plan

1. **`packages/capabilities/src/remote.ts`**
   - Add `HttpProbe`, `HttpProbeResult`, `probeHttp()`.
   - Delete the `kind: 'http'` member of `ProbeCheck` and its `case 'http'` arm.
   - Update the `waitFor` doc comment at ~line 191, which uses the HTTP kind as
     its example (Rule 1.5), and `probe()`'s own doc comment, which currently
     states "For HTTP, curl runs *on* the box".
2. **`packages/capabilities/src/index.ts`** — export `probeHttp`, `HttpProbe`,
   `HttpProbeResult`.
3. **Migrate the six call sites** (table below). Each module's hook already has
   a `Fetcher` seam or gains one the way authentik does (`fetchImpl: fetch` at
   the `defineHook` boundary).
4. **Tests** — `remote.test.ts` HTTP cases rewritten against a mock fetcher;
   each module's hook test updated; new failing-first case for D4.
5. **Changeset** — real, `@celilo/capabilities`, minor (new surface + a breaking
   removal within a package whose consumers are all in this repo).
6. **Republish/redeploy note in the PR** — the five affected modules bundle
   their own copy of `@celilo/capabilities` (celilo#173).

### Call-site migration

| Site | Today | After |
|---|---|---|
| `authentik/health-check.ts:124` | `url: 'http://localhost:9000/'`, `[200,301,302]` | `probeHttp(system, { port: 9000, expectStatus: [200,301,302] }, fetchImpl)` |
| `caddy/health-check.ts:71` | `url: 'http://localhost'`, Host header, `[200,308]` | `probeHttp(system, { port: 80, headers: { Host: fqdn }, expectStatus: [200,308] }, fetchImpl)` |
| `forgejo/health-check.ts:64` | `url: 'http://localhost:3000/api/v1/version'` | `probeHttp(system, { port: 3000, path: '/api/v1/version' }, fetchImpl)` |
| `forgejo/restore.ts:150` | same, inside `waitFor` | same, `await` inside the predicate |
| `npm-cache-node/health-check.ts:58` | `url: http://localhost:${cachePort}/-/ping` | `probeHttp(system, { port: cachePort, path: '/-/ping' }, fetchImpl)` |
| `wireguard-manager/setup.ts:302` | `url: http://127.0.0.1:${app_port}/`, inside `waitFor` | `probeHttp({ ipv4_address: system.ipv4_address }, { port: config.app_port }, fetchImpl)` |

caddy's implicit port is the one substantive reading: `http://localhost` means
port 80, so the migrated call names 80 explicitly. That is the coherence gain —
the port was always there, just invisible.

## Testing Strategy

**The failing-first gate (Rule 7.6).** A test that a curl-less target is not
reported as a dead service. Against today's implementation it is written as: a
mock runner answering the curl command with `ok: false, stderr: 'bash: line 1:
curl: command not found'`, asserting the result is distinguishable from a
service that is genuinely down. Today both produce `healthy: false, detail:
"… → unreachable"` — identical strings, so the assertion fails. After the
change the case is expressed against `probeHttp`, where the tooling failure is
unrepresentable and connection failure carries `failure: 'unreachable'`. **This
test will be run and watched to fail before the fix lands, and the transcript of
that failure quoted in the PR.**

**Unit (`packages/capabilities/src/remote.test.ts`)**, with `createMockFetcher`:

- accepted status → `healthy: true`, detail names the built URL
- status list, and the `Host` header reaching the request
- unaccepted status → `healthy: false`, `failure: 'status'`, detail names wanted
- fetcher throws → `healthy: false`, `failure: 'unreachable'`
- **URL construction** — the request URL is `http://<target ip>:<port><path>`,
  the assertion that the D2 trap cannot recur
- 308 is observed, not followed (`redirect: 'manual'` passed)
- `ProbeCheck` no longer admits `kind: 'http'` (type-level; the compiler is the
  assertion)

**Module hook tests** — five modules' existing health-check/setup tests, updated
to inject a mock fetcher.

**e2e** — no new suite. See D8: the rig cannot reproduce the original failure,
and a green run there would be evidence of nothing. Existing suites must stay
green, which is a regression check on the migration, not on the defect.

**Gates** — `bunx biome check .`, `bun run check:typecheck`,
`bun run check:modules`, all from the repo root, all zero.

## Critical Files

| File | Why |
|---|---|
| `packages/capabilities/src/remote.ts` | `probe()`, `ProbeCheck`, and the new `probeHttp()`. The whole defect. |
| `packages/capabilities/src/index.ts` | Public surface of the package. |
| `packages/capabilities/src/testing.ts` | `Fetcher` / `createMockFetcher` — the seam the new primitive and its tests use. Unchanged. |
| `packages/capabilities/src/remote.test.ts` | Existing HTTP probe tests (lines 379-415) are rewritten. |
| `modules/authentik/scripts/health-check.ts` | Call site, and the precedent for mgr-side fetch. |
| `modules/caddy/scripts/health-check.ts` | Call site; the only one with a Host header and an implicit port. |
| `modules/forgejo/scripts/health-check.ts`, `restore.ts` | Two call sites, one inside `waitFor`. |
| `modules/npm-cache-node/scripts/health-check.ts` | Call site. |
| `modules/wireguard-manager/scripts/setup.ts` | Call site; the failure that exposed all of this. Rollout in flight — touch the probe call and nothing else. |
| `packages/e2e/docker/Dockerfile.target-machine` | Not edited. Named because its `curl` is why no gate ever caught this. |
