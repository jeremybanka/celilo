// cele2e-ci-unsafe: fails solo — "database is locked" during generate (+ caddy ACME)
// — see ISS-0164. Quarantined from `--ci-safe` (the nightly); still runs under
// `--complete` / explicit pattern. Remove this line once ISS-0164 is fixed.
/**
 * E2E test: npm-cache-node deploys and serves as a pass-through cache.
 *
 * Phase 1 scope per openspec/changes/private-npm-registry/proposal.md testing strategy. Covers
 * the foundational read-cache stages (1, 3-6 from the doc — stage
 * 2 in the doc is the `npm_registry` capability check, which lands
 * in Phase 4 and is skipped here). All `bun add` ops happen from
 * `management` which has bun baked into its image. The
 * external-vs-internal-vantage distinction (forgejo's fw-ext
 * gymnastics) doesn't add coverage in Phase 1 — the cache's
 * behavior is identical either way; only the network path differs.
 *
 *   1. Prerequisites — deploy namecheap → iptables → caddy →
 *      knot-unbound-internal → npm-cache-node.
 *   2. Pass-through — configure .npmrc on management, bun add a
 *      package, verify the cache populated and served the request.
 *   3. Cache hit — second install of the same package shows ZERO
 *      additional upstream fetches in the cache server's journal.
 *   4. Upstream-down resilience — break egress to npm-registry-sim;
 *      cached package still installs; uncached package fails loudly
 *      (no silent 404).
 *   5. Private-publish round-trip (Phase 3.1) — publish a synthetic
 *      @celilo/dummy@0.1.0 with the operator token; resolve it from
 *      the npm-internal.<fqdn> LAN vantage with upstream egress
 *      BLOCKED (local-origin proof); confirm an unknown public
 *      package still passes through once upstream is restored.
 *   6. Uninstall cleanly — module remove unwinds the Caddy route.
 *
 * Topology: default — greenwave owns the WAN and fw-main is the downstream
 * firewall, delegating exposure upstream (the production shape). Caddy
 * in DMZ fronts the cache on https://npm.iamtheinternet.org. The
 * cache itself runs in the app zone at 10.226.20.51 and reaches the
 * shared in-simulator npm registry (npm-registry-sim, served at
 * http://npm-registry.lab) as upstream.
 *
 * For the test package we use @celilo/event-bus — it's pre-staged
 * in the npm-registry-sim's tarball fixture (along with the other
 * @celilo/* packages used by install.sh) and is small.
 */

import { afterAll, describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { assertFrontedServicePositives, network, progress, publicResolverIp } from '@celilo/e2e';
import type { NetworkHandle } from '@celilo/e2e/types';

const NPM_CACHE_MODULE_DIR = join(import.meta.dir, '..');
const KNOT_MODULE_DIR = join(import.meta.dir, '..', '..', 'knot-unbound-internal');

const DOMAIN = 'iamtheinternet.org';
const NPM_CACHE_FQDN = `npm.${DOMAIN}`;
const PEBBLE_CERT = '/usr/local/share/ca-certificates/pebble-acme-root.crt';

// Knot runs in the DMZ — its manifest requires `zone: dmz` (source-based
// split-horizon views need the querying client's real source IP, which
// only survives in a protected zone). Its :53 resolver is reachable from
// the internal LAN via an auto-allocated internal-subnet ingress (what
// management's resolv.conf points at). So knot's HOST is a dmz machine,
// distinct from caddy's — co-locating both on one dmz box is rejected by
// infrastructure selection.
const DNS_DMZ_IP = '10.226.10.11';
const NPM_CACHE_IP = '10.226.20.51';
const TSIG_KEY = 'Y2VsaWxvLW5wbS1jYWNoZS10ZXN0LXRzaWcta2V5';

const ADMIN_EMAIL = `admin@${DOMAIN}`;

// In-simulator npm upstream — served by the shared npm-registry-sim
// container at this hostname per packages/e2e/src/simulator-ips.ts.
// HTTP-only (no TLS inside the simulator), which is fine: it's the
// upstream→cache hop, not user→cache.
const UPSTREAM_NPM = 'http://npm-registry.lab';

// Test package fixed in the npm-registry-sim's bundled tarballs.
// Pre-staged by packages/e2e/scripts/pack-celilo-packages.ts during
// build-infra. Small + always present.
const TEST_PKG = '@celilo/event-bus';

// ── Phase 3.1: private-publish round-trip fixtures ───────────────────────────
// Static operator-set publish token the deployed cache accepts on PUT
// (set as the `publish_tokens` secret in stage 1 → rendered into the
// cache's PUBLISH_TOKENS env). Reads stay open; this only gates PUT.
const PUBLISH_TOKEN = 'ce-npm-cache-e2e-publish-token-AAAA0000';
// Split-horizon internal hostname knot registers for the cache
// (npm-internal.<fqdn> → cache container IP). LAN consumers reach the
// cache directly on its HTTP port, bypassing the caddy/firewall hairpin.
const NPM_INTERNAL_FQDN = `npm-internal.${NPM_CACHE_FQDN}`;
const INTERNAL_REGISTRY = `http://${NPM_INTERNAL_FQDN}:3000`;
// Synthetic local-origin package — published only to this cache, never
// on the upstream sim. Proves local-before-upstream serving.
const DUMMY_PKG = '@celilo/dummy';
const DUMMY_VERSION = '0.1.0';
// An @celilo/* package that IS on the upstream sim but not yet cached
// (cli-display has no deps → clean pass-through). Proves an unknown
// package still traverses to upstream via the internal vantage.
const PASSTHROUGH_PKG = '@celilo/cli-display';
// npm-registry-sim's shared IP (packages/e2e/src/simulator-ips.ts) — the
// cache's upstream. Blocking egress to it isolates local-origin serving.
const UPSTREAM_SIM_IP = '100.64.0.59';

describe('npm-cache-node deploy', () => {
  let net: NetworkHandle;
  let stageError: string | null = null;

  function requireStage(_label: string) {
    if (stageError) throw new Error(`Skipped — prior stage failed (${stageError})`);
  }

  afterAll(async () => {
    await net?.stop();
  });

  // ── Stage 1: prereqs (network + namecheap + iptables + caddy + knot + npm-cache) ──

  test('stage 1: stand up infra and deploy npm-cache-node', async () => {
    try {
      net = await network()
        .topology('default')
        .dmz({ caddy: '10.226.10.10', 'dns-int': DNS_DMZ_IP })
        .app({ 'npm-cache': NPM_CACHE_IP })
        .observe('publicInternet')
        .start();

      progress('publishing modules to e2e registry', 'modules published');
      // Knot is published from local source so its base_module_aspect
      // fans out the internal DNS config. npm-cache-node is published
      // from local source because it doesn't yet live in the registry.
      await net.publishModule(KNOT_MODULE_DIR);
      await net.publishModule(NPM_CACHE_MODULE_DIR);

      // Honest model: the firewall provides the dmz + app zones before any
      // service is placed in them. (internal is pre-seeded.)
      progress('deploying firewall (provides dmz, app)', 'firewall deployed');
      await net.deployFirewall({ zones: ['dmz', 'app'] });

      // The UPSTREAM firewall. On the `default` topology fw-main holds only RFC1918
      // legs and owns no external edge, so `exposeService` delegates the public half
      // to greenwave — the box that actually knows the fleet's address.
      await net.deployGreenwave();

      progress('adding machines', 'machines added');
      await net.celilo('machine add 10.226.10.10 --ssh-user root --zone dmz');
      await net.celilo(`machine add ${NPM_CACHE_IP} --ssh-user root --earmark npm-cache-node`);
      await net.celilo(
        `machine add ${DNS_DMZ_IP} --ssh-user root --zone dmz --earmark knot-unbound-internal`,
      );

      progress('importing modules', 'modules imported');
      // namecheap first — knot requires dns_registrar at import time.
      await net.celilo('module import namecheap');
      await net.celilo('module import knot-unbound-internal --accept-aspects');
      await net.celilo('module import caddy');
      await net.celilo('module import npm-cache-node');

      progress('configuring modules', 'modules configured');
      await net.celilo(`module secret set knot-unbound-internal tsig_key ${TSIG_KEY}`);
      await net.celilo(
        `module config set knot-unbound-internal upstream_dns ${publicResolverIp()}`,
      );
      await net.celilo(`module config set knot-unbound-internal domain ${DOMAIN}`);
      await net.celilo(
        `module secret set namecheap ddns_passwords '${JSON.stringify({ [DOMAIN]: 'test123' })}'`,
      );
      await net.celilo('module config set caddy hostname www');
      // Pre-stage the npm hostname in caddy so the cross-module
      // ensure interview doesn't fire mid-deploy. (npm-cache's
      // setup.ts will call public_web.registerReverseProxy which
      // requires the hostname to already be in caddy's list — same
      // pattern forgejo uses.)
      await net.celilo(`module config set caddy hostnames '["www.${DOMAIN}","${NPM_CACHE_FQDN}"]'`);
      await net.celilo(`module config set caddy acme_email ${ADMIN_EMAIL}`);
      await net.configureAcme();

      await net.celilo(`module config set npm-cache-node npm_cache_fqdn ${NPM_CACHE_FQDN}`);
      // Point at the in-simulator npm registry (http://npm-registry.lab)
      // instead of the real npmjs.com.
      await net.celilo(`module config set npm-cache-node upstream_registry ${UPSTREAM_NPM}`);
      // Operator-set publish token (Phase 3.1). Rendered into the cache's
      // env as PUBLISH_TOKENS; gates the PUT publish path exercised in
      // stage 5. Reads stay open.
      await net.celilo(`module secret set npm-cache-node publish_tokens ${PUBLISH_TOKEN}`);

      progress('deploying namecheap', 'namecheap deployed');
      await net.celilo('module deploy namecheap');

      progress('deploying knot-unbound-internal', 'knot deployed');
      await net.celilo('module deploy knot-unbound-internal', 180_000);

      progress('deploying caddy', 'caddy deployed');
      await net.celilo('module deploy caddy', 180_000);

      progress('deploying npm-cache-node', 'npm-cache-node deployed');
      await net.celilo('module deploy npm-cache-node', 300_000);

      // Phase 1 simplification: management already has bun (it's
      // baked into the celilo-e2e/management image — that's how
      // celilo itself runs there). We use management as the
      // single test vantage. The external-vs-internal-vantage
      // distinction (forgejo's fw-ext gymnastics) doesn't add
      // coverage in Phase 1 — the cache's behavior is identical
      // either way; only the network path differs. Phase 4 (when
      // the npm_registry capability lands and an actual runner
      // module needs to publish) will exercise fw-ext.

      progress('verifying cache systemd unit is active', 'cache active');
      const unit = await net.exec('npm-cache', 'systemctl is-active npm-cache-node');
      expect(unit.stdout.trim()).toBe('active');

      progress('verifying cache /-/ping responds on the container', 'cache pingable');
      await net.waitFor(
        async () => {
          const r = await net.exec(
            'npm-cache',
            'curl -sf --max-time 5 http://127.0.0.1:3000/-/ping',
          );
          return r.exitCode === 0 && r.stdout.includes('pong');
        },
        30_000,
        'cache /-/ping',
      );

      progress.done('prerequisites deployed');
    } catch (err) {
      stageError = `prerequisites: ${err instanceof Error ? err.message : String(err)}`;
      throw err;
    }
  }, 1_500_000);

  // ── Stage 2: cache pass-through from management ───────────────────────────
  //
  // First install — verify the cache (a) responds to bun's
  // request, (b) fetches from upstream on MISS, (c) populates
  // /var/lib/npm-cache with the tarball. Uses management as the
  // vantage since it has bun baked in.

  test('stage 2: bun add through the cache populates storage', async () => {
    requireStage('prerequisites');

    progress('configuring .npmrc on management + first install', '.npmrc configured');
    // base64-encode the npmrc body to dodge dockerExec's host-shell
    // wrapping — `printf '%s\n' 'a\nb'` inside the wrap leaves the
    // backslash-n LITERAL in the file (CLAUDE.md dockerExec gotcha).
    const npmrcB64 = Buffer.from(
      [
        `@celilo:registry=https://${NPM_CACHE_FQDN}`,
        `//${NPM_CACHE_FQDN}/:always-auth=false`,
        '',
      ].join('\n'),
    ).toString('base64');
    const setupCmds = [
      'set -e',
      'rm -rf /tmp/npm-test-1',
      'mkdir -p /tmp/npm-test-1',
      'cd /tmp/npm-test-1',
      `echo ${npmrcB64} | base64 -d > .npmrc`,
      'bun init -y >/dev/null 2>&1 || true',
      `NODE_EXTRA_CA_CERTS=${PEBBLE_CERT} bun add ${TEST_PKG} 2>&1`,
    ].join(' && ');
    const installResult = await net.exec('management', setupCmds, 120_000);
    if (installResult.exitCode !== 0) {
      console.error('=== STAGE 2 BUN ADD FAILED ===');
      console.error(`stdout:\n${installResult.stdout}`);
      console.error(`stderr:\n${installResult.stderr}`);
      console.error('===');
    }
    expect(installResult.exitCode).toBe(0);

    progress('verifying tarball landed in cache storage', 'tarball cached');
    // Storage layout: <dataDir>/<scope>/<basename>/<version>.tgz.
    // We don't know the exact resolved version — just assert that
    // SOMETHING .tgz landed under @celilo/event-bus/.
    const lsResult = await net.exec('npm-cache', 'ls /var/lib/npm-cache/@celilo/event-bus/ 2>&1');
    expect(lsResult.exitCode).toBe(0);
    expect(lsResult.stdout).toMatch(/\.tgz/);

    // Positive vantage assertion (ISS-0117): from the public internet, the npm-cache host
    // resolves to a public IP and serves valid HTTPS at /-/ping.
    progress('asserting public vantage', 'public vantage asserted');
    await assertFrontedServicePositives(net, { fqdn: NPM_CACHE_FQDN, path: '/-/ping' });

    progress.done('pass-through verified');
  }, 240_000);

  // ── Stage 3: cache hit (no upstream call) ─────────────────────────────────

  test('stage 3: second install is a cache hit (zero upstream fetches)', async () => {
    requireStage('prerequisites');

    // Get the current upstream-fetch count from the cache's
    // journal. The server logs "tarball <pkg>@<ver> → MISS" on
    // cache misses; we count those before + after.
    progress('snapshotting cache miss counter', 'snapshot taken');
    const baseline = await net.exec(
      'npm-cache',
      'journalctl -u npm-cache-node --no-pager | grep -c "MISS, cached" || true',
    );
    const baselineCount = Number.parseInt(baseline.stdout.trim() || '0', 10);

    progress('re-running bun add in a fresh dir on management', 'second install done');
    const npmrc = `@celilo:registry=https://${NPM_CACHE_FQDN}`;
    const setupCmds = [
      'set -e',
      'rm -rf /tmp/npm-test-2',
      'mkdir -p /tmp/npm-test-2',
      'cd /tmp/npm-test-2',
      `printf '%s\\n' '${npmrc}' > .npmrc`,
      'bun init -y >/dev/null 2>&1 || true',
      // Cold bun cache via a fresh dir so the install actually hits the
      // network (= our cache), not bun's per-user cache from stage 2.
      // The default ~/.bun/install/cache is a tmpfs MOUNT on the
      // management image, so `rm -rf` on it fails EBUSY — point bun at a
      // throwaway dir instead.
      'rm -rf /tmp/bun-cache-s3',
      `BUN_INSTALL_CACHE_DIR=/tmp/bun-cache-s3 NODE_EXTRA_CA_CERTS=${PEBBLE_CERT} bun add ${TEST_PKG}`,
    ].join(' && ');
    const installResult = await net.exec('management', setupCmds, 120_000);
    expect(installResult.exitCode).toBe(0);

    progress('asserting no new upstream MISS in the journal', 'no upstream calls');
    const after = await net.exec(
      'npm-cache',
      'journalctl -u npm-cache-node --no-pager | grep -c "MISS, cached" || true',
    );
    const afterCount = Number.parseInt(after.stdout.trim() || '0', 10);
    expect(afterCount).toBe(baselineCount);

    progress.done('cache HIT verified');
  }, 240_000);

  // ── Stage 4: upstream-down behavior (uncached install fails loudly) ──────
  //
  // Phase 1 scope-limit: the cache stores TARBALLS but not packuments.
  // When upstream is unreachable, even a cache-hit-on-tarball install
  // can't complete because the packument lookup goes upstream every
  // time. That's a real omission, but graceful-on-upstream-down is a
  // Phase 2+ feature (see openspec/changes/private-npm-registry/proposal.md "Phase 2 — Security
  // scan daemon" / Phase-3+ planning notes — packument caching with
  // stale-fallback lands when the security scanner needs it).
  //
  // What we *can* verify in Phase 1: with upstream blocked, an
  // UNCACHED install fails loudly (no silent 404, no zombie hang).
  // That's the inverse of the silent-failure mode the spec warns
  // against, and it's the meaningful safety property the test layer
  // can assert right now.

  test('stage 4: uncached install fails loudly when upstream is unreachable', async () => {
    requireStage('prerequisites');

    progress('blocking egress from npm-cache to npm-registry-sim', 'upstream blocked');
    // Plant a REJECT rule for the cache's outbound to npm-registry.lab.
    // npm-registry-sim lives on the shared 100.64.0.59 IP (see
    // packages/e2e/src/simulator-ips.ts:33). Block that specifically
    // so other traffic from the cache (e.g. DNS lookups, package
    // verification) keeps working.
    await net.exec('npm-cache', 'iptables -I OUTPUT -d 100.64.0.59 -j REJECT');

    try {
      progress('installing an UNCACHED package — must fail loudly', 'uncached fails');
      // @celilo/capabilities has NOT been fetched in earlier stages
      // (stages 2-3 use @celilo/event-bus). With upstream blocked,
      // this can't resolve through the cache and must error.
      const npmrc = `@celilo:registry=https://${NPM_CACHE_FQDN}`;
      const uncachedCmds = [
        'set -e',
        'rm -rf /tmp/npm-test-uncached',
        'mkdir -p /tmp/npm-test-uncached',
        'cd /tmp/npm-test-uncached',
        `printf '%s\\n' '${npmrc}' > .npmrc`,
        'bun init -y >/dev/null 2>&1 || true',
        // Cold cache in a throwaway dir (default cache dir is a tmpfs mount).
        'rm -rf /tmp/bun-cache-s4',
        `BUN_INSTALL_CACHE_DIR=/tmp/bun-cache-s4 NODE_EXTRA_CA_CERTS=${PEBBLE_CERT} bun add @celilo/capabilities 2>&1 || true`,
      ].join(' && ');
      const uncachedInstall = await net.exec('management', uncachedCmds, 60_000);
      // Should fail to install. Exact exit code depends on bun;
      // assert via output that bun reported a fetch error.
      expect(
        /failed|error|unable|cannot/i.test(uncachedInstall.stdout) ||
          /failed|error|unable|cannot/i.test(uncachedInstall.stderr),
      ).toBe(true);
    } finally {
      progress('restoring egress', 'upstream restored');
      await net.exec('npm-cache', 'iptables -D OUTPUT -d 100.64.0.59 -j REJECT || true');
    }

    progress.done('upstream-down behavior verified');
  }, 240_000);

  // ── Stage 5: private-publish round-trip (openspec/changes/private-npm-registry/proposal.md Phase 3.1) ──
  //
  // The write path. Publish a synthetic @celilo/dummy@0.1.0 to the
  // deployed cache with the operator token, then prove the LAN-internal
  // vantage (npm-internal.<fqdn>) resolves the locally-published version
  // from local origin — verified the strong way, by blocking the cache's
  // egress to upstream and showing the install STILL succeeds (it can
  // only be coming from disk). Finally, with upstream restored, an
  // unknown-but-public package still traverses to the upstream sim
  // through the same internal registry.
  //
  // Publish goes through the caddy HTTPS name (the proven-reachable
  // ingress); the resolve half uses the internal http://…:3000 name the
  // task calls for. Tarball dist URLs the cache serves point at
  // SELF_BASE_URL (the caddy name), so tarball bytes flow caddy→cache
  // either way — that hop is upstream-independent, so local origin holds
  // even with egress blocked.

  test('stage 5: private-publish round-trip against npm-cache-node', async () => {
    requireStage('prerequisites');

    // Sanity: the internal split-horizon name resolves AND the app-zone
    // cache is reachable from the internal LAN vantage. A clear failure
    // here means dns_internal wiring or inter-zone routing, not publish.
    progress('probing cache via internal hostname', 'internal vantage reachable');
    await net.waitFor(
      async () => {
        const r = await net.exec('management', `curl -sf --max-time 5 ${INTERNAL_REGISTRY}/-/ping`);
        return r.exitCode === 0 && r.stdout.includes('pong');
      },
      30_000,
      'cache reachable via internal hostname',
    );

    // ── publish @celilo/dummy@0.1.0 with a valid token ──────────────────
    progress('publishing @celilo/dummy@0.1.0 with operator token', 'published');
    // Files + npmrc are base64-piped to dodge dockerExec's host-shell
    // wrapping (CLAUDE.md gotcha: literal-`\n`, `$(...)` eval, quote
    // termination). Publish over the caddy HTTPS ingress with the token.
    const pkgJsonB64 = Buffer.from(
      `${JSON.stringify({
        name: DUMMY_PKG,
        version: DUMMY_VERSION,
        description: 'synthetic celilo e2e local-origin fixture',
        main: 'index.js',
        license: 'MIT',
      })}\n`,
    ).toString('base64');
    const indexB64 = Buffer.from('module.exports = { dummy: true };\n').toString('base64');
    const publishNpmrcB64 = Buffer.from(
      [
        `@celilo:registry=https://${NPM_CACHE_FQDN}`,
        `//${NPM_CACHE_FQDN}/:_authToken=${PUBLISH_TOKEN}`,
        '',
      ].join('\n'),
    ).toString('base64');
    const publishCmds = [
      'set -e',
      'rm -rf /tmp/dummy-pkg',
      'mkdir -p /tmp/dummy-pkg',
      'cd /tmp/dummy-pkg',
      `echo ${pkgJsonB64} | base64 -d > package.json`,
      `echo ${indexB64} | base64 -d > index.js`,
      `echo ${publishNpmrcB64} | base64 -d > .npmrc`,
      `NODE_EXTRA_CA_CERTS=${PEBBLE_CERT} bun publish --access public --registry https://${NPM_CACHE_FQDN} 2>&1`,
    ].join(' && ');
    const publishResult = await net.exec('management', publishCmds, 90_000);
    if (publishResult.exitCode !== 0) {
      console.error('=== STAGE 5 PUBLISH FAILED ===');
      console.error(`stdout:\n${publishResult.stdout}`);
      console.error(`stderr:\n${publishResult.stderr}`);
      console.error('===');
    }
    expect(publishResult.exitCode).toBe(0);

    progress('verifying the tarball landed in local-origin storage', 'stored local');
    // storeLocal layout: <dataDir>/<scope>/<name>/<version>.tgz.
    const lsResult = await net.exec('npm-cache', `ls /var/lib/npm-cache/${DUMMY_PKG}/ 2>&1`);
    expect(lsResult.exitCode).toBe(0);
    expect(lsResult.stdout).toContain(`${DUMMY_VERSION}.tgz`);

    // ── resolve from the internal vantage with upstream BLOCKED ─────────
    // A successful install with egress to the upstream sim cut can only
    // be served from local origin — the unambiguous proof.
    progress('blocking cache egress to upstream sim', 'upstream blocked');
    await net.exec('npm-cache', `iptables -I OUTPUT -d ${UPSTREAM_SIM_IP} -j REJECT`);

    const internalNpmrcB64 = Buffer.from(
      [`@celilo:registry=${INTERNAL_REGISTRY}`, ''].join('\n'),
    ).toString('base64');
    try {
      progress('bun add @celilo/dummy@0.1.0 via npm-internal', 'local version resolved');
      const resolveCmds = [
        'set -e',
        'rm -rf /tmp/npm-test-local',
        'mkdir -p /tmp/npm-test-local',
        'cd /tmp/npm-test-local',
        `echo ${internalNpmrcB64} | base64 -d > .npmrc`,
        'bun init -y >/dev/null 2>&1 || true',
        // Cold bun cache in a throwaway dir so the resolve hits the network
        // (= our cache), not a stale local copy. Default cache dir is a
        // tmpfs mount and can't be rm'd.
        'rm -rf /tmp/bun-cache-s5local',
        `BUN_INSTALL_CACHE_DIR=/tmp/bun-cache-s5local NODE_EXTRA_CA_CERTS=${PEBBLE_CERT} bun add ${DUMMY_PKG}@${DUMMY_VERSION} 2>&1`,
        `cat node_modules/${DUMMY_PKG}/package.json`,
      ].join(' && ');
      const resolveResult = await net.exec('management', resolveCmds, 90_000);
      if (resolveResult.exitCode !== 0) {
        console.error('=== STAGE 5 LOCAL RESOLVE FAILED ===');
        console.error(`stdout:\n${resolveResult.stdout}`);
        console.error(`stderr:\n${resolveResult.stderr}`);
        console.error('===');
      }
      expect(resolveResult.exitCode).toBe(0);
      // The installed package.json is the locally-published one.
      expect(resolveResult.stdout).toContain(`"${DUMMY_VERSION}"`);

      progress('asserting zero upstream tarball fetches for the local pkg', 'no upstream fetch');
      // The cache logs "tarball <pkg>@<ver> → MISS, cached" only when it
      // pulls a tarball from upstream. A local-origin serve is a HIT and
      // never logs that — so the count for dummy must be zero. (Grep in
      // two hops to avoid the `→` glyph in the shell wrap.)
      const missCount = await net.exec(
        'npm-cache',
        `journalctl -u npm-cache-node --no-pager | grep 'dummy@${DUMMY_VERSION}' | grep -c 'MISS, cached' || true`,
      );
      expect(Number.parseInt(missCount.stdout.trim() || '0', 10)).toBe(0);
    } finally {
      progress('restoring cache egress', 'upstream restored');
      await net.exec('npm-cache', `iptables -D OUTPUT -d ${UPSTREAM_SIM_IP} -j REJECT || true`);
    }

    // ── unknown public package still passes through to upstream ─────────
    progress('bun add an uncached public pkg via npm-internal', 'passthrough resolved');
    const passthroughCmds = [
      'set -e',
      'rm -rf /tmp/npm-test-passthrough',
      'mkdir -p /tmp/npm-test-passthrough',
      'cd /tmp/npm-test-passthrough',
      `echo ${internalNpmrcB64} | base64 -d > .npmrc`,
      'bun init -y >/dev/null 2>&1 || true',
      // Cold cache in a throwaway dir (default cache dir is a tmpfs mount).
      'rm -rf /tmp/bun-cache-s5pass',
      `BUN_INSTALL_CACHE_DIR=/tmp/bun-cache-s5pass NODE_EXTRA_CA_CERTS=${PEBBLE_CERT} bun add ${PASSTHROUGH_PKG} 2>&1`,
    ].join(' && ');
    const passthroughResult = await net.exec('management', passthroughCmds, 90_000);
    if (passthroughResult.exitCode !== 0) {
      console.error('=== STAGE 5 PASSTHROUGH FAILED ===');
      console.error(`stdout:\n${passthroughResult.stdout}`);
      console.error(`stderr:\n${passthroughResult.stderr}`);
      console.error('===');
    }
    expect(passthroughResult.exitCode).toBe(0);
    // It could only have resolved by traversing to the upstream sim — and
    // the cache should now hold its tarball.
    const passthroughLs = await net.exec(
      'npm-cache',
      `ls /var/lib/npm-cache/${PASSTHROUGH_PKG}/ 2>&1`,
    );
    expect(passthroughLs.stdout).toMatch(/\.tgz/);

    progress.done('private-publish round-trip verified');
  }, 300_000);

  // ── Stage 6: uninstall cleanly ────────────────────────────────────────────

  test('stage 6: module remove npm-cache-node unwinds cleanly', async () => {
    requireStage('prerequisites');

    progress('running celilo module remove npm-cache-node', 'cache removed');
    await net.celilo('module remove npm-cache-node --force', 180_000);

    progress('verifying npm-cache-node no longer in module list', 'module entry gone');
    const list = await net.celilo('module list');
    expect(list.stdout).not.toContain('npm-cache-node');

    progress('verifying Caddy no longer routes the npm subdomain', 'caddy route removed');
    await net.waitFor(
      async () => {
        const r = await net.exec(
          'fw-ext',
          `curl -sk --max-time 5 https://${NPM_CACHE_FQDN}/-/ping 2>&1 || true`,
        );
        // After uninstall, Caddy either returns its default site or
        // 404s — either way, NOT the "pong" string the cache returns.
        return !r.stdout.includes('pong');
      },
      60_000,
      'Caddy stops routing npm subdomain',
    );

    progress.done('uninstall verified');
  }, 240_000);
});
