## 1. Route natIp into internal DNS

- [ ] 1.1 In `modules/caddy/scripts/setup-network.ts`, pass `firewallResult.natIp` (not the container IP) to `dns_internal.registerRecord()` for the service name
- [ ] 1.2 After the firewall result, persist `natIp` to caddy module config as derived `nat_ip`

## 2. Cover the add_route path

- [ ] 2.1 Locate caddy's `public_web` `add_route` handler
- [ ] 2.2 Read `config.nat_ip` and pass it to `dns_internal.registerRecord()` for each added route

## 3. Verify

- [ ] 3.1 `bun test && bun run test:integration`
- [ ] 3.2 From an `internal`-zone system: `dig www.<domain> @<resolver>` returns the `natIp`, not the container IP
- [ ] 3.3 `curl -I https://www.<domain>` and `https://auth.<domain>` still succeed end-to-end
