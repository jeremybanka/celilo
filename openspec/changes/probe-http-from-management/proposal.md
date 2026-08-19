## Why

**celilo's `probe()` HTTP check reports a healthy service as dead, and the six
callers that use it are all silently affected.**

Measured on the live fleet 2026-08-19. Deploying `wireguard-manager` to
celilo-mgr failed with:

```
✗ Hook on_install failed: wireguard-manager: the app did not start listening
  on :3000 within 60s.
```

The app *was* listening. On the host (`10.0.20.15`) at that moment:

```
journalctl -u wireguard-manager  ->  "wireguard-manager listening on :3000"
ss -lntp                         ->  LISTEN 0 512 *:3000 users:(("wireguard-manag",pid=4784))
curl from celilo-mgr             ->  GET http://10.0.20.15:3000/ = 200
```

What failed was the probe:

```
root@10.0.20.15: bash: line 1: curl: command not found
```

The `case 'http'` arm of `probe()` (`packages/capabilities/src/remote.ts`)
SSHes to the target and runs `curl` **there**. The production Proxmox LXC image
(`ubuntu-22.04-standard`) ships no `curl`. Three distinct defects fall out:

1. **Dependency on a toolchain celilo does not control.** The check needs a
   binary to exist on someone else's box. A minimal LXC does not have it.
2. **A tooling failure is indistinguishable from a dead service.**
   `curl: command not found` writes nothing to stdout, so the captured status
   code is `''`, so `accepted.includes('')` is false, so the result is
   `healthy: false` with detail `unreachable`. The probe returns a *confident
   wrong answer*, which is worse than no probe: it cost a 60-second wait and an
   error message naming the wrong cause.
3. **The primitive never inspects the URL.** It unconditionally SSHes to
   `target` and curls whatever URL it was handed — pass it
   `https://example.com/` and it would SSH to your app host to reach the public
   internet. The `localhost` every caller passes is therefore not *instructing*
   anything; it is a convention that happens to work because the primitive
   always runs remotely. `target` decides WHERE, the URL decides WHAT, and
   nothing ties or validates the two. Nothing at a call site reveals that
   `probe(system, { url: 'http://localhost:3000/…' })` SSHes anywhere.

All six call sites pass a loopback URL, so **every one of these health checks
reports "unhealthy" on any host without curl**, and passes today only on hosts
that happen to have it:

```
modules/authentik/scripts/health-check.ts:127
modules/caddy/scripts/health-check.ts:74
modules/forgejo/scripts/health-check.ts:64
modules/forgejo/scripts/restore.ts:150
modules/npm-cache-node/scripts/health-check.ts:58
modules/wireguard-manager/scripts/setup.ts:302
```

No e2e run has ever caught this, and none can: the rig's target image
(`packages/e2e/docker/Dockerfile.target-machine`) installs curl.

## What Changes

- **The HTTP check moves out of `probe()` into a new `probeHttp()`** that runs
  from the management server, in-process, over native `fetch`. No SSH, no curl,
  no binary on the target.
- **`probeHttp()` takes `port` + `path`, never a URL.** It builds the URL itself
  from the target's `ipv4_address`, so a caller cannot express an incoherent
  check and cannot accidentally probe celilo-mgr's own ports.
- **`kind: 'http'` is deleted from `ProbeCheck`** (Rule 3.9 — no accept-both
  shim). `probe()` keeps `systemd` and `command`, which are genuinely "run a
  read-only command on the box" and depend only on binaries that are always
  present or that the caller chose itself.
- **Failure is typed**: `failure: 'unreachable' | 'status'` distinguishes "could
  not connect" from "answered with the wrong code". The tooling-failure bucket
  is eliminated by construction rather than reported — there is no tool.
- All six call sites migrate.

## Impact

- **Affected package:** `@celilo/capabilities` (published; real changeset).
- **Affected modules:** `authentik`, `caddy`, `forgejo`, `npm-cache-node`,
  `wireguard-manager`.
- **Delivery:** modules run their **bundled** copy of `@celilo/capabilities`
  (celilo#173), so publishing the package is not enough — every one of the five
  modules must be republished and redeployed for the fix to reach the fleet.
