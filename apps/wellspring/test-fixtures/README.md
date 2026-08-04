# Parser fixtures

Real output, captured from a macOS machine on 2026-08-04, then sanitized.

**The addresses are documentation ranges, deliberately.** Every address here is
from RFC 5737 (`192.0.2.0/24`, `198.51.100.0/24`, `203.0.113.0/24`) so that no
literal in this directory can be mistaken for a canonical address of anything.
What matters about them is the **role** they play, and the roles are:

| fixture address | role |
|---|---|
| `192.0.2.1` | the default gateway |
| `192.0.2.105` | the host's own address on the underlay |
| `192.0.2.151` | the **configured** resolver — a manual override |
| `198.51.100.65` | a carrier resolver, offered by DHCP |
| `203.0.113.13` | the **overlay-supplied** resolver |
| `203.0.113.0/24` etc. | subnets the overlay has claimed |

MAC addresses are locally-administered (`02:00:00:…`) and UUIDs are synthetic.

The state these fixtures encode is the founding observation, preserved on
purpose:

- DHCP offers gateway + carrier resolvers.
- The Wi-Fi service is configured with a **third, unrelated** resolver.
- A connected overlay injects a supplemental resolver at an order value that
  **outranks** the configured one.
- `wg show` is empty, because the tunnels are GUI-managed — the blind spot.

`wg-show.txt` is the documented `wg(8)` output format, **not** a capture: on the
machine these came from `wg show` returns empty with exit 0 for every tunnel.
See `wg-show-empty.txt`, which is the real capture, and task 0.4 in the change's
`tasks.md` — a real `wg show` capture goes in here once the tunnels are migrated
to `wg-quick`.
