/**
 * E2E test: route removal is scoped to ONE hostname.
 *
 * Companion to caddy-route-lifecycle.test.ts, which puts every route on one
 * hostname. This one splits them across two managed domains and removes a
 * consumer from the second — the failure mode being guarded is a reconcile
 * that re-renders the whole Caddyfile (which it does, by design) and takes
 * out an unrelated hostname's routes or cert along with the removed one.
 *
 * Topology: default — greenwave owns the WAN, fw-main is downstream with only
 * RFC1918 legs and delegates exposure upstream. The production shape.
 *   fw-main  10.226.1.254   iptables NAT + external routing
 *   caddy    10.226.10.10      DMZ, serves both domains
 *
 * Layout under test:
 *   https://iamtheinternet.org/       celilo-website   (untouched throughout)
 *   https://example.net/foo/          hello-foo        (removed in stage 2)
 *   https://example.net/bar/          hello-bar        (must survive)
 *
 * example.net rather than celilo.computer: the harness reserves
 * celilo.computer for the public-registry hostname (management resolves it to
 * the e2e registry container), so using it here would collide with the
 * registry plumbing. Both domains' DDNS passwords come from the simulator's
 * DDNS_PASSWORDS env var in docker-compose.shared.yml.
 */

import { afterAll, describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { network, progress } from '@celilo/e2e';
import type { NetworkHandle } from '@celilo/e2e/types';

const MODULES_DIR = join(import.meta.dir, '..', '..');
const WEBSITE_DIR = join(MODULES_DIR, 'celilo-website');
const FOO_DIR = join(MODULES_DIR, 'hello-foo');
const BAR_DIR = join(MODULES_DIR, 'hello-bar');

const WEBSITE_DOMAIN = 'iamtheinternet.org';
const SITES_DOMAIN = 'example.net';
const PEBBLE_CERT = '/usr/local/share/ca-certificates/pebble-acme-root.crt';
const CADDYFILE = '/etc/caddy/Caddyfile';

// Subpath routes render as `handle_path /foo/*` — probe with the trailing slash.
const FOO_URL = '/foo/';
const BAR_URL = '/bar/';

describe('caddy route lifecycle across two hostnames', () => {
  let net: NetworkHandle;
  let stageError: string | null = null;

  function requireStage(_label: string) {
    if (stageError) throw new Error(`Skipped — prior stage failed (${stageError})`);
  }

  async function body(domain: string, path: string): Promise<string> {
    const result = await net.exec(
      'fw-ext',
      `curl -s --max-time 10 --cacert ${PEBBLE_CERT} https://${domain}${path}`,
    );
    return result.stdout;
  }

  async function waitForContent(domain: string, path: string, needle: string, timeoutMs = 60_000) {
    await net.waitFor(
      async () => (await body(domain, path)).toLowerCase().includes(needle.toLowerCase()),
      timeoutMs,
      `https://${domain}${path} to serve "${needle}"`,
    );
  }

  async function caddyfile(): Promise<string> {
    const result = await net.exec('caddy', `cat ${CADDYFILE} 2>/dev/null || true`);
    return result.stdout;
  }

  async function certExistsFor(domain: string): Promise<boolean> {
    const result = await net.exec(
      'caddy',
      `find /var/lib/caddy -name "*${domain}*.crt" 2>/dev/null | head -1`,
    );
    return result.stdout.trim().length > 0;
  }

  afterAll(async () => {
    await net?.stop();
  });

  // ── Stage 1: three routes across two hostnames ─────────────────────────────

  test('stage 1: deploy the website on one domain and both hello sites on another', async () => {
    try {
      net = await network().topology('default').dmz({ caddy: '10.226.10.10' }).start();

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

      progress('configuring modules (two domains)', 'modules configured');
      // The managed-domain list is derived from these keys (namecheap 3.1.1+).
      await net.celilo(
        `module secret set namecheap ddns_passwords '${JSON.stringify({
          [WEBSITE_DOMAIN]: 'test123',
          [SITES_DOMAIN]: 'test789',
        })}'`,
      );
      await net.celilo('module config set caddy hostname www');
      await net.celilo(
        `module config set caddy hostnames '${JSON.stringify([
          `www.${WEBSITE_DOMAIN}`,
          WEBSITE_DOMAIN,
          SITES_DOMAIN,
        ])}'`,
      );
      await net.celilo(`module config set caddy acme_email admin@${WEBSITE_DOMAIN}`);
      await net.configureAcme();

      await net.celilo(`module config set celilo-website domain ${WEBSITE_DOMAIN}`);
      await net.celilo(`module config set hello-foo domain ${SITES_DOMAIN}`);
      await net.celilo('module config set hello-foo path /foo');
      await net.celilo(`module config set hello-bar domain ${SITES_DOMAIN}`);
      await net.celilo('module config set hello-bar path /bar');

      progress('deploying namecheap', 'namecheap deployed');
      await net.celilo('module deploy namecheap');

      progress('deploying caddy', 'caddy deployed');
      await net.celilo('module deploy caddy', 180_000);

      progress('deploying celilo-website', 'celilo-website deployed');
      await net.celilo('module deploy celilo-website', 120_000);

      progress('deploying hello-foo', 'hello-foo deployed');
      await net.celilo('module deploy hello-foo', 120_000);

      progress('deploying hello-bar', 'hello-bar deployed');
      await net.celilo('module deploy hello-bar', 120_000);

      progress('verifying both domains serve', 'both domains serving');
      await waitForContent(WEBSITE_DOMAIN, '/', 'celilo');
      await waitForContent(SITES_DOMAIN, FOO_URL, 'hello foo');
      await waitForContent(SITES_DOMAIN, BAR_URL, 'hello bar');

      progress.done('three routes serving across two hostnames');
    } catch (err) {
      stageError = err instanceof Error ? err.message : String(err);
      throw err;
    }
  }, 300_000);

  // ── Stage 2: remove one route, the other hostname is untouched ─────────────

  test('stage 2: removing hello-foo leaves /bar and the other domain serving', async () => {
    requireStage('deploy');

    expect(await caddyfile()).toContain('/srv/www/foo');

    progress('removing hello-foo', 'hello-foo removed');
    await net.celilo('module remove hello-foo --force');

    progress('asserting the /foo block is gone', '/foo block gone');
    await net.waitFor(
      async () => !(await caddyfile()).includes('/srv/www/foo'),
      30_000,
      'hello-foo block to disappear from the Caddyfile',
    );

    progress('asserting the same-hostname sibling survives', '/bar survives');
    expect((await body(SITES_DOMAIN, BAR_URL)).toLowerCase()).toContain('hello bar');

    progress('asserting the other hostname is untouched', 'other hostname untouched');
    expect((await body(WEBSITE_DOMAIN, '/')).toLowerCase()).toContain('celilo');

    expect((await body(SITES_DOMAIN, FOO_URL)).toLowerCase()).not.toContain('hello foo');

    progress.done('removal scoped to one route on one hostname');
  }, 120_000);

  // ── Stage 3: the untouched hostname keeps its cert and DNS ─────────────────

  test('stage 3: the untouched domain keeps its certificate and DNS record', async () => {
    requireStage('deploy');

    progress('asserting the untouched domain still has a cert', 'cert intact');
    expect(await certExistsFor(WEBSITE_DOMAIN)).toBe(true);

    progress('asserting public DNS still resolves for both domains', 'DNS intact');
    expect((await net.dig(WEBSITE_DOMAIN)).length).toBeGreaterThan(0);
    expect((await net.dig(SITES_DOMAIN)).length).toBeGreaterThan(0);

    // The full Caddyfile rewrite must still carry both hostnames' site blocks.
    const rendered = await caddyfile();
    expect(rendered).toContain(WEBSITE_DOMAIN);
    expect(rendered).toContain(SITES_DOMAIN);

    progress.done('cross-domain state survived the removal');
  }, 120_000);
});
