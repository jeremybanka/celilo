// cele2e-ci-unsafe: fails solo — "database is locked" during generate (+ caddy ACME)
// — see ISS-0164. Quarantined from `--ci-safe` (the nightly); still runs under
// `--complete` / explicit pattern. Remove this line once ISS-0164 is fixed.
/**
 * E2E test: npm-cache-node deploys and serves as a pass-through cache.
 *
 * Phase 1 scope per v2/NPM_CACHE_NODE.md testing strategy. Covers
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
 *   5. Uninstall cleanly — module remove unwinds the Caddy route.
 *
 * Topology: direct-internet (single firewall, no greenwave). Caddy
 * in DMZ fronts the cache on https://npm.iamtheinternet.org. The
 * cache itself runs in the app zone at 10.0.20.51 and reaches the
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

const DNS_INT_IP = '192.168.0.10';
const NPM_CACHE_IP = '10.0.20.51';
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
        .topology('direct-internet')
        .dmz({ caddy: '10.0.10.10' })
        .app({ 'npm-cache': NPM_CACHE_IP })
        .internal({ 'dns-int': DNS_INT_IP })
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

      progress('adding machines', 'machines added');
      await net.celilo('machine add 10.0.10.10 --ssh-user root');
      await net.celilo(`machine add ${NPM_CACHE_IP} --ssh-user root --earmark npm-cache-node`);
      await net.celilo(
        `machine add ${DNS_INT_IP} --ssh-user root --earmark knot-unbound-internal`,
      );

      progress('importing modules', 'modules imported');
      // namecheap first — knot requires dns_registrar at import time.
      await net.celilo('module import namecheap');
      await net.celilo('module import knot-unbound-internal --accept-aspects');
      await net.celilo('module import caddy');
      await net.celilo('module import npm-cache-node');

      progress('configuring modules', 'modules configured');
      await net.celilo(`module secret set knot-unbound-internal tsig_key ${TSIG_KEY}`);
      await net.celilo(`module config set knot-unbound-internal upstream_dns ${publicResolverIp()}`);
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
      await net.celilo(
        `module config set caddy hostnames '["www.${DOMAIN}","${NPM_CACHE_FQDN}"]'`,
      );
      await net.celilo(`module config set caddy acme_email ${ADMIN_EMAIL}`);
      await net.configureAcme();

      await net.celilo(`module config set npm-cache-node npm_cache_fqdn ${NPM_CACHE_FQDN}`);
      // Point at the in-simulator npm registry (http://npm-registry.lab)
      // instead of the real npmjs.com.
      await net.celilo(`module config set npm-cache-node upstream_registry ${UPSTREAM_NPM}`);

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
      const unit = await net.exec(
        'npm-cache',
        'systemctl is-active npm-cache-node',
      );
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
    const lsResult = await net.exec(
      'npm-cache',
      'ls /var/lib/npm-cache/@celilo/event-bus/ 2>&1',
    );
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
    const baselineCount = parseInt(baseline.stdout.trim() || '0', 10);

    progress('re-running bun add in a fresh dir on management', 'second install done');
    const npmrc = `@celilo:registry=https://${NPM_CACHE_FQDN}`;
    const setupCmds = [
      'set -e',
      'rm -rf /tmp/npm-test-2',
      'mkdir -p /tmp/npm-test-2',
      'cd /tmp/npm-test-2',
      `printf '%s\\n' '${npmrc}' > .npmrc`,
      'bun init -y >/dev/null 2>&1 || true',
      // Clear bun's local install cache so it actually hits the
      // network (= our cache), not bun's per-user cache from
      // stage 2.
      'rm -rf ~/.bun/install/cache',
      `NODE_EXTRA_CA_CERTS=${PEBBLE_CERT} bun add ${TEST_PKG}`,
    ].join(' && ');
    const installResult = await net.exec('management', setupCmds, 120_000);
    expect(installResult.exitCode).toBe(0);

    progress('asserting no new upstream MISS in the journal', 'no upstream calls');
    const after = await net.exec(
      'npm-cache',
      'journalctl -u npm-cache-node --no-pager | grep -c "MISS, cached" || true',
    );
    const afterCount = parseInt(after.stdout.trim() || '0', 10);
    expect(afterCount).toBe(baselineCount);

    progress.done('cache HIT verified');
  }, 240_000);

  // ── Stage 4: upstream-down behavior (uncached install fails loudly) ──────
  //
  // Phase 1 scope-limit: the cache stores TARBALLS but not packuments.
  // When upstream is unreachable, even a cache-hit-on-tarball install
  // can't complete because the packument lookup goes upstream every
  // time. That's a real omission, but graceful-on-upstream-down is a
  // Phase 2+ feature (see v2/NPM_CACHE_NODE.md "Phase 2 — Security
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
    await net.exec(
      'npm-cache',
      'iptables -I OUTPUT -d 100.64.0.59 -j REJECT',
    );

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
        'rm -rf ~/.bun/install/cache',
        `NODE_EXTRA_CA_CERTS=${PEBBLE_CERT} bun add @celilo/capabilities 2>&1 || true`,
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
      await net.exec(
        'npm-cache',
        'iptables -D OUTPUT -d 100.64.0.59 -j REJECT || true',
      );
    }

    progress.done('upstream-down behavior verified');
  }, 240_000);

  // ── Stage 5: uninstall cleanly ────────────────────────────────────────────

  test('stage 5: module remove npm-cache-node unwinds cleanly', async () => {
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
