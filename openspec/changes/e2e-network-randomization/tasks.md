## Status

**0% done (0/10 implementation tasks).** Archive candidate: **NO** — fully unshipped.
No random-RFC1918 selection, no per-run base, no IP-helper API; the `192.168.0.x`
literals the change exists to remove are all still present.
Evidence:
- No `internalIp` helper / no randomization anywhere: `grep -rn "internalIp\|randomRfc1918\|RFC1918\|internalBase" packages/e2e/src/` → 0 hits.
- Literals still hard-coded: `src/docker-compose-generator.ts` (15 `192.168` matches), `src/types.ts` (7), `src/fixtures.ts` (2), `src/network-builder.ts` (1).
- `types.ts:78` still documents the fixed `192.168.0.101` internal address.

**Capabilities touched:** `e2e-network-randomization`

## 1. Phase A — generator + types parameterization

- [ ] 1.1 At network build, pick a random RFC1918 /24 for `internal`, avoiding the public-sim ranges (`100.100.0.0/16`) and the `dmz`/`app`/`secure` ranges — not found.
- [ ] 1.2 Seed/log the chosen base via injected `args`, not an un-loggable `Math.random()`, so a failing run is reproducible — not found.
- [ ] 1.3 Set the docker internal network CIDR from the base in `docker-compose-generator.ts` — not found (still literal `192.168.0.x`).
- [ ] 1.4 Derive every internal `ipv4_address` from the base by last octet (`fw-main` .254, `dns-int` .10, gateway .1, …) — not found.
- [ ] 1.5 Make `types.ts` (`ZONE_GATEWAYS.internal`, subnet constant) and `container-manager.ts` (`system init` seed) use the base — not found (`types.ts` still has 7 literals).
- [ ] 1.6 Set celilo's `network.internal.subnet` + gateway from the same base — not found.

## 2. Phase B — test IP-helper API + de-literalize tests

- [ ] 2.1 Add the IP-helper surface to `network-builder.ts` (e.g. `net.internalIp('fw-main')`) — not found.
- [ ] 2.2 Update `fixtures.ts` (`dns-int`) to the derived base — not found (still literal).
- [ ] 2.3 Replace the ~97 `192.168.0.x` literals across the ~15 `*/e2e/*.test.ts` files with the helper — not found.

## 3. Phase C — (optional) randomize dmz/app/secure

- [ ] 3.1 Extend randomization to `dmz`/`app`/`secure`, driven by the firewall module's provided-networks config — not found.

## 4. Verify

- [ ] 4.1 Run the e2e suite on a green honest-harness baseline; confirm a randomized run passes — (manual/runtime — not verified here; blocked, nothing implemented).
- [ ] 4.2 Confirm the logged base makes a failing run reproducible — (manual/runtime — not verified here; blocked, nothing implemented).
