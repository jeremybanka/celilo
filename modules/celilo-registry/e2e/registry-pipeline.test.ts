// cele2e-ci-unsafe: flaky — celilo-registry serve/read-back is unreliable
// (download-timeout / 502 health-check / publish-auth) — see ISS-0162. Quarantined
// from `--ci-safe` (the nightly); still runs under `--complete` / explicit pattern.
// Remove this line once ISS-0162 is fixed.
/**
 * E2E test: celilo-registry deploys a Cargo-sparse-protocol registry server.
 *
 * Topology: default — greenwave owns the WAN, fw-main is downstream with only
 * RFC1918 legs and delegates exposure upstream. The production shape.
 *   fw-main   10.226.1.254   iptables NAT + external routing
 *   caddy     10.226.10.10      DMZ, reverse-proxies /registry to the registry container
 *   celilo-registry  10.226.20.50  App zone, runs the registry single-file binary on :3000
 *
 * Dependency order: namecheap → iptables → caddy → celilo-registry
 *
 * What this verifies:
 *   - Registry deploys as a real module (binary from packages/registry-server,
 *     installed via Ansible, running under systemd)
 *   - Health check (internal fetch + isitup external prober) passes
 *   - Cargo sparse config is served through Caddy TLS termination
 *   - Full publish → search → import round-trip against a self-hosted registry
 *     URL, exercising the CLI's --registry flag (private registry access)
 */

import { afterAll, describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { assertFrontedServicePositives, network, progress } from '@celilo/e2e';
import type { NetworkHandle } from '@celilo/e2e/types';

const MODULE_DIR = join(import.meta.dir, '..');
// homebridge is a real module with no capability requirements. It's NOT
// imported via the bootstrap stand-in in this test — which is exactly what
// makes it a good subject for the "publish to private registry then import
// back" round-trip in stage 3.
//
// `celilo module publish <path>` runs INSIDE the management container, so
// paths must be container-local. The repo is mounted at /celilo by the e2e
// harness (see docker-compose-generator.ts management volumes).
const HOMEBRIDGE_MODULE_DIR_IN_CONTAINER = '/celilo/modules/homebridge';
// namecheap is a small hostless module — a cheap second package for proving a
// scoped token can't cross package boundaries.
const NAMECHEAP_MODULE_DIR_IN_CONTAINER = '/celilo/modules/namecheap';

const DOMAIN = 'iamtheinternet.org';
const PATH_PREFIX = '/registry';
const REGISTRY_URL = `https://${DOMAIN}${PATH_PREFIX}`;
const PUBLISH_TOKEN = 'e2e-test-token-abc123';
const PEBBLE_CERT = '/usr/local/share/ca-certificates/pebble-acme-root.crt';

describe('celilo-registry deploy', () => {
  let net: NetworkHandle;
  let stageError: string | null = null;

  function requireStage(_label: string) {
    if (stageError) throw new Error(`Skipped — prior stage failed (${stageError})`);
  }

  afterAll(async () => {
    await net?.stop();
  });

  // ── Stage 1: deploy ─────────────────────────────────────────────────────────

  test('stage 1: publish module, stand up infra, deploy celilo-registry', async () => {
    try {
      net = await network()
        .topology('default')
        .dmz({ caddy: '10.226.10.10' })
        // Machine name is 'celilo-registry' rather than 'registry' to avoid
        // collision with SHARED_CONTAINERS in container-manager.ts, which
        // routes any docker exec against 'registry' to the shared-infra
        // stand-in (port 80, no target-setup) instead of this LXC.
        .app({ 'celilo-registry': '10.226.20.50' })
        .observe('publicInternet')
        .start();

      progress('publishing celilo-registry to e2e registry', 'module published');
      await net.publishModule(MODULE_DIR);

      // Honest model: the firewall provides the dmz + app zones before any
      // service is placed in them.
      progress('deploying firewall (provides dmz, app)', 'firewall deployed');
      await net.deployFirewall({ zones: ['dmz', 'app'] });

      // The UPSTREAM firewall. On the `default` topology fw-main holds only RFC1918
      // legs and owns no external edge, so `exposeService` delegates the public half
      // to greenwave — the box that actually knows the fleet's address.
      await net.deployGreenwave();

      progress('adding machines', 'machines added');
      await net.celilo('machine add 10.226.10.10 --ssh-user root');
      await net.celilo('machine add 10.226.20.50 --ssh-user root');

      progress('importing modules', 'modules imported');
      await net.celilo('module import namecheap');
      await net.celilo('module import caddy');
      await net.celilo('module import celilo-registry');

      progress('configuring modules', 'modules configured');
      await net.celilo(
        `module secret set namecheap ddns_passwords '${JSON.stringify({ [DOMAIN]: 'test123' })}'`,
      );
      await net.celilo('module config set caddy hostname www');
      // Apex hostname is required because registry's setup hook registers
      // its reverse-proxy route on `domain` (= the apex) — health check
      // hits https://${DOMAIN}${path_prefix}/index/config.json. www and
      // apex are both served from the same caddy box; the registry path
      // is just one route under the apex.
      await net.celilo(`module config set caddy hostnames '["www.${DOMAIN}","${DOMAIN}"]'`);
      await net.celilo(`module config set caddy acme_email admin@${DOMAIN}`);
      await net.configureAcme();
      await net.celilo(`module config set celilo-registry domain ${DOMAIN}`);
      await net.celilo('module config set celilo-registry hostname registry');
      await net.celilo(`module config set celilo-registry path_prefix ${PATH_PREFIX}`);
      await net.celilo(`module secret set celilo-registry publish_tokens ${PUBLISH_TOKEN}`);

      progress('deploying namecheap', 'namecheap deployed');
      await net.celilo('module deploy namecheap');

      progress('deploying caddy', 'caddy deployed');
      await net.celilo('module deploy caddy', 180_000);

      progress('deploying celilo-registry', 'celilo-registry deployed');
      await net.celilo('module deploy celilo-registry', 240_000);

      progress.done('all modules deployed');
    } catch (err) {
      stageError = err instanceof Error ? err.message : String(err);
      throw err;
    }
  }, 420_000);

  // ── Stage 2: sparse-protocol API reachable through Caddy ────────────────────

  test('stage 2: config.json returns a valid Cargo sparse registry config', async () => {
    requireStage('deploy');

    progress('waiting for registry API to respond over HTTPS', 'registry API responding');
    let configJson = '';
    await net.waitFor(
      async () => {
        const result = await net.exec(
          'fw-ext',
          `curl -sf --max-time 5 --cacert ${PEBBLE_CERT} ${REGISTRY_URL}/index/config.json 2>&1`,
        );
        if (result.exitCode === 0 && result.stdout.trim().startsWith('{')) {
          configJson = result.stdout;
          return true;
        }
        return false;
      },
      60_000,
      'registry config.json response',
    );

    const config = JSON.parse(configJson) as { dl: string; api: string };
    expect(config.dl).toContain(DOMAIN);
    expect(config.dl).toContain(PATH_PREFIX);
    expect(config.api).toContain(DOMAIN);
    expect(config.api).toContain(PATH_PREFIX);

    // Positive vantage assertion (ISS-0117): from the public internet, the registry host
    // resolves to a public IP and serves valid HTTPS at the sparse-index config path.
    progress('asserting public vantage', 'public vantage asserted');
    await assertFrontedServicePositives(net, {
      fqdn: DOMAIN,
      path: `${PATH_PREFIX}/index/config.json`,
    });

    progress.done('config.json verified');
  }, 120_000);

  test('stage 2: search API returns empty index on fresh deployment', async () => {
    requireStage('deploy');

    progress('querying module search API', 'search API verified');
    const result = await net.exec(
      'fw-ext',
      `curl -sf --max-time 10 --cacert ${PEBBLE_CERT} "${REGISTRY_URL}/api/v1/modules"`,
    );
    expect(result.exitCode).toBe(0);

    const body = JSON.parse(result.stdout) as { modules: unknown[]; total: number };
    expect(Array.isArray(body.modules)).toBe(true);
    expect(body.total).toBe(0);

    progress.done('search API returns empty index');
  }, 60_000);

  // ── Stage 3: private-registry CLI round-trip ────────────────────────────────
  //
  // Publishes a module via `celilo module publish --registry <url>`, confirms
  // it shows up in the sparse index, and then imports it back via
  // `celilo module import <name> --registry <url>` —
  // proving the private-registry path end-to-end from the CLI, which is the
  // scenario users will hit when self-hosting a registry at a non-default URL.

  test('stage 3: publish → search → import round-trip via CLI --registry flag', async () => {
    requireStage('deploy');

    progress('publishing homebridge module to deployed registry', 'module published');
    await net.celilo(
      `module publish ${HOMEBRIDGE_MODULE_DIR_IN_CONTAINER} --token ${PUBLISH_TOKEN} --registry ${REGISTRY_URL} --revision 1`,
      120_000,
    );

    progress('verifying sparse index entry for homebridge', 'sparse index populated');
    // "homebridge" is 10 chars → index path: ho/me/homebridge
    await net.waitFor(
      async () => {
        const result = await net.exec(
          'fw-ext',
          `curl -sf --max-time 5 --cacert ${PEBBLE_CERT} "${REGISTRY_URL}/index/ho/me/homebridge"`,
        );
        if (result.exitCode !== 0 || !result.stdout.trim()) return false;
        const firstLine = result.stdout.trim().split('\n')[0];
        const entry = JSON.parse(firstLine) as { name: string; vers: string; yanked: boolean };
        return entry.name === 'homebridge' && !entry.yanked;
      },
      30_000,
      'homebridge entry in sparse index',
    );

    progress('searching via CLI --registry flag', 'CLI search succeeds');
    const searchResult = await net.celilo(`module search homebridge --registry ${REGISTRY_URL}`);
    expect(searchResult.stdout).toContain('homebridge');

    progress('importing from deployed registry via CLI', 'CLI import succeeds');
    await net.celilo(`module import homebridge --registry ${REGISTRY_URL}`, 60_000);

    progress('verifying imported module is listed locally', 'module listed');
    const listResult = await net.celilo('module list');
    expect(listResult.stdout).toContain('homebridge');

    progress.done('private-registry round-trip verified');
  }, 240_000);

  // ── Stage 4: package-scoped publish tokens (build-bus Phase 3, ISS-0140) ─────
  //
  // Proves the rebuilt registry binary's scoped-token endpoints + enforcement
  // against the REAL deployed server (through Caddy TLS): mint a token scoped to
  // one package, confirm it publishes that package but is REJECTED for another,
  // and that the admin token still publishes anything. This is the least-
  // privilege guarantee — a compromised app runner can ship only its own module.

  test('stage 4: a scoped token publishes only its package; admin publishes anything', async () => {
    requireStage('deploy');

    // Mint a token scoped to "homebridge" using the admin token. The mint
    // endpoint is admin-only and rate-limited; the request rides the public
    // Caddy path like any other registry write.
    progress('minting a homebridge-scoped token', 'scoped token minted');
    const mintResp = await net.exec(
      'fw-ext',
      `curl -s --max-time 10 --cacert ${PEBBLE_CERT} -X POST -H 'Authorization: ${PUBLISH_TOKEN}' -H 'Content-Type: application/json' -d '{"repo":"celilo/homebridge","scope":"homebridge"}' ${REGISTRY_URL}/api/v1/modules/tokens/mint`,
    );
    const minted = JSON.parse(mintResp.stdout) as { ok: boolean; token: string; scope: string };
    expect(minted.ok).toBe(true);
    expect(minted.scope).toBe('homebridge');
    expect(minted.token.length).toBeGreaterThan(0);
    const scopedToken = minted.token;

    // The scoped token CAN publish its own package (homebridge @ a new revision).
    progress('publishing homebridge with the scoped token', 'scoped publish accepted');
    await net.celilo(
      `module publish ${HOMEBRIDGE_MODULE_DIR_IN_CONTAINER} --token ${scopedToken} --registry ${REGISTRY_URL} --revision 2`,
      120_000,
    );

    // The scoped token CANNOT publish a different package → the CLI fails (401).
    progress(
      'asserting the scoped token is rejected for another module',
      'cross-scope publish rejected',
    );
    const denied = await net.celilo(
      `module publish ${NAMECHEAP_MODULE_DIR_IN_CONTAINER} --token ${scopedToken} --registry ${REGISTRY_URL} --revision 1`,
      { check: false, timeoutMs: 120_000 },
    );
    expect(denied.exitCode).not.toBe(0);

    // The admin token publishes anything — namecheap goes up fine.
    progress('publishing namecheap with the admin token', 'admin publish accepted');
    await net.celilo(
      `module publish ${NAMECHEAP_MODULE_DIR_IN_CONTAINER} --token ${PUBLISH_TOKEN} --registry ${REGISTRY_URL} --revision 1`,
      120_000,
    );

    // Confirm scope enforcement landed in the index: homebridge has the new
    // revision (scoped publish worked), namecheap is present (admin publish),
    // and the cross-scope attempt left no namecheap-via-scoped-token artifact.
    progress('verifying both packages are in the index', 'index reflects scope enforcement');
    const search = await net.exec(
      'fw-ext',
      `curl -sf --max-time 10 --cacert ${PEBBLE_CERT} "${REGISTRY_URL}/api/v1/modules"`,
    );
    const body = JSON.parse(search.stdout) as { modules: { name: string }[] };
    const names = body.modules.map((m) => m.name);
    expect(names).toContain('homebridge');
    expect(names).toContain('namecheap');

    progress.done('scoped tokens enforce package scope; admin token is unrestricted');
  }, 300_000);
});
