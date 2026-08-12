/**
 * E2E test: celilo-website lands on a domain that is *not* the registrar's
 * canonical default. This is the regression guard for the multi-domain DDNS
 * bug fixed by the dns_registrar 4.0.0 cut (see
 * apps/celilo/designs/DNS_REGISTRAR_MULTI_DOMAIN.md).
 *
 * Topology: default — greenwave owns the WAN, fw-main is downstream with only
 * RFC1918 legs and delegates exposure upstream. The production shape.
 *   - namecheap.domains[0] = "iamtheinternet.org"
 *   - namecheap.domains[1] = "example.net"
 *   - caddy.hostnames covers both.
 *   - celilo-website's `domain` is example.net — the *non-canonical*
 *     domain. Under the old `primary_domain`-only flow, DDNS for this site
 *     never updated and ACME failed against the parking page.
 *
 * What this verifies:
 *   - Per-domain registerHost is wired up correctly: example.net's
 *     A record gets updated using the domain-specific DDNS password.
 *   - ACME succeeds against example.net, not just the canonical domain.
 *   - The site is reachable over HTTPS at example.net.
 */

import { afterAll, describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { network, progress } from '@celilo/e2e';
import type { NetworkHandle } from '@celilo/e2e/types';

const MODULE_DIR = join(import.meta.dir, '..');
const CANONICAL_DOMAIN = 'iamtheinternet.org';
// Second domain for the cross-domain scenario. We use example.net rather
// than celilo.computer because the e2e harness reserves celilo.computer
// for the public-registry hostname (management resolves it to the e2e
// registry container; see config/resolver/unbound.conf and
// config/routing/resolver-internal-routes.sh). Using a third domain keeps
// the test focused on multi-domain DDNS without colliding with the
// registry plumbing.
const SITE_DOMAIN = 'example.net';
const PEBBLE_CERT = '/usr/local/share/ca-certificates/pebble-acme-root.crt';

describe('celilo-website cross-domain deploy', () => {
  let net: NetworkHandle;
  let stageError: string | null = null;

  function requireStage(_label: string) {
    if (stageError) throw new Error(`Skipped — prior stage failed (${stageError})`);
  }

  afterAll(async () => {
    await net?.stop();
  });

  test('stage 1: deploy with website on non-canonical domain', async () => {
    try {
      net = await network().topology('default').dmz({ caddy: '10.226.10.10' }).start();

      progress('publishing celilo-website to e2e registry', 'module published');
      await net.publishModule(MODULE_DIR);

      // Honest model: the firewall provides the dmz zone before any dmz
      // service is placed.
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

      progress('configuring modules (cross-domain)', 'modules configured');
      // Per-domain DDNS passwords. The simulator's DDNS_PASSWORDS env
      // var (set in docker-compose.shared.yml) lists the expected values:
      // iamtheinternet.org=test123, example.net=test789. The managed
      // domain list is derived from these keys (namecheap 3.1.1+).
      await net.celilo(
        `module secret set namecheap ddns_passwords '${JSON.stringify({
          [CANONICAL_DOMAIN]: 'test123',
          [SITE_DOMAIN]: 'test789',
        })}'`,
      );
      await net.celilo('module config set caddy hostname www');
      // Both domains' apex are caddy hostnames — celilo-website registers
      // a route on SITE_DOMAIN's apex.
      await net.celilo(
        `module config set caddy hostnames '${JSON.stringify([
          `www.${CANONICAL_DOMAIN}`,
          SITE_DOMAIN,
        ])}'`,
      );
      await net.celilo(`module config set caddy acme_email admin@${CANONICAL_DOMAIN}`);
      await net.configureAcme();
      await net.celilo(`module config set celilo-website domain ${SITE_DOMAIN}`);

      progress('deploying namecheap', 'namecheap deployed');
      await net.celilo('module deploy namecheap');

      progress('deploying caddy', 'caddy deployed');
      await net.celilo('module deploy caddy', 180_000);

      progress('deploying celilo-website', 'celilo-website deployed');
      await net.celilo('module deploy celilo-website', 120_000);

      progress.done('all modules deployed');
    } catch (err) {
      stageError = err instanceof Error ? err.message : String(err);
      throw err;
    }
  }, 300_000);

  test('stage 2: DNS resolves for the non-canonical domain', async () => {
    requireStage('deploy');

    progress(`verifying DNS for ${SITE_DOMAIN}`, 'DNS resolves');
    await net.waitFor(
      async () => {
        const ip = await net.dig(SITE_DOMAIN);
        return ip.length > 0;
      },
      30_000,
      `DNS resolution for ${SITE_DOMAIN}`,
    );

    progress('verifying ACME certificate for non-canonical domain', 'certificate issued');
    await net.waitFor(
      async () => {
        const result = await net.exec(
          'caddy',
          `find /var/lib/caddy -name "*${SITE_DOMAIN}*.crt" 2>/dev/null`,
        );
        return result.stdout.trim().length > 0;
      },
      60_000,
      `ACME certificate for ${SITE_DOMAIN}`,
    );

    progress.done('DNS resolves and TLS cert issued for non-canonical domain');
  }, 120_000);

  test('stage 3: site is served over HTTPS at the non-canonical domain', async () => {
    requireStage('deploy');

    progress(`verifying HTTPS at https://${SITE_DOMAIN}/`, 'site responds');
    await net.waitFor(
      async () => {
        const result = await net.exec(
          'fw-ext',
          `curl -sf --max-time 5 --cacert ${PEBBLE_CERT} https://${SITE_DOMAIN}/ 2>&1`,
        );
        return result.exitCode === 0 && result.stdout.length > 0;
      },
      60_000,
      `HTTPS response from ${SITE_DOMAIN}`,
    );

    const page = await net.exec(
      'fw-ext',
      `curl -sf --max-time 10 --cacert ${PEBBLE_CERT} https://${SITE_DOMAIN}/`,
    );
    expect(page.exitCode).toBe(0);
    expect(page.stdout.toLowerCase()).toContain('celilo');

    progress.done('cross-domain site verified');
  }, 120_000);
});
