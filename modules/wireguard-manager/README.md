# wireguard-manager

Self-service enrollment for the control-plane VPN. An administrator opens the
page, their browser generates a WireGuard keypair, and the app allocates an
address and registers the peer. They download a config and connect.

The private key is generated in the browser with WebCrypto and never leaves it.
celilo never sees it, the app never stores it, and it is not recoverable — a lost
key means enrolling a new device, not retrieving the old one.

## Read this before you enroll anyone

### Everyone you enroll becomes a fleet administrator

This is not a figure of speech and it is not configurable here.

`wireguard`'s install registers the tunnel's client subnet as a **trusted
source**, which celilo defines as an origin subnet permitted to initiate into
every managed zone. Every peer in that subnet has fleet-wide reach. There is no
second subnet with narrower rights, and per-peer narrowing would not create one:
WireGuard's server-side `AllowedIPs` is crypto-key routing, not access control,
and celilo expresses reach by subnet rather than by host on purpose.

So "self-service" here means **self-service for administrators**. The `idp` group
in `admin_group` (default `vpn-administrators`) is the whole access-control
story. Adding someone to that group is equivalent to granting them administrator
access to the fleet. Treat it that way.

If you want to give someone narrower access to one service, this is the wrong
tool — put that service behind the idp and give them an account.

### Enrollment only works from inside the fleet

A device that is not yet on the VPN cannot reach a manager that is only reachable
over the VPN. Rather than open an internet-facing enrollment path — which would
give back everything the private-only design buys — enrollment happens from
inside.

The app itself lives in `app`, one tier behind `caddy-internal` in `dmz`, and is
never reached directly. Three audiences reach the ingress in front of it, and all
three are inside:

- a device on the operator's LAN (the `internal` zone), through the ingress IP
  the firewall DNATs on the internal side;
- a system already inside `dmz`/`app`/`secure`, at the ingress's own zone
  address;
- an administrator already on the VPN, whose client subnet is a registered
  trusted source.

Practically: a new administrator enrolls while physically on the network, or over
an existing VPN session, and thereafter connects from anywhere. There is no
remote bootstrap. This is a deliberate limitation, not a gap to be worked around
by exposing the manager publicly.

### Revoking a device is not instant

Revocation is written to the app immediately, but it reaches the tunnel on the
next reconcile — a 1-minute timer. **The interval is the window in which a
revoked device still has fleet-wide access.** The UI shows the pending state
rather than hiding it.

For an urgent revocation, do not wait for the timer:

```bash
celilo module run-hook wireguard-manager reconcile_clients
```

Confirm it took effect by checking the tunnel itself rather than the UI:

```bash
celilo module health wireguard-manager
```

The `converged` check reports how many devices are awaiting provision or
revocation. Zero on both means the tunnel carries exactly what the app expects.

## How it fits together

```
  browser ──generates keypair──┐
                               ▼
                     wireguard-manager  ──registers──▶  control_plane_vpn
                         (app zone)                       (wireguard)
                               ▲                               │
                    private_web│                               │renders
                  (caddy-internal,                             ▼
                     dmz zone)
                               │                         wg0 on the box
                          idp (authentik)
```

The app never edits wireguard's configuration. It calls `registerClient` /
`revokeClient` and the provider owns what ends up on the box. The two stores
converge by polling, which is why the lag above exists and why it is visible.

**No public ingress.** The manager requires `private_web`, not `public_web`.
There is no public DNS record, no ACME certificate, no port forward. It is served
under the fleet's internal CA, whose certificate the app bundles with each
downloaded config — a freshly enrolled device has to trust that CA before the
manager is reachable over the tunnel it just joined.

## Signing in

**The app authenticates you itself.** Opening the page starts an OIDC
authorization-code + PKCE login against the idp; the code comes back to
`/auth/callback`, the app swaps it for an access token server-side (its OIDC
client is confidential, so the secret stays on the box), and every API call the
page makes carries that token as a bearer. The app verifies the signature
against the issuer's JWKS and reads your groups out of the token it verified.

Nothing in front of the app is trusted. There is no session cookie and no
server-side session store, so signing out is closing the tab.

Two refusals, and they mean different things:

| you see | it means |
|---|---|
| the page bounces you to the idp | no token yet — sign in |
| "requires membership of the '`<admin_group>`' group" | you signed in, and you are not in the enrollment group |

Earlier releases instead trusted an `X-Forwarded-User` header set by an
authenticating ingress. celilo has never had one, so the header was always
absent — nobody could sign in — and nothing stripped a client-supplied copy, so
anyone who could reach the app could claim to be anyone. Both are gone: there is
no header path left to fall back to.

## Configuration

Only two values normally need setting:

```bash
celilo module config set wireguard-manager allowed_ips '["10.0.0.0/8"]'
celilo module config set wireguard-manager admin_group vpn-administrators
```

One secret is **required** and the deploy refuses without it:

```bash
celilo module secret set wireguard-manager smoketest_bot_password '<a password>'
```

`on_install` provisions a `smoketest_bot` account in `admin_group` with it. That
account is what the e2e login gate signs in as — an account whose password
nothing knows cannot be signed in as, and the gate would quietly degrade to "the
page rendered", which is the exact failure this module already shipped once.
It is a real member of the enrollment group, so treat its password as one.

`allowed_ips` is the list of managed zone CIDRs a client routes over the tunnel.
It is required and has **no default on purpose**. The plausible default is
`0.0.0.0/0`, which would route all of an administrator's traffic — including
their personal browsing — over your fleet. That is a total and silent change to
someone's machine, and it is not this module's decision to make.

The tunnel's own parameters (`vpn_endpoint`, `vpn_server_public_key`,
`client_pool`) are **not** set by hand. `on_install` reads them live from the
provider and writes them into this module's config; a stored copy that drifts
from the running tunnel is exactly the failure celilo#626 was.

## Operating

| question | command |
|---|---|
| Who is enrolled? | `celilo module health wireguard-manager` |
| Is the tunnel in sync? | the `converged` check, above |
| Force a reconcile now | `celilo module run-hook wireguard-manager reconcile_clients` |
| What does the tunnel actually carry? | `celilo module health wireguard` |

### When a reconcile reports peers it left alone

The reconcile deliberately never revokes a peer merely because the app does not
list it. Revocation is tombstone-driven: a device is removed because the app says
it was revoked, never because it is absent from a list. This means a failed or
partial read cannot cut anyone off — the worst it can do is fail to add someone.

A peer on the tunnel that the app does not know about, and has not tombstoned, is
reported as an orphan and left in place. That is usually an app restored from an
older backup. Investigate rather than assume; the peers still work.

## Design

`openspec/changes/wireguard-manager/design.md` — in particular D2 (registrations
live in the provider's config, celilo grows no table), D4 (the app allocates from
`client_pool`, not IPAM), D6 (the two guards that make a broken poll harmless),
D9, D10, D11 and D12, which are the four statements above.
