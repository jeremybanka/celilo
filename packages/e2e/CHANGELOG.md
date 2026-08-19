# @celilo/e2e

## 0.17.0

### Minor Changes

- 85a44f7: `socksProxy()` / `browser()` accept a `nameserver`, overriding the vantage's baked
  resolver.

  The proxy is what resolves names for a SOCKS5 client — chromium hands it a
  hostname and never resolves it itself — so a test driving a browser at a name
  only the fleet's own resolver knows, which is every name on a private ingress,
  had no way to make that name mean anything. The rig's baked stub answers a fixed
  split-horizon table; a real device on the internal zone is handed the fleet's
  resolver. Passing the deployed resolver's DNS-ingress address models that, so
  the browser's DNS is the fleet's DNS rather than a pin.

  The proxy container's identity now includes the resolver, so two calls differing
  only in `nameserver` no longer silently share one container.

### Patch Changes

- Updated dependencies [85a44f7]
  - @celilo/terraform-fake@0.3.1

## 0.16.1

### Patch Changes

- fd53579: Fix `respondWith()`'s responder-replacement kill, which matched nothing.

  It ran `pkill -f "celilo events respond"`, but inside the e2e management image
  `celilo` is a dev-mode shim that execs `bun run .../index.ts events respond ...`,
  so the literal word never appears contiguous with `events respond` in the running
  process's argv. The pattern matched nothing and `|| true` swallowed it, so a
  second `respondWith()` call left the FIRST responder — and its stale values map —
  running alongside the new one instead of replacing it.

  The method documents itself as idempotent ("calling twice replaces the prior
  values map"). It was not.

- Updated dependencies [baf2c70]
- Updated dependencies [df52b5e]
  - @celilo/capabilities@2.0.0

## 0.16.0

### Minor Changes

- 02820b2: `execOnModuleHost` — reach a module's host without knowing how it came to exist.

  `net.exec('caddy', …)` does not name a host; it names a COMPOSE SERVICE, which
  exists only because the topology declared a machine. Place the same module on a
  container service and celilo provisions the host itself: no compose service by
  that name, and the call fails in a way that reads as the module breaking.

  That coupling is the one thing standing between the suite and the conversions in
  celilo#815 — every candidate suite execs on its module's host by
  compose-service name. `execOnModuleHost` asks celilo where the module landed and
  reaches it accordingly: compose exec for a declared machine, plain `docker exec`
  for a provisioned guest, which is a real container the compose project knows
  nothing about.

  `moduleHost(id)` exposes the same resolution when a test needs the hostname or
  vmid rather than a command. It throws when the module is not deployed, because
  "not deployed" and "could not read the placement" want different reactions and
  should not both arrive as an empty string.

- cc4993d: `registerControlPlane()`, and the first suite converted to the container path.

  Any suite running celilo-mgr on `secure-mgmt` AND deploying a firewall needs the
  control plane registered first — which is every container-service conversion,
  because the Proxmox simulator lives on `secure-mgmt`. The firewall's trusted
  sources are DERIVED from where celilo-mgmt is deployed, and `secure-mgmt` is
  deliberately not a tier in the rule matrix: it reaches every tier by trust.

  The helper also absorbs something no suite should have to know. `ensureFleetKey`
  mints a new `celilo-fleet` key when none exists and the deploy points
  `ssh.public_key` at it — correct in a real fleet, unsurvivable in the rig, where
  every target container trusts the HARNESS key baked into authorized_keys at boot.
  celilo ends up holding a key nothing accepts, and the next `machine add` fails
  with "no matching private key was found in ~/.ssh/", which reads as a missing
  fixture and is actually a rotated key. Since `ensureFleetKey` is idempotent, the
  helper seeds the state dir with the harness pair first, so the deploy runs its
  real path and arrives at the key the fleet already trusts.

  `website-deploy-simple` is converted as the worked example: caddy's host is no
  longer declared, IPAM allocates its address, and the simulator provisions the box
  the site is served from.

### Patch Changes

- 8761b60: Convert `celilo-apt-deploy` to the container path — in two zones.

  The container path was proven in `app` only, single-host, so zone-specific
  breakage in gateways, VLAN tags or IPAM ranges was invisible. This suite
  provisions in dmz AND app in one run: caddy at vmid 200 in dmz, celilo-apt-repo
  at vmid 201 in app, each addressed by IPAM.

  Six `exec('<compose-service>', …)` calls become `execOnModuleHost('<module>', …)`,
  which is what makes a suite indifferent to how its hosts came to exist. No
  literal address remains.

- Updated dependencies [682b18e]
  - @celilo/capabilities@1.5.0

## 0.15.0

### Minor Changes

- 17bab4f: The rig can deploy a module through a container service.

  All 44 e2e suites placed modules on the machine pool, so the entire Proxmox path
  — IPAM allocation, the deployed-system record, the infrastructure-variable
  resolver, the DNS-ingress reservation — had never been executed by a test. It is
  now, end to end: a module deploys onto a container the simulator provisions, at
  the address IPAM allocated, and Ansible configures a genuinely reachable host.

  Two harness changes were required, both because the machine-pool path never
  needs them: the management image now carries terraform plus an OFFLINE provider
  mirror (a real `terraform init` would reach registry.terraform.io, which does
  not resolve inside a simulated internet), and its celilo data dir is mounted
  `exec` (compose's default tmpfs options are noexec, and terraform executes the
  provider plugin it unpacks there).

### Patch Changes

- f9f96b2: Cover `terraform destroy` — the container must actually stop existing.

  `module remove` on the machine pool tears down no infrastructure, because the
  deploy never created any, so the destroy path had no coverage anywhere. The
  container-service suite now removes the module it deployed and asserts the
  container is gone, asking the simulator (which holds the Docker socket, and
  created it in the first place) rather than the host.

  Proven to fail: with `destroyGuest` neutered so destroy reports success and
  leaks the container, the suite goes red naming the surviving container.

- 17bab4f: Static gate: every Terraform variable a module references must be declared.

  Terraform fails the entire plan on an undeclared input, and only when it
  actually runs — which, until the Proxmox simulator existed, nothing did.
  `homebridge` shipped referencing `var.proxmox_api_url` without declaring it, and
  no gate anywhere could see it. This one needs no rig and runs in milliseconds.

- Updated dependencies [4c61166]
- Updated dependencies [1ea31fa]
- Updated dependencies [0c30ec5]
- Updated dependencies [d756b1c]
  - @celilo/capabilities@1.4.0
  - @celilo/terraform-fake@0.3.0

## 0.14.1

### Patch Changes

- Updated dependencies [b299127]
- Updated dependencies [be72866]
- Updated dependencies [04f1265]
  - @celilo/capabilities@1.3.0
  - @celilo/event-bus@0.6.0

## 0.14.0

### Minor Changes

- 9286474: The rig can turn a fake Proxmox LXC into a real, SSH-able container.

  `createDockerProvisioner` is the callback `@celilo/terraform-fake` invokes on
  create and destroy. It runs the SAME `target-machine` image and honours the SAME
  boot contract the machine pool already uses, so a container-service deploy and a
  machine-pool deploy differ only in how the host came to exist — rather than
  being two separately-maintained notions of "a host".

  That reuse is most of the work not done here: `target-setup.service` inside the
  image already installs the fleet key from the mounted `ssh-keys` volume, sets the
  default route from `GATEWAY` and points DNS at the resolver, and readiness is the
  same `systemctl is-active target-setup` the harness already waits on. Zone is
  resolved from the gateway Terraform was given via `ZONE_GATEWAYS`, so it cannot
  drift from the rig's addressing the way a second tag-to-zone table would.

  Every container carries the `celilo-e2e-` prefix and the provisioner refuses to
  act on one that lacks it. Both halves matter: the prefix is what the debris sweep
  finds, and the refusal is the containment that made mounting the host Docker
  socket acceptable in the first place.

  `@celilo/terraform-fake` becomes a dependency, which puts it in the published
  install closure — so `build-infra` now packs it and the registry sim serves it.

- d14bcd3: A test can now drive `service add` headlessly, and ask for the Proxmox simulator.

  Two small things that were missing rather than broken:

  `ResponderValues` gained `interview`. The programmatic responder has answered
  `interview.required.<scope>.<key>` since ISS-0127, but the rig's type never
  exposed it, so no test could use the capability that already existed. That is
  what makes `celilo service add proxmox` — which is entirely bus-interview driven
  — drivable without a TTY, settling an open question (D7) without any change to
  celilo's interview plumbing and without a test-only bypass, which would have
  been a prohibited cheat.

  `network().withProxmoxSim()` turns on the only path in the suite that deploys
  through a `container_service` rather than the machine pool.

- cf74b15: Wire the Proxmox simulator into the rig.

  `Dockerfile.proxmox-sim` is the only place that holds both halves — the fake,
  which knows Proxmox and nothing about this rig, and the provisioner, which knows
  this rig and nothing about Proxmox — and the only place that holds the host
  Docker socket. That is why it is an image here rather than anything the
  published package ships.

  It lives on `secure-mgmt` with celilo-mgr rather than a data-plane tier: Proxmox
  creates the fleet rather than being consumed by it. Its address is derived from
  `zoneIp` and kept out of `SIMULATOR_IPS`, which is the internet-external set the
  drift-check scans.

  The service is emitted from BOTH compose generators via one shared helper, with
  a test over both, because adding it to one is how you get a simulator that works
  in exactly half the suites. Enabling it also brings up the `secure-mgmt` network
  in either generator, since a service on an undeclared network is a compose error
  at `up` rather than a missing feature at deploy.

  Two of the planned tasks turned out to need no code: `cele2e doctor` enumerates
  `docker/Dockerfile.*` and already sees the new image and its base, and CLAUDE.md's
  build-infra trigger list already covers both `docker/` and `simulators/`.

### Patch Changes

- Updated dependencies [391f5bd]
  - @celilo/terraform-fake@0.2.0

## 0.13.1

### Patch Changes

- 963b1d5: e2e: derive the firewall's zone legs from the topology, not a hand-passed list

  `deployFirewall({ zones })` let a test declare which zones the firewall serves
  independently of the legs the topology actually gives it. Every caller passed a
  subset, so `provided_networks` — which is what writes `network.<zone>.subnet` —
  covered fewer zones than the firewall had interfaces on. Two legs therefore had
  no declared subnet, and interface classification correctly refused to converge
  over interfaces celilo could not attribute.

  Both the declared zones and the provided networks now come from
  `firewallZoneLegs(topology)`, so they cannot disagree. `opts.zones` is deleted
  rather than defaulted (Rule 3.9).

  Also adds a gate asserting that a module hook writing its own config through
  `celilo module config set` writes a key its manifest declares.

- 1a7cd16: e2e: a real undeclared network segment, for interface-classification tests

  `attachAlienSegment` / `detachAlienSegment` create an actual docker network
  celilo has no subnet for and plug real containers into it. Classification is
  about what celilo finds on the box, so a dummy link or a stubbed interface table
  would test the fixture rather than the feature — and a live peer on the far side
  is what lets an isolation test assert by reachability instead of by grepping
  `iptables-save`.

  Both verify state rather than exit codes: `docker network connect` exits nonzero
  on a container that already has a default route ("failed to set gateway") while
  attaching the interface perfectly well, and `docker network inspect` lists no
  containers either way. A half-completed attach really does leave an address
  behind with no working wire — the exact state that would make a classification
  test pass for the wrong reason — so the address is checked on the box, and a
  lingering one is removed on detach.

  `deployFirewall` also gains `check: false`, mirroring `celilo()`, so a test can
  assert on what a refusal SAID rather than merely that it threw.

- 4737764: e2e: stop baking `wireguard-tools` into the firewall image

  The wireguard module is responsible for putting its own software on the host.
  Pre-installing it meant the rig proved the tunnel worked on the one kind of host
  that could never exercise that step, and the module's real behaviour — refuse
  and tell the operator to install it by hand — was invisible for as long as the
  suite had existed.

  `wireguard-go` stays. A container cannot load a kernel module, so wg-quick needs
  a userspace implementation to fall back to; that is the simulator standing in for
  hardware it does not have, not a step celilo should be performing.

- Updated dependencies [e95a08b]
- Updated dependencies [d4e6434]
  - @celilo/event-bus@0.5.0
  - @celilo/capabilities@1.2.0

## 0.13.0

### Minor Changes

- 412885c: Make cele2e misuse-resistant: preflight the environment instead of failing later and elsewhere (celilo#704)

  Every foot-gun addressed here shared one shape — the mistake was silent, and the
  failure surfaced later and somewhere unrelated, so each was first diagnosed as a
  product bug. All are mechanically detectable before a run starts.

  - **`cele2e doctor`** — one answer to "is my environment sane?": lock state and
    heartbeat age, the baked management images (present _and_ still running
    `/startup.sh`), base images the next build would have to fetch, `celilo-e2e-*`
    debris, and reclaimable disk. `run` calls it as an implicit preflight and
    refuses before starting a run that cannot succeed.
  - **`cele2e last [--json]`** — `{runId, resultsDir, total, passed, failed,
skipped}`, and every run prints its results directory at start and end.
    Inferring it from `ls -t results | head -1` returns the previous run's numbers
    when a run refuses to start, which reads as a clean pass.
  - **Own-session `kept` locks auto-release.** `run` after `run --keep` from the
    same branch+worktree proceeds with a notice; another session's kept lock still
    exits 3.
  - **Stale-heartbeat holders are flagged `SUSPECT`.** A wedged build keeps a live
    PID, so PID-liveness cannot see it; `status` and `doctor` now print heartbeat
    age and call it out. Surfaced, never auto-reclaimed.
  - **`build-infra` bounds each image build** (15 min) instead of hanging
    indefinitely, and a build failure naming an image reference is explained as a
    missing local image with the `docker pull` remedy rather than as a network
    error.
  - **Staged-suite summaries separate real failures from cascade-skips**
    (`1 failed, 8 skipped (blocked by an earlier stage)`), so one bad fixture line
    no longer reports as N defects.

### Patch Changes

- b9f1be8: Add the shared address classifier: `isPubliclyRoutable`, `parseIpv4` and one
  `subnetContains`. RFC 6598 carrier-grade NAT is no longer treated as publicly
  routable, so an address the caller cannot be reached at can never be selected as
  a firewall's external edge. The two other CIDR containment implementations — the
  backend's `ipInSubnet`, which mishandled `/0`, and the e2e harness's `inCidr` —
  are deleted rather than aliased.
- 6f6ff91: Move the e2e suite onto the topology the fleet actually runs. Sixteen tests
  opted out of the `default` two-hop shape (greenwave owns the WAN, celilo's
  firewall is downstream and delegates exposure upstream) in favour of
  `direct-internet`, none of them stating a reason; two production incidents have
  already come through that gap. They now run `default`, `deployGreenwave()` gives
  them the upstream firewall that shape requires, and
  `tests/topology-path-coverage.test.ts` is a static gate that fails when an
  enumerated topology-specific behaviour loses the coverage that reaches it.
- 9ba8422: `deployFirewall` derives the firewall's declared zone list from the topology it
  actually builds, so `opts.zones` stops doubling as a claim about the box's NICs
  and goes back to meaning only "which zones get `provided_networks`". The compose
  generator and the declaration now share one source of truth, `firewallZoneLegs()`.
- a58cce3: Renumber the simulated public edge (`isp-external`) from `100.100.0.0/24` to
  `203.0.113.0/24` (TEST-NET-3, RFC 5737). The old prefix was carrier-grade NAT
  space (RFC 6598), which forced every classifier in the suite to treat a carrier
  address as publicly routable — the suite depended on the wrong answer, so no
  green run could ever catch a firewall publishing an address it does not own.
  `zone-classifier` now treats RFC 6598 as reserved rather than public.
- 5a25ebb: Point the two tests that need the fleet's WAN address at the box that actually
  holds it. Under the `default` topology greenwave (`fw-isp`) owns the WAN and
  celilo's firewall is downstream with only RFC1918 legs, so looking for a public
  address on `fw-main` finds nothing — which made the wireguard endpoint empty and
  the website suite's WAN-move a silent no-op.
- db2c346: Match the firewall's WAN address in `wireguard-deploy` with `grep -oF` rather
  than an escaped regex. The escaped form had been wrong twice — once by
  hardcoding the pre-renumber prefix, once by over-escaping the replacement — and
  both times it matched nothing, produced an empty endpoint, and surfaced 90
  seconds later as a handshake timeout.
- Updated dependencies [b9f1be8]
- Updated dependencies [eb0dcbd]
  - @celilo/capabilities@1.1.0
  - @celilo/cli-display@0.2.0

## 0.12.0

### Minor Changes

- f5e52ea: An off-fleet vantage point in the e2e rig: a second public resolver and an IP
  echo service.

  The topology could not express the question celilo's `public_dns` check asks.
  `system init` points celilo at comcast-resolver, and celilo refuses to accept a
  resolver it already uses as evidence about the public internet — correctly,
  since a check that used the fleet's own resolver would pass whatever the
  internet sees. So there was no off-fleet resolver to check _from_, and nothing
  to supply the expectation.

  - `public-resolver` (`SIMULATOR_IPS.PUBLIC_RESOLVER`) — the rig's 1.1.1.1, a
    peer of comcast-resolver rather than a replacement. Same image, different
    startup: it sits on `internet-external` with the authoritative servers.
  - `ip-echo` (`SIMULATOR_IPS.IP_ECHO`) — the rig's api.ipify.org. Reports the
    source address a request appears to come from, which for the customer fleet
    is the firewall's external address after SNAT.

  Both are ordinary `internet-external` simulators and are covered by the
  existing `public-sim-routes` recurrence gate — which caught them shipping
  without the ISP-edge return route, the failure that made the new e2e stage pass
  for the wrong reason before it was fixed.

- bed9192: Let the `fw-isp` router simulator impersonate either supported ISP router.

  The simulator now reads a `ROUTER_VENDOR_PREFIX` env var and emits/accepts the
  matching TR-181 vendor extension parameters, so one simulator covers both the
  GreenWave C4000XG (`X_GWS_Via` + the chipset-named `X_LANTIQ_COM_INTERFACE`) and
  the Axon Networks Q1000K (`X_AXON_Via` + `X_AXON_INTERFACE`). Select it from a
  test with the new `NetworkBuilder.axonRouter()`; the default is unchanged, so
  existing suites see the GreenWave spelling exactly as before.

### Patch Changes

- Updated dependencies [f25be78]
  - @celilo/event-bus@0.4.0

## 0.11.3

### Patch Changes

- Updated dependencies [778528e]
  - @celilo/event-bus@0.3.0

## 0.11.2

### Patch Changes

- 11033fe: Add `scripts/consumer-paths-changed.ts`: decides whether a push touches the npm-consumer-smoke consumer path, reading the push payload's `commits[].added/modified/removed`. This replaces `npm-consumer-smoke.yml`'s `on.push.paths` trigger filter, which made a required status check that often posted no status at all. Every uncertainty (truncated commit list, unrecognised payload, non-push event) resolves to "run it".

## 0.11.1

### Patch Changes

- 1347990: Report the FIRST failing test as a suite's failure, not a downstream cascade. In a staged suite every later stage fails on purpose via `requireStage`, so picking the failure by content rather than by order named a skipped stage's symptom as the cause — a stage-0 timeout was reported as "Module 'namecheap' not found" from stage 1.
- 5cf6821: Lint and typecheck every directory that ships code, not just the two apps
  (celilo#582).

  CI's biome and tsc gates named `apps/celilo` and `apps/wellspring` by hand, so
  `packages/*` — the code that runs on the fleet — was never inspected by either.
  This clears the ~290 lint violations and 17 type errors that accumulated there
  and adds a whole-repo gate so the next one fails its own PR.

  Behaviour changes worth naming:

  - `@celilo/capabilities` test files were never typechecked at all (`tsconfig`
    lacked `bun-types`, so every `bun:test` import was an unresolved module). They
    are now.
  - `@celilo/capabilities` `caddyfile.test.ts` matched on `[^]*?` — a negated
    _empty_ character class, which matches anything — now `[\s\S]*?`.
  - `@celilo/event-bus` `subscribe()` throws if the row it just wrote cannot be
    read back, instead of returning a non-null-asserted value.
  - `@celilo/cli`'s module-types generator emits `Record<string, never>` for a
    module with no config surface (`= {}` means "any non-nullish value", the
    opposite), and no longer emits trailing whitespace that made a formatter run
    turn `celilo module types check` red.

  Everything else is formatting and lint-rule compliance.

- Updated dependencies [5cf6821]
- Updated dependencies [f7177a3]
  - @celilo/cli-display@0.1.10
  - @celilo/event-bus@0.2.0

## 0.11.0

### Minor Changes

- 553ded2: Move the simulated network off the real fleet's address space (#539).

  Every simulated PRIVATE zone now lives inside `SIM_PRIVATE_SUPERNET`
  (`10.226.0.0/16`), declared once in `src/types.ts` and derived from there by the
  compose generator, the zone classifier and the harness's `system init`:

  | zone        | was            | now             |
  | ----------- | -------------- | --------------- |
  | internal    | 192.168.0.0/24 | 10.226.1.0/24   |
  | dmz         | 10.0.10.0/24   | 10.226.10.0/24  |
  | app         | 10.0.20.0/24   | 10.226.20.0/24  |
  | secure      | 10.0.30.0/24   | 10.226.30.0/24  |
  | secure-mgmt | 10.0.120.0/24  | 10.226.120.0/24 |

  Host octets are unchanged, so `caddy` is still `…10.10`. The public side
  (`isp-external`, `internet-external`) is untouched.

  **Breaking for consumers**: any test that places a machine at a literal old
  address (`.dmz({ caddy: '10.0.10.10' })`) must be renumbered — prefer
  `zoneIp('dmz', 10)`, newly exported alongside `SIM_PRIVATE_SUPERNET`.

  Why: the sim's zones used to be byte-identical to a production celilo fleet's,
  so a leaked stack on celilo's own forgejo-builder (which lives in the real dmz)
  claimed the builder's own /24 and blackholed every containerized CI job's route
  to the forge. Teardown cannot prevent that — a SIGKILL runs no handler — so the
  addresses moved instead. The better reason: nothing may be magic about the octets
  production happens to use.

  Also fixes a real bug the renumber exposed: fw-main's "don't NAT between
  segmented zones" rule was written as `-s 10.0.0.0/8 -d 10.0.0.0/8`, which only
  meant "protected↔protected" because `internal` happened to be numbered out of
  192.168/16. It now takes the zone list explicitly (`PROTECTED_SUBNETS`).

  `src/address-plan.test.ts` is the recurrence gate.

### Patch Changes

- 9803d80: Take the real internet off the e2e target-machine readiness path. `target-setup`
  no longer pre-warms the apt cache at boot — the indexes are baked into the target
  images instead — so a machine reports ready in ~100ms regardless of whether an
  external package host is reachable. Previously the pre-warm's `apt-get update`
  blackholed against `dl.cloudsmith.io` whenever it ran before the sim's firewall
  installed its NAT, eating 64s of a 60s budget and surfacing as
  "Timeout waiting for &lt;machine&gt; target-setup" (#560).

## 0.10.4

### Patch Changes

- 8b15983: cele2e teardown now removes its volumes, not just containers and networks.

  Nothing removed them by name; the only thing that would have was
  `docker compose down --volumes`, the same best-effort call that silently does
  nothing without a resolvable compose file. 58 leaked `celilo-e2e-<ts>_ssh-keys`
  volumes were found on the builder, the oldest months old. The start-of-run
  crash-recovery sweep now reuses the same by-name teardown so the two paths
  cannot drift apart, and sweeps volumes by prefix as well — a volume can outlive
  every container and network of its project, which is how the pile formed.

- Updated dependencies [c8142dc]
  - @celilo/event-bus@0.1.10

## 0.10.3

### Patch Changes

- fd88901: Make failure-path teardown actually remove the per-test project.

  The previous fix wired teardown to `exit` so it fires when a run fails, which
  was necessary but not sufficient: the command it ran was `docker compose -p
<project> down` with no `-f` and no cwd. Compose resolves the project from a
  compose file in the current directory, an exit handler has no reliable cwd, so
  it exited "no configuration file provided", the surrounding `catch {}` swallowed
  it, and nothing was removed. The handler fired and tore down nothing.

  Teardown now removes containers and networks by project name, which needs no
  compose file and no working directory. Compose is still attempted first (it
  also drops volumes and orphans) but is treated as best-effort. Per-test projects
  are `celilo-e2e-<timestamp>` and the shared project is `celilo-e2e-shared`, so a
  name filter for one can never match the other.

- 3f40608: The signal-cli simulator rejected the linked account as an unregistered
  recipient. Note-to-self is a first-class Signal feature and the default
  single-operator setup — the route points at the very number the transport is a
  secondary device of — so no real daemon refuses it. The fake did, which made
  the note-to-self acknowledgement path untestable end to end: the page could not
  be sent, so no token ever existed to reply with.
