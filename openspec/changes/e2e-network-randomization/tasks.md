## 1. Phase A — generator + types parameterization

- [ ] 1.1 At network build, pick a random RFC1918 /24 for `internal`, avoiding the public-sim ranges (`100.100.0.0/16`) and the `dmz`/`app`/`secure` ranges
- [ ] 1.2 Seed/log the chosen base via injected `args`, not an un-loggable `Math.random()`, so a failing run is reproducible
- [ ] 1.3 Set the docker internal network CIDR from the base in `docker-compose-generator.ts`
- [ ] 1.4 Derive every internal `ipv4_address` from the base by last octet (`fw-main` .254, `dns-int` .10, gateway .1, …)
- [ ] 1.5 Make `types.ts` (`ZONE_GATEWAYS.internal`, subnet constant) and `container-manager.ts` (`system init` seed) use the base
- [ ] 1.6 Set celilo's `network.internal.subnet` + gateway from the same base

## 2. Phase B — test IP-helper API + de-literalize tests

- [ ] 2.1 Add the IP-helper surface to `network-builder.ts` (e.g. `net.internalIp('fw-main')`)
- [ ] 2.2 Update `fixtures.ts` (`dns-int`) to the derived base
- [ ] 2.3 Replace the ~97 `192.168.0.x` literals across the ~15 `*/e2e/*.test.ts` files with the helper

## 3. Phase C — (optional) randomize dmz/app/secure

- [ ] 3.1 Extend randomization to `dmz`/`app`/`secure`, driven by the firewall module's provided-networks config

## 4. Verify

- [ ] 4.1 Run the e2e suite on a green honest-harness baseline; confirm a randomized run passes
- [ ] 4.2 Confirm the logged base makes a failing run reproducible
