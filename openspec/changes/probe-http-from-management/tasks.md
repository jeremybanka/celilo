## 1. Prove the defect (Rule 7.6)

- [ ] 1.1 Write the failing-first test: a mock runner answering the curl command with
      `curl: command not found`, asserting the result is distinguishable from a
      service that is genuinely down. Run it against unmodified `probe()` and
      **watch it fail**; record the output for the PR.

## 2. The primitive

- [ ] 2.1 Add `HttpProbe`, `HttpProbeResult`, and `probeHttp()` to
      `packages/capabilities/src/remote.ts` (D1-D5): URL built from
      `target.ipv4_address`, `redirect: 'manual'`, `AbortSignal.timeout`,
      typed `failure`.
- [ ] 2.2 Delete `kind: 'http'` from `ProbeCheck` and its `case 'http'` arm. No
      alias, no shim (Rule 3.9). Let `bun run check:typecheck` enumerate the
      call sites.
- [ ] 2.3 Update the stale doc comments: `probe()`'s "curl runs *on* the box",
      and `waitFor`'s HTTP-kind example at ~line 191 (Rule 1.5).
- [ ] 2.4 Export `probeHttp` / `HttpProbe` / `HttpProbeResult` from `index.ts`.

## 3. Primitive tests

- [ ] 3.1 Rewrite `remote.test.ts`'s three HTTP cases against `createMockFetcher`.
- [ ] 3.2 Add: URL construction (target ip + port + path), `Host` header, status
      list, `failure: 'status'`, `failure: 'unreachable'`, 308 not followed.

## 4. Migrate the six call sites

- [ ] 4.1 `modules/forgejo/scripts/health-check.ts` and `restore.ts`.
- [ ] 4.2 `modules/npm-cache-node/scripts/health-check.ts`.
- [ ] 4.3 `modules/caddy/scripts/health-check.ts` — port 80 becomes explicit.
- [ ] 4.4 `modules/authentik/scripts/health-check.ts` — reuse the `fetchImpl` it
      already injects.
- [ ] 4.5 `modules/wireguard-manager/scripts/setup.ts` — the probe call and its
      `fetchImpl` wiring, nothing else (rollout in flight).
- [ ] 4.6 Update each affected module's hook unit tests to inject a mock fetcher.

## 5. Ship

- [ ] 5.1 Changeset: `@celilo/capabilities`, minor.
- [ ] 5.2 Bump `manifest.yml#version` (patch) for the five migrated modules.
- [ ] 5.3 All three repo-root gates green: `bunx biome check .`,
      `bun run check:typecheck`, `bun run check:modules`.
- [ ] 5.4 PR body states the delivery chain: publish `@celilo/capabilities`,
      then **republish all five modules** (they run their bundled copy,
      celilo#173), then redeploy.
