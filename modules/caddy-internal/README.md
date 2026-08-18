# caddy-internal

A second Caddy that serves the fleet and nothing else. It provides the
`private_web` capability.

## What makes it different from `caddy`

They are siblings, not variants. `caddy` opens :80/:443 through the firewall,
publishes a public A record through `dns_registrar`, and gets its certificate
from an ACME HTTP-01 challenge — a chain that structurally needs an inbound
connection from the internet. This module does none of that:

| | `caddy` | `caddy-internal` |
|---|---|---|
| firewall | `exposeService([80, 443])` on the external interface | `exposeService([80, 443], ingressIp)` — one DNAT on an `internal`-subnet address, nothing external |
| DNS | public record + internal view | internal view only |
| certificate | ACME (Let's Encrypt) | Caddy's own local CA (`tls internal`) |
| zone | `dmz` | `dmz` |

Those absences ARE the capability. `public_web` cannot express them:
registering a route on a new hostname there *requires* a `dns_registrar` and
throws when it cannot publish, deliberately, because a served-but-unreachable
route is the failure it exists to prevent. Inverting that with a `private: true`
flag would make the thing it refuses into the thing it is asked for. See design
decision D10 in `openspec/changes/wireguard-manager/design.md`.

## Which network you must be on

**A client must already be inside the fleet to reach anything this ingress
serves.** Nothing here is published to the internet, and that is not a gap to be
closed later.

The ingress lives in `dmz`, in front of the things it fronts, and there are three
ways in — all of them internal:

| client | address it uses | how |
|---|---|---|
| a device on the operator's LAN (`internal`) | `ingress_ip` | the firewall DNATs a dedicated `internal`-subnet address onto :80/:443 here. Internal side only; the external interface is untouched |
| a system in `dmz`/`app`/`secure` | the ingress's own dmz IP | direct, in-zone |
| an administrator on the VPN | either | the tunnel's client subnet is a registered trusted source, so it reaches every segmented zone |

Internal DNS answers each audience with the address it can actually route to —
`ingress_ip` by default, the dmz address as a source-based view override for
clients already inside the segmented zones. One record, two answers.

The `ingress_ip` is IPAM-allocated at `module generate` time and reserved, so it
does not move between deploys and nothing else is handed it.

This matters most for the case the capability was built for: a service that hands
out VPN enrolment. A device that is not yet on the VPN cannot reach a manager
reachable only over the VPN, so enrolment happens from inside (design D11).
Opening an internet-facing enrolment path would give back exactly what this
module buys.

Earlier versions of this module placed the ingress in `internal` instead, on the
grounds that a LAN device could not reach a `dmz` service without a public port
forward. That conflated a public forward with an internal-side ingress IP; the
row above is the mechanism that makes it wrong (celilo#879). Placing the ingress
in `dmz` is also what lets it serve a browser that lives in a segmented zone —
the firewall's tier chain runs from less-trusted to more-trusted, so an
`internal`-resident ingress never could.

## The certificate, and who has to trust it

Certificates come from a CA that Caddy generates on this box. Clients that do
not trust it get a warning page.

That is usually a distribution problem and here it is nearly free: the people who
must trust the CA are the same people who just downloaded something from the
service behind it, so **the CA certificate ships in the same bundle**.
`getCaCertificate()` exists for exactly that, and a consumer serving a
downloadable bundle should include it. `modules/hello-private-foo` shows the
whole pattern in about five lines.

## Where the routes live

In this module's own config, under `routes` — not in celilo's `web_routes`
table (celilo#846). That is a correctness requirement, not a layering
preference: `caddy` derives the hostnames it serves from *every* row of
`web_routes`, so a private route written there would be picked up and served by
the PUBLIC caddy on its next reconcile. Storage is the privacy boundary.

A route change reconciles synchronously inside the capability call, so a
consumer's `registerReverseProxy` returns after the route is live. (`caddy` is
asynchronous because it reacts to a `public_web.routes_changed` event; there is
no such event here and inventing one would only add a delay.)

## Configuration

```bash
celilo module config set caddy-internal hostnames '["vpn.example.org"]'
celilo module deploy caddy-internal
```

`hostnames[0]` is `defaultHostname` — the name a consumer's route attaches to
when it names none. Every entry is registered in the fleet's internal DNS view
by the deploy.

Unlike `public_web`, a consumer **cannot** register a route on a hostname this
ingress is not already configured for. A capability factory gets no capabilities
of its own, so it has no way to add the internal DNS record a new name would
need; it refuses rather than serving a site block nobody can resolve. Add the
name to `hostnames` and redeploy.

## Requirements

- A `dns_internal` provider (e.g. `knot-unbound-internal`). Required, not
  optional: these names are published nowhere else, so an ingress whose records
  were skipped serves FQDNs that resolve for nobody.
- A machine or container service in the `dmz` zone.
- A `firewall` provider (e.g. `iptables`), to DNAT the ingress IP. Optional in
  the honest sense: without one there are no segmented zones to be behind, so
  the ingress is directly reachable and the DNAT would have nothing to do. The
  deploy says so rather than failing.

No public port is ever opened, with or without a firewall.
