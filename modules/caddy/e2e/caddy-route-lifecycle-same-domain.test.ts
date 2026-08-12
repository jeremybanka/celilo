/**
 * E2E test: several public_web consumers on ONE caddy hostname, added and
 * removed independently.
 *
 * The bug this guards: `module remove <consumer>` deleted the module's
 * `web_routes` rows through the FK cascade on `modules.id` and emitted NO
 * `public_web.routes_changed`, so caddy never reconciled. The rendered
 * Caddyfile kept a site block for a module that no longer existed and
 * `/srv/www/<slug>` was orphaned. The mirror-image bug: removing and
 * redeploying caddy destroyed `/srv/www` while the consumers' route rows
 * survived, so the rebuilt caddy served `root * /srv/www/<slug>` for
 * directories that were gone and every site 404'd.
 *
 * Neither could be tested before, because celilo-website was the only
 * static-site module — one site can't answer "does removing / break /foo?".
 * hello-foo and hello-bar exist for exactly this.
 *
 * Topology: default — greenwave owns the WAN, fw-main is downstream with only
 * RFC1918 legs and delegates exposure upstream. The production shape.
 *   fw-main  10.226.1.254   iptables NAT + external routing
 *   caddy    10.226.10.10      DMZ, serves all three sites
 *
 * Layout under test — three independent routes, one hostname:
 *   https://iamtheinternet.org/       celilo-website
 *   https://iamtheinternet.org/foo/   hello-foo
 *   https://iamtheinternet.org/bar/   hello-bar
 *
 * Stages are cumulative against ONE network: standing up the topology and
 * issuing the cert is the expensive part, and the scenarios build on each
 * other. A failed stage marks the rest "skipped" rather than cascading.
 */

import { afterAll, describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { assertFrontedServicePositives, network, progress } from '@celilo/e2e';
import type { NetworkHandle } from '@celilo/e2e/types';

const MODULES_DIR = join(import.meta.dir, '..', '..');
const WEBSITE_DIR = join(MODULES_DIR, 'celilo-website');
const FOO_DIR = join(MODULES_DIR, 'hello-foo');
const BAR_DIR = join(MODULES_DIR, 'hello-bar');

const DOMAIN = 'iamtheinternet.org';
const PEBBLE_CERT = '/usr/local/share/ca-certificates/pebble-acme-root.crt';
const CADDYFILE = '/etc/caddy/Caddyfile';

// generateStaticBlock renders subpath routes as `handle_path /foo/*`, which
// matches `/foo/` and below but NOT a bare `/foo`. Always probe with the
// trailing slash.
const FOO_URL = '/foo/';
const BAR_URL = '/bar/';

describe('caddy multi-route lifecycle (one hostname)', () => {
  let net: NetworkHandle;
  let stageError: string | null = null;

  function requireStage(_label: string) {
    if (stageError) throw new Error(`Skipped — prior stage failed (${stageError})`);
  }

  /** Body of an HTTPS GET as the public internet sees it. */
  async function body(path: string): Promise<string> {
    const result = await net.exec(
      'fw-ext',
      `curl -s --max-time 10 --cacert ${PEBBLE_CERT} https://${DOMAIN}${path}`,
    );
    return result.stdout;
  }

  /** HTTP status of an HTTPS GET as the public internet sees it. */
  async function status(path: string): Promise<number> {
    const result = await net.exec(
      'fw-ext',
      `curl -s -o /dev/null -w '%{http_code}' --max-time 10 --cacert ${PEBBLE_CERT} https://${DOMAIN}${path}`,
    );
    return Number(result.stdout.trim());
  }

  /** Poll until `path` serves a body containing `needle`. */
  async function waitForContent(path: string, needle: string, timeoutMs = 60_000) {
    await net.waitFor(
      async () => (await body(path)).toLowerCase().includes(needle.toLowerCase()),
      timeoutMs,
      `https://${DOMAIN}${path} to serve "${needle}"`,
    );
  }

  /** The live Caddyfile on the caddy host — the reconcile's actual output. */
  async function caddyfile(): Promise<string> {
    const result = await net.exec('caddy', `cat ${CADDYFILE} 2>/dev/null || true`);
    return result.stdout;
  }

  async function assetDirExists(slug: string): Promise<boolean> {
    const result = await net.exec('caddy', `test -d /srv/www/${slug} && echo present || echo gone`);
    return result.stdout.trim() === 'present';
  }

  async function configureFoo() {
    await net.celilo(`module config set hello-foo domain ${DOMAIN}`);
    await net.celilo('module config set hello-foo path /foo');
  }

  async function configureBar() {
    await net.celilo(`module config set hello-bar domain ${DOMAIN}`);
    await net.celilo('module config set hello-bar path /bar');
  }

  async function configureCaddy() {
    await net.celilo('module config set caddy hostname www');
    // Both the www host and the apex — every route in this test lands on the
    // apex, and pre-staging the list keeps the cross-module ensure interview
    // from firing mid-deploy.
    await net.celilo(
      `module config set caddy hostnames '${JSON.stringify([`www.${DOMAIN}`, DOMAIN])}'`,
    );
    await net.celilo(`module config set caddy acme_email admin@${DOMAIN}`);
    await net.configureAcme();
  }

  afterAll(async () => {
    await net?.stop();
  });

  // ── Stage 1: three sites on one hostname ───────────────────────────────────

  test('stage 1: deploy celilo-website, hello-foo and hello-bar on one hostname', async () => {
    try {
      net = await network()
        .topology('default')
        .dmz({ caddy: '10.226.10.10' })
        .observe('publicInternet')
        .start();

      progress('publishing modules to e2e registry', 'modules published');
      await net.publishModule(WEBSITE_DIR);
      await net.publishModule(FOO_DIR);
      await net.publishModule(BAR_DIR);

      progress('deploying firewall (provides dmz)', 'firewall deployed');
      await net.deployFirewall({ zones: ['dmz'] });

      // The UPSTREAM firewall. On the `default` topology fw-main holds only RFC1918
      // legs and owns no external edge, so `exposeService` delegates the public half
      // to greenwave — the box that actually knows the fleet's address.
      await net.deployGreenwave();

      progress('adding machines', 'machines added');
      await net.celilo('machine add 10.226.10.10 --ssh-user root');

      progress('importing modules', 'modules imported');
      await net.celilo('module import namecheap');
      await net.celilo('module import caddy');
      await net.celilo('module import celilo-website');
      await net.celilo('module import hello-foo');
      await net.celilo('module import hello-bar');

      progress('configuring modules', 'modules configured');
      await net.celilo(
        `module secret set namecheap ddns_passwords '${JSON.stringify({ [DOMAIN]: 'test123' })}'`,
      );
      await configureCaddy();
      await net.celilo(`module config set celilo-website domain ${DOMAIN}`);
      await configureFoo();
      await configureBar();

      progress('deploying namecheap', 'namecheap deployed');
      await net.celilo('module deploy namecheap');

      progress('deploying caddy', 'caddy deployed');
      await net.celilo('module deploy caddy', 180_000);

      progress('deploying celilo-website (/)', 'celilo-website deployed');
      await net.celilo('module deploy celilo-website', 120_000);

      progress('deploying hello-foo (/foo)', 'hello-foo deployed');
      await net.celilo('module deploy hello-foo', 120_000);

      progress('deploying hello-bar (/bar)', 'hello-bar deployed');
      await net.celilo('module deploy hello-bar', 120_000);

      progress('verifying all three sites', 'all three sites serving');
      await waitForContent('/', 'celilo');
      await waitForContent(FOO_URL, 'hello foo');
      await waitForContent(BAR_URL, 'hello bar');

      progress('asserting public vantage', 'public vantage asserted');
      await assertFrontedServicePositives(net, { fqdn: DOMAIN });

      progress.done('three independent routes serving on one hostname');
    } catch (err) {
      stageError = err instanceof Error ? err.message : String(err);
      throw err;
    }
  }, 300_000);

  // ── Stage 2: remove the root site, subpaths survive ────────────────────────

  test('stage 2: removing celilo-website leaves /foo and /bar serving', async () => {
    requireStage('deploy');

    // Pre-assert the root block IS present, so the post-remove check can't
    // pass vacuously.
    expect(await caddyfile()).toContain('/srv/www/celilo-website');
    expect(await assetDirExists('celilo-website')).toBe(true);

    progress('removing celilo-website', 'celilo-website removed');
    await net.celilo('module remove celilo-website --force');

    // The reconcile is what this whole test exists for: caddy must have
    // re-rendered WITHOUT the removed module's block.
    progress('asserting the root block is gone from the Caddyfile', 'root block gone');
    await net.waitFor(
      async () => !(await caddyfile()).includes('/srv/www/celilo-website'),
      30_000,
      'celilo-website block to disappear from the Caddyfile',
    );

    progress('asserting the asset root was reclaimed', 'asset root reclaimed');
    expect(await assetDirExists('celilo-website')).toBe(false);

    progress('asserting siblings still serve', 'siblings still serving');
    expect((await body(FOO_URL)).toLowerCase()).toContain('hello foo');
    expect((await body(BAR_URL)).toLowerCase()).toContain('hello bar');
    expect(await assetDirExists('foo')).toBe(true);
    expect(await assetDirExists('bar')).toBe(true);

    // The root no longer serves the removed site.
    expect((await body('/')).toLowerCase()).not.toContain('celilo');

    progress.done('root removed, subpaths unaffected');
  }, 120_000);

  // ── Stage 3: remove one subpath, the other survives ────────────────────────

  test('stage 3: removing hello-bar leaves /foo serving', async () => {
    requireStage('deploy');

    progress('removing hello-bar', 'hello-bar removed');
    await net.celilo('module remove hello-bar --force');

    progress('asserting the /bar block is gone', '/bar block gone');
    await net.waitFor(
      async () => !(await caddyfile()).includes('/srv/www/bar'),
      30_000,
      'hello-bar block to disappear from the Caddyfile',
    );

    expect(await assetDirExists('bar')).toBe(false);
    // The sibling's asset root must NOT be collateral damage.
    expect(await assetDirExists('foo')).toBe(true);

    expect((await body(FOO_URL)).toLowerCase()).toContain('hello foo');
    expect((await body(BAR_URL)).toLowerCase()).not.toContain('hello bar');

    progress.done('one subpath removed, the other unaffected');
  }, 120_000);

  // ── Stage 4: re-deploy the removed subpath ─────────────────────────────────

  test('stage 4: re-deploying hello-bar restores /bar without disturbing /foo', async () => {
    requireStage('deploy');

    progress('re-importing hello-bar', 'hello-bar re-imported');
    await net.celilo('module import hello-bar');
    await configureBar();

    progress('re-deploying hello-bar', 'hello-bar re-deployed');
    await net.celilo('module deploy hello-bar', 120_000);

    progress('asserting /bar is back', '/bar restored');
    await waitForContent(BAR_URL, 'hello bar');

    progress('asserting /foo is untouched', '/foo untouched');
    expect((await body(FOO_URL)).toLowerCase()).toContain('hello foo');

    progress.done('remove + re-deploy round-trip restored the route');
  }, 180_000);

  // ── Stage 5: re-deploying an installed consumer is idempotent ──────────────

  test('stage 5: re-deploying hello-foo does not duplicate its route', async () => {
    requireStage('deploy');

    progress('re-deploying hello-foo with no removal', 'hello-foo re-deployed');
    await net.celilo('module deploy hello-foo', 120_000);

    // A duplicated route would render a second `root * /srv/www/foo` block.
    progress('asserting exactly one /foo block', 'no duplicate route');
    const rendered = await caddyfile();
    const fooBlocks = rendered.split('/srv/www/foo').length - 1;
    expect(fooBlocks).toBe(1);

    expect((await body(FOO_URL)).toLowerCase()).toContain('hello foo');
    expect((await body(BAR_URL)).toLowerCase()).toContain('hello bar');

    progress.done('idempotent re-deploy left the route table unchanged');
  }, 180_000);

  // ── Stage 6: redeploy the provider under live consumers ────────────────────

  test('stage 6: redeploying caddy keeps every consumer site serving', async () => {
    requireStage('deploy');

    // NOT a remove + redeploy: celilo's dependents pre-flight (module-remove.ts)
    // refuses to remove a provider while modules depend on its capabilities, and
    // `--force` deliberately does NOT bypass that. Redeploying in place is the
    // operation an operator actually performs on a live caddy.
    //
    // This is the ISS-0032 outage shape: caddy's own deploy re-renders the whole
    // Caddyfile, and before the route table became its source of truth it
    // rendered every live site as a placeholder. The consumers' routes must
    // survive the provider's redeploy and keep serving their own content.
    progress('redeploying caddy under live consumers', 'caddy redeployed');
    await net.celilo('module deploy caddy', 240_000);

    progress('asserting both consumer sites still serve', 'consumer sites intact');
    await waitForContent(FOO_URL, 'hello foo', 90_000);
    await waitForContent(BAR_URL, 'hello bar', 90_000);

    expect(await status(FOO_URL)).toBe(200);
    expect(await status(BAR_URL)).toBe(200);

    // Both blocks are still rendered from web_routes — not collapsed into the
    // route-less default handler.
    const rendered = await caddyfile();
    expect(rendered).toContain('/srv/www/foo');
    expect(rendered).toContain('/srv/www/bar');
    expect((await body('/')).includes('Caddy reverse proxy is running')).toBe(false);

    progress.done('provider redeploy left every consumer route serving');
  }, 300_000);

  // ── Stage 7: remove the last consumers ─────────────────────────────────────

  test('stage 7: removing the last consumers leaves caddy healthy', async () => {
    requireStage('deploy');

    progress('removing the remaining consumers', 'consumers removed');
    await net.celilo('module remove hello-foo --force');
    await net.celilo('module remove hello-bar --force');

    progress('asserting caddy is still running', 'caddy still running');
    const svc = await net.exec('caddy', 'systemctl is-active caddy 2>&1 || true');
    expect(svc.stdout.trim()).toBe('active');

    // With no routes left, the apex falls back to caddy's configured
    // hostnames and gets the route-less default handler — it must NOT still
    // be serving the removed sites, and the reconcile must NOT have failed.
    progress('asserting the apex serves the default handler', 'default handler serving');
    await net.waitFor(
      async () => (await body('/')).includes('Caddy reverse proxy is running'),
      60_000,
      'apex to fall back to the default handler',
    );

    expect((await body(FOO_URL)).toLowerCase()).not.toContain('hello foo');
    expect((await body(BAR_URL)).toLowerCase()).not.toContain('hello bar');
    expect(await assetDirExists('foo')).toBe(false);
    expect(await assetDirExists('bar')).toBe(false);

    progress.done('last-route removal left caddy healthy');
  }, 180_000);
});
