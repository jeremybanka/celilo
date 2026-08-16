/**
 * E2E test: celilo-apt-repo deploys an apt repository, accepts a .deb
 * via the apt_publish endpoint, and a fresh sim node can `apt install
 * celilo` from it end-to-end.
 *
 * This is the openspec/specs/apt-package-install/spec.md Phase 4 test, which is also
 * openspec/specs/management-server-backup/spec.md's P5 prerequisite.
 *
 * Topology: default — greenwave owns the WAN, fw-main is downstream with only
 * RFC1918 legs and delegates exposure upstream. The production shape.
 *   fw-main      10.226.1.254   iptables NAT + external routing
 *   caddy        dmz  — TLS terminator + reverse proxy      PROVISIONED
 *   apt-repo     app  — reprepro + apt-publish Bun server   PROVISIONED
 *
 * **Neither host is declared here; celilo creates both.** This suite runs on the
 * CONTAINER-SERVICE path (celilo#815), and it is the one that proves the path in
 * TWO zones at once — dmz and app — where a single-zone suite cannot see
 * zone-specific breakage in gateways, VLAN tags or IPAM ranges. No machine is
 * added, and the absence of one is what selects the container path.
 *
 * The "fresh Ubuntu install client" is fw-ext (the firewall's external-
 * side container, Ubuntu 22.04 with apt). Using fw-ext sidesteps
 * hairpin NAT: an internal sim node trying to reach apt.<domain>
 * resolves to the firewall's external IP, which doesn't loop back
 * without dns_internal split-horizon DNS or a dedicated internal
 * hostname (the npm-cache-node pattern). Both are real production
 * requirements but out of scope for this Phase 4 test, which validates
 * the apt-repo and apt-install path itself.
 *
 * Dependency order: namecheap → iptables → caddy → celilo-apt-repo.
 *
 * Stages:
 *   1. Deploy all modules; apt-publish service is up inside the LXC.
 *   2. DNS for apt.<domain> resolves; Caddy obtains TLS cert from Pebble.
 *   3. /gpg endpoint serves a valid PGP armor block.
 *   4. POST a real celilo .deb (from infra/dist/) to /-/publish with the
 *      upload_token; verify reprepro processes it and the pool/ + dists/
 *      sub-trees materialize.
 *   5. From fw-ext: add the celilo apt repo, run `apt update`,
 *      verify celilo is visible in the package index.
 *   6. `apt install celilo` on fw-ext; celilo --version returns 0.3.30.
 *
 * Prerequisites (operator runs before firing this test):
 *   - `bun run build:deb` from repo root (produces infra/dist/celilo_*.deb)
 *   - `cele2e build-infra` (whenever celilo-apt-repo's Ansible / files /
 *     manifest / on_install hook changes, OR the wrapper deb itself)
 *
 * What this test does NOT cover (yet):
 *   - The build-bus webhook flow from forgejo CI (Phase 5 work).
 *   - The mgmt-side capability consumption (celilo-mgmt's
 *     on_apt_publish_webhook.ts hook) — that lands with Phase 5 too.
 */

import { afterAll, describe, expect, test } from 'bun:test';
import { execSync } from 'node:child_process';
import { join } from 'node:path';
import {
  PROXMOX_SIM_IP,
  ZONE_GATEWAYS,
  ZONE_SUBNETS,
  assertFrontedServicePositives,
  network,
  progress,
} from '@celilo/e2e';
import type { NetworkHandle } from '@celilo/e2e/types';

const MODULE_DIR = join(import.meta.dir, '..');
const REPO_ROOT = join(MODULE_DIR, '..', '..');
const DOMAIN = 'iamtheinternet.org';
const APT_HOSTNAME = `apt.${DOMAIN}`;
const UPLOAD_TOKEN = 'test-upload-token-celilo-apt-e2e';
const PEBBLE_CERT = '/usr/local/share/ca-certificates/pebble-acme-root.crt';
/** The zones this suite provisions into — the point of the suite is that it is more than one. */
const ZONES = ['dmz', 'app'] as const;
/** Credentials are flag/env only by design; the fake reports whoever the token claims to be. */
const TOKEN_ID = 'celilo@pve!e2e';
const TOKEN_SECRET = '00000000-0000-0000-0000-000000000000';

// Pick the .deb matching THIS host's arch. The build can emit BOTH amd64 and
// arm64 into dist/; the target (fw-ext) installs for its own arch with an
// `arch=<host>` apt source, so uploading the wrong-arch deb makes celilo
// invisible to apt — that's what failed celilo-apt-deploy (an arm64 deb picked
// on an amd64 builder → apt-cache empty → empty `celilo --version`). Try the
// host arch first, the other only as a fallback.
function findCeliloDeb(): { path: string; filename: string; version: string } {
  const distDir = join(REPO_ROOT, 'dist');
  // Host arch from process.arch (portable) — not `dpkg --print-architecture`,
  // which doesn't exist on a macOS host. Map Node's arch to the Debian name.
  const hostArch = process.arch === 'arm64' ? 'arm64' : 'amd64';
  for (const arch of hostArch === 'arm64' ? ['arm64', 'amd64'] : ['amd64', 'arm64']) {
    // Glob the most recent matching version. We don't pin the version
    // here so this test stays valid across @celilo/cli bumps.
    const out = execSync(`ls -t ${distDir}/celilo_*_${arch}.deb 2>/dev/null || true`, {
      encoding: 'utf-8',
    }).trim();
    if (out) {
      const path = out.split('\n')[0];
      const filename = path.slice(path.lastIndexOf('/') + 1);
      const version = filename.replace(/^celilo_/, '').replace(/_[a-z0-9]+\.deb$/, '');
      return { path, filename, version };
    }
  }
  throw new Error(
    `No celilo_*.deb found in ${distDir}. Run 'bun run build:deb' from repo root first.`,
  );
}

describe('celilo-apt-repo deploy', () => {
  let net: NetworkHandle;
  let stageError: string | null = null;
  let deb: ReturnType<typeof findCeliloDeb>;

  function requireStage(_label: string) {
    if (stageError) throw new Error(`Skipped — prior stage failed (${stageError})`);
  }

  afterAll(async () => {
    await net?.stop();
  });

  // ── Stage 1: deploy ──────────────────────────────────────────────────────

  test('stage 1: publish module, stand up infra, deploy celilo-apt-repo', async () => {
    try {
      // Validate the .deb exists before we burn 3+ minutes on infra.
      deb = findCeliloDeb();

      net = await network()
        .topology('default')
        .managementZone('secure-mgmt')
        .withProxmoxSim()
        .observe('publicInternet')
        .start();

      progress('publishing celilo-apt-repo to e2e registry', 'module published');
      await net.publishModule(MODULE_DIR);

      // Honest model: the firewall provides the dmz + app zones before any
      // service is placed in them.
      progress('deploying firewall (provides dmz, app)', 'firewall deployed');
      // Before the firewall: its trusted sources are derived from where
      // celilo-mgmt is deployed, and celilo-mgr is on `secure-mgmt` here because
      // that is where the simulator lives.
      progress('registering the control plane', 'control plane registered');
      await net.registerControlPlane();

      await net.deployFirewall();

      // The UPSTREAM firewall. On the `default` topology fw-main holds only RFC1918
      // legs and owns no external edge, so `exposeService` delegates the public half
      // to greenwave — the box that actually knows the fleet's address.
      await net.deployGreenwave();

      progress('adding machines', 'machines added');
      // No machines. Placement prefers a container service, so each module's
      // declared zone decides where celilo provisions its host.
      progress('staging interview answers', 'responder attached');
      await net.respondWith({
        interview: {
          'service-add:proxmox.name': 'Proxmox E2E',
          // BOTH zones: caddy lands in dmz, celilo-apt-repo in app.
          'service-add:proxmox.zones': ZONES,
          'service-add:proxmox.ip_address': PROXMOX_SIM_IP,
          'service-add:proxmox.port': '8006',
          'service-add:proxmox.default_target_node': 'pve1',
          'service-add:proxmox.storage': 'local-lvm',
          'service-add:proxmox.lxc_template': 'ubuntu-22.04-standard_22.04-1_amd64.tar.zst',
          'service-add:proxmox.vm_template_build': false,
          'service-add:proxmox.vm_template_manual': '',
        },
      });

      progress('adding the proxmox container service', 'service added');
      await net.celilo(
        `service add proxmox --api-token-id '${TOKEN_ID}' --api-token-secret '${TOKEN_SECRET}'`,
        120_000,
      );

      progress('configuring the zone networks', 'zones configured');
      await net.celilo('system config set network.bridge vmbr0', 60_000);
      for (const zone of ZONES) {
        const subnet = ZONE_SUBNETS[zone];
        await net.celilo(`system config set network.${zone}.subnet "${subnet}"`, 60_000);
        await net.celilo(
          `system config set network.${zone}.gateway "${ZONE_GATEWAYS[zone]}"`,
          60_000,
        );
        await net.celilo(`system config set network.${zone}.vlan ${subnet.split('.')[2]}`, 60_000);
      }

      progress('importing modules', 'modules imported');
      await net.celilo('module import namecheap');
      await net.celilo('module import caddy');
      await net.celilo('module import celilo-apt-repo');

      progress('configuring modules', 'modules configured');
      await net.celilo(
        `module secret set namecheap ddns_passwords '${JSON.stringify({ [DOMAIN]: 'test123' })}'`,
      );
      await net.celilo('module config set caddy hostname www');
      await net.celilo(
        `module config set caddy hostnames '["www.${DOMAIN}","${DOMAIN}","${APT_HOSTNAME}"]'`,
      );
      await net.celilo(`module config set caddy acme_email admin@${DOMAIN}`);
      await net.configureAcme();

      // celilo-apt-repo configuration.
      await net.celilo(`module config set celilo-apt-repo hostname ${APT_HOSTNAME}`);

      // gpg_private_key is AUTO-GENERATED by celilo during deploy
      // (manifest `generate: {method: gpg}`) — the operator never supplies a
      // signing key, because it's infrastructure the system mints, not
      // something a human could know (ISS-0023). This test deliberately does
      // NOT set it: a successful deploy + a valid /gpg armor block below proves
      // the auto-gen path end to end.
      //
      // upload_token we set to a known value so the upload assertion can POST
      // with it (a deploy-time auto-generated token isn't readable back out);
      // its random auto-gen is covered by a unit test.
      await net.celilo(`module secret set celilo-apt-repo upload_token ${UPLOAD_TOKEN}`);

      progress('deploying namecheap', 'namecheap deployed');
      await net.celilo('module deploy namecheap');

      progress('deploying caddy', 'caddy deployed');
      await net.celilo('module deploy caddy', 180_000);

      // Start the event-bus dispatcher (ISS-0035). register_route now emits
      // `public_web.routes_changed` asynchronously; the apt-repo deploy below
      // relies on caddy's reconcile_routes subscription delivering it to render
      // the apt reverse_proxy block. Production runs this as a systemd unit; the
      // e2e mgmt box has no systemd, so run it detached (mirrors
      // technitium-pipeline.test.ts). Must start AFTER caddy deploys (so caddy's
      // subscription is registered) and BEFORE apt-repo registers its route.
      progress('starting event dispatcher', 'dispatcher running');
      await net.exec(
        'management',
        'nohup celilo events run --poll-ms 500 --concurrency 4 > /tmp/cele2e-dispatcher.log 2>&1 < /dev/null & disown',
      );
      await new Promise((r) => setTimeout(r, 1000));

      progress('deploying celilo-apt-repo', 'celilo-apt-repo deployed');
      await net.celilo('module deploy celilo-apt-repo', 240_000);

      progress('verifying apt-publish systemd unit is active', 'unit active');
      const unit = await net.execOnModuleHost(
        'celilo-apt-repo',
        'systemctl is-active apt-publish.service',
      );
      expect(unit.stdout.trim()).toBe('active');

      progress.done('all modules deployed');
    } catch (err) {
      stageError = err instanceof Error ? err.message : String(err);
      throw err;
    }
  }, 300_000);

  // ── Stage 2: DNS + TLS ───────────────────────────────────────────────────

  test('stage 2: DNS for apt.<domain> resolves; Caddy obtains TLS cert', async () => {
    requireStage('deploy');

    progress(`verifying DNS for ${APT_HOSTNAME}`, 'DNS resolves');
    await net.waitFor(
      async () => {
        const ip = await net.dig(APT_HOSTNAME);
        return ip.length > 0;
      },
      30_000,
      `DNS resolution for ${APT_HOSTNAME}`,
    );

    progress(`verifying ACME certificate for ${APT_HOSTNAME}`, 'cert issued');
    await net.waitFor(
      async () => {
        // Pebble issues per-hostname certs; Caddy stores them under
        // its data dir. Use a glob so we don't care about Caddy's
        // internal layout shifts.
        const r = await net.execOnModuleHost(
          'caddy',
          `find /var/lib/caddy -path '*${APT_HOSTNAME}*' -name '*.crt' 2>/dev/null`,
        );
        return r.stdout.trim().length > 0;
      },
      90_000,
      `ACME cert issuance for ${APT_HOSTNAME}`,
    );

    progress.done('DNS + TLS verified');
  }, 150_000);

  // ── Stage 3: GPG endpoint ────────────────────────────────────────────────

  test('stage 3: /gpg endpoint serves a PGP public key block', async () => {
    requireStage('deploy');

    // register_route is async now (ISS-0035): apt's reverse_proxy block reaches
    // caddy when the dispatcher delivers public_web.routes_changed ->
    // reconcile_routes. Poll until that reconcile lands rather than one-shot.
    await net.waitFor(
      async () => {
        const probe = await net.exec(
          'fw-ext',
          `curl -sf --max-time 10 --cacert ${PEBBLE_CERT} https://${APT_HOSTNAME}/gpg`,
        );
        return (
          probe.exitCode === 0 && probe.stdout.includes('-----BEGIN PGP PUBLIC KEY BLOCK-----')
        );
      },
      45_000,
      `${APT_HOSTNAME}/gpg serving the PGP block (post route reconcile)`,
    );

    const r = await net.exec(
      'fw-ext',
      `curl -sf --max-time 10 --cacert ${PEBBLE_CERT} https://${APT_HOSTNAME}/gpg`,
    );
    expect(r.exitCode).toBe(0);
    expect(r.stdout).toContain('-----BEGIN PGP PUBLIC KEY BLOCK-----');
    expect(r.stdout).toContain('-----END PGP PUBLIC KEY BLOCK-----');

    // Positive vantage assertion (ISS-0117): from the public internet, the apt hostname
    // resolves to a public IP and serves valid HTTPS at /gpg.
    progress('asserting public vantage', 'public vantage asserted');
    await assertFrontedServicePositives(net, { fqdn: APT_HOSTNAME, path: '/gpg' });

    progress.done('/gpg endpoint serves expected armor block');
  }, 90_000);

  // ── Stage 4: upload .deb via apt_publish endpoint ────────────────────────

  test('stage 4: POST .deb to /-/publish; reprepro processes it', async () => {
    requireStage('deploy');

    // Get the host .deb into the management container so we can
    // curl it from inside the sim. docker cp is the simplest path;
    // @celilo/e2e doesn't have a host→container copy helper today.
    // (See forgejo-deploy.test.ts stage 6b for a base64-via-net.exec
    // workaround used when a peer→peer transfer was needed; the
    // host→container case here is cleaner with docker cp.)
    const mgmtContainer = execSync(
      'docker ps --filter "name=management" --format "{{.Names}}" | head -1',
      { encoding: 'utf-8' },
    ).trim();
    if (!mgmtContainer) {
      throw new Error('Could not locate management container for docker cp');
    }
    execSync(`docker cp ${deb.path} ${mgmtContainer}:/tmp/${deb.filename}`, {
      stdio: 'pipe',
    });

    progress('uploading .deb via apt_publish endpoint', 'upload accepted');
    const upload = await net.exec(
      'management',
      `curl -sf --max-time 30 --cacert ${PEBBLE_CERT} ` +
        `-X POST https://${APT_HOSTNAME}/-/publish ` +
        `-H "Authorization: Bearer ${UPLOAD_TOKEN}" ` +
        `-H "X-Filename: ${deb.filename}" ` +
        `--data-binary @/tmp/${deb.filename}`,
    );
    expect(upload.exitCode).toBe(0);
    expect(upload.stdout).toContain(deb.filename);

    progress('verifying reprepro populated pool/', 'pool populated');
    await net.waitFor(
      async () => {
        const r = await net.execOnModuleHost(
          'celilo-apt-repo',
          `find /var/celilo-apt-repo/pool -name '${deb.filename}' 2>/dev/null`,
        );
        return r.stdout.trim().length > 0;
      },
      20_000,
      'reprepro pool/ population',
    );

    progress('verifying dists/stable index references the new package', 'index updated');
    const packages = await net.execOnModuleHost(
      'celilo-apt-repo',
      `cat /var/celilo-apt-repo/dists/stable/main/binary-*/Packages 2>/dev/null | grep -c 'Package: celilo' || true`,
    );
    expect(Number.parseInt(packages.stdout.trim(), 10)).toBeGreaterThan(0);

    progress.done(`.deb (${deb.filename}) accepted and indexed`);
  }, 120_000);

  // ── Stage 5: apt update sees celilo ──────────────────────────────────────

  test('stage 5: fw-ext adds the repo and `apt update` makes celilo visible', async () => {
    requireStage('deploy');

    progress('configuring fw-ext to trust the celilo apt repo', 'repo trusted');

    // Pebble's CA isn't in Ubuntu's default trust store, so the
    // fw-ext needs it before HTTPS to apt.<domain> works.
    await net.exec(
      'fw-ext',
      'apt-get update -qq && apt-get install -y -qq curl ca-certificates gnupg >/dev/null',
    );
    const pebbleCertB64 = await net.execOnModuleHost('caddy', `base64 -w 0 < ${PEBBLE_CERT}`);
    expect(pebbleCertB64.exitCode).toBe(0);
    await net.exec(
      'fw-ext',
      `echo ${pebbleCertB64.stdout.trim()} | base64 -d > /usr/local/share/ca-certificates/pebble.crt && update-ca-certificates`,
    );

    // Query arch separately — embedding $(dpkg --print-architecture)
    // in a single net.exec would get pre-expanded by the host shell
    // (CLAUDE.md "Exhaust the live system first" rule #2). With it
    // empty, apt rejects the sources.list line as malformed.
    const archResult = await net.exec('fw-ext', 'dpkg --print-architecture');
    expect(archResult.exitCode).toBe(0);
    const arch = archResult.stdout.trim();

    // Add the celilo apt repo: fetch the GPG public key + write the
    // sources.list entry.
    await net.exec(
      'fw-ext',
      `install -dm 755 /etc/apt/keyrings && curl -fsSL https://${APT_HOSTNAME}/gpg | gpg --dearmor -o /etc/apt/keyrings/celilo.gpg && echo "deb [signed-by=/etc/apt/keyrings/celilo.gpg arch=${arch}] https://${APT_HOSTNAME} stable main" > /etc/apt/sources.list.d/celilo.list`,
    );

    progress('running apt update', 'apt update succeeded');
    const update = await net.exec('fw-ext', 'apt-get update');
    expect(update.exitCode).toBe(0);

    progress('verifying celilo is in apt-cache', 'celilo visible');
    const search = await net.exec('fw-ext', 'apt-cache policy celilo');
    expect(search.stdout).toContain(deb.version);

    progress.done('celilo visible in fw-ext package index');
  }, 120_000);

  // ── Stage 6: apt install celilo end-to-end ───────────────────────────────

  test('stage 6: apt install celilo; celilo --version returns the deb version', async () => {
    requireStage('deploy');

    progress('adding mise apt repo on fw-ext', 'mise repo added');
    // mise is a hard dep of celilo — fw-ext needs mise's repo too.
    // arch was resolved in stage 5; reuse via a fresh query (each
    // stage runs in isolation).
    const archResult = await net.exec('fw-ext', 'dpkg --print-architecture');
    expect(archResult.exitCode).toBe(0);
    const arch = archResult.stdout.trim();
    await net.exec(
      'fw-ext',
      `install -dm 755 /etc/apt/keyrings && curl -fsSL https://mise.jdx.dev/gpg-key.pub | gpg --dearmor -o /etc/apt/keyrings/mise.gpg && echo "deb [signed-by=/etc/apt/keyrings/mise.gpg arch=${arch}] https://mise.jdx.dev/deb stable main" > /etc/apt/sources.list.d/mise.list && apt-get update -qq`,
    );

    progress('apt install celilo (slow — pulls @celilo/cli during postinst)', 'celilo installed');
    const install = await net.exec(
      'fw-ext',
      'DEBIAN_FRONTEND=noninteractive apt-get install -y celilo',
      240_000,
    );
    expect(install.exitCode).toBe(0);

    progress('running celilo --version', 'version reported');
    const version = await net.exec('fw-ext', 'celilo --version');
    expect(version.exitCode).toBe(0);
    expect(version.stdout).toContain(deb.version);

    progress.done(`celilo ${deb.version} installed from apt repo end-to-end`);
  }, 300_000);

  // ── Stage 7: redeploying caddy must not clobber registered routes ────────
  //
  // ISS-0032 recurrence gate. The apt route lives in `web_routes` (registered
  // by celilo-apt-repo's on_install). A `module deploy caddy` re-runs
  // setup-network, which must regenerate the Caddyfile from `web_routes` — NOT
  // from the denormalized `caddy.hostnames` list. Pre-fix, setup-network calls
  // `generateCaddyfile([], { hostnames })` with ZERO routes, so every hostname
  // renders the placeholder block (`respond "Caddy reverse proxy is running"`)
  // and the redeploy turns every proxied app into the placeholder — a full
  // outage. This stage redeploys caddy and proves the apt route survives.

  test('stage 7: redeploying caddy preserves the registered apt route (ISS-0032)', async () => {
    requireStage('deploy');

    progress('redeploying caddy', 'caddy redeployed');
    await net.celilo('module deploy caddy', 180_000);

    // Structural check: a route-bearing Caddyfile has reverse_proxy directives.
    // Pre-fix the redeploy produces placeholder-only blocks (zero reverse_proxy).
    progress('verifying caddy still proxies registered routes', 'routes preserved');
    const caddyfile = await net.execOnModuleHost('caddy', 'cat /etc/caddy/Caddyfile');
    expect(caddyfile.stdout).toContain('reverse_proxy');

    // End-to-end proof: apt.<domain>/gpg must still serve the PGP block through
    // caddy's reverse_proxy. Pre-fix it returns the placeholder string instead.
    const gpg = await net.exec(
      'fw-ext',
      `curl -sf --max-time 10 --cacert ${PEBBLE_CERT} https://${APT_HOSTNAME}/gpg`,
    );
    expect(gpg.exitCode).toBe(0);
    expect(gpg.stdout).toContain('-----BEGIN PGP PUBLIC KEY BLOCK-----');

    progress.done('caddy redeploy preserved the apt route');
  }, 240_000);
});
