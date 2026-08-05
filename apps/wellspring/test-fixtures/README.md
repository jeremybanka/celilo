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

`wg-show.txt` IS a real capture (task 0.4), taken from a `wg-quick`-managed
tunnel with a live handshake, then sanitized: keys replaced with placeholders,
endpoint and allowed-IPs moved into documentation ranges. The handshake age,
counters and structure are exactly as `wg(8)` printed them.

`wg-show-empty.txt` is also real — it is what `wg show` returns for a
**GUI-app-managed** tunnel, and what it returns when no tunnel is up at all.
Both produce no interfaces, and telling those two apart is why `wgAccess`
exists.
