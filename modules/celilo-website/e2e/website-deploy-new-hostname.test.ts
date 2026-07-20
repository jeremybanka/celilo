/**
 * E2E recurrence gate for #328 / NEW_HOSTNAME_WIRING (ce-di8).
 *
 * Publishes a static site on a NEW public hostname that is *not* one of
 * caddy's base `hostnames` — the site's hostname is introduced purely by the
 * consumer's `register_route` (public_web), which now owns the public wiring
 * (D1/B1: register the public A record → firewall external IP; B3: set it
 * before the ACME wait). This is the exact case that used to deploy
 * "served but silently unreachable": no public DNS record, no cert, https
 * times out. It must now be reachable from a SINGLE `module deploy`.
 *
 * Distinct from website-deploy-simple/cross-domain: those pre-stage the
 * site's hostname into `caddy.hostnames`, so caddy's on_install registers it.
 * Here `nexus.<domain>` is deliberately absent from `caddy.hostnames` — it is
 * a sub-domain under the registrar-managed zone (`iamtheinternet.org`) but a
 * hostname caddy never knew about. The only thing that makes it public is the
 * register_route path under test.
 *
 * Topology: direct-internet (fw-main only, no greenwave).
 *   caddy 10.0.10.10 (DMZ) — base hostname www.iamtheinternet.org.
 *   site  nexus.iamtheinternet.org — new hostname, not a caddy base hostname.
 *
 * Asserts, from ONE deploy:
 *   - the single `module deploy celilo-website` succeeds (its own health_check
 *     retries https://nexus/ for 45s, so success ⇒ DNS+cert+HTTPS converged),
 *   - the new hostname's public DNS resolves to the firewall external IP — a
 *     public address, not an internal/DMZ leak (D1/B1),
 *   - from the public-internet vantage the name resolves public and serves
 *     valid HTTPS with a real (Pebble) cert.
 */

import { afterAll, describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { assertFrontedServicePositives, classifyIp, network, progress } from '@celilo/e2e';
import type { NetworkHandle } from '@celilo/e2e/types';

const MODULE_DIR = join(import.meta.dir, '..');
const DOMAIN = 'iamtheinternet.org';
// The NEW public hostname: a sub-domain under the managed zone that is NOT in
// caddy.hostnames. Reaching it publicly depends entirely on register_route.
const NEW_HOST = `nexus.${DOMAIN}`;
const PEBBLE_CERT = '/usr/local/share/ca-certificates/pebble-acme-root.crt';

describe('celilo-website deploy on a NEW public hostname', () => {
  let net: NetworkHandle;
  let stageError: string | null = null;

  function requireStage() {
    if (stageError) throw new Error(`Skipped — prior stage failed (${stageError})`);
  }

  afterAll(async () => {
    await net?.stop();
  });

  test('stage 1: one deploy wires the full public path for the new hostname', async () => {
    try {
      net = await network()
        .topology('direct-internet')
        .dmz({ caddy: '10.0.10.10' })
        .observe('publicInternet')
        .start();

      progress('publishing celilo-website to e2e registry', 'module published');
      await net.publishModule(MODULE_DIR);

      progress('deploying firewall (provides dmz)', 'firewall deployed');
      await net.deployFirewall({ zones: ['dmz'] });

      progress('adding machines', 'machines added');
      await net.celilo('machine add 10.0.10.10 --ssh-user root');

      progress('importing modules', 'modules imported');
      await net.celilo('module import namecheap');
      await net.celilo('module import caddy');
      await net.celilo('module import celilo-website');

      progress('configuring modules', 'modules configured');
      await net.celilo(
        `module secret set namecheap ddns_passwords '${JSON.stringify({ [DOMAIN]: 'test123' })}'`,
      );
      await net.celilo('module config set caddy hostname www');
      // Deliberately NOT including NEW_HOST — caddy's base set is www only.
      // The site's hostname must come in through register_route.
      await net.celilo(`module config set caddy hostnames '["www.${DOMAIN}"]'`);
      await net.celilo(`module config set caddy acme_email admin@${DOMAIN}`);
      await net.configureAcme();
      await net.celilo(`module config set celilo-website domain ${NEW_HOST}`);

      progress('deploying namecheap', 'namecheap deployed');
      await net.celilo('module deploy namecheap');

      progress('deploying caddy', 'caddy deployed');
      await net.celilo('module deploy caddy', 180_000);

      // The load-bearing assertion: a SINGLE deploy of the site on a hostname
      // caddy never knew about. celilo-website's health_check retries
      // https://nexus/ for 45s, so this call only returns success once the
      // public A record + ACME cert + HTTPS have all converged. Before B1–B3
      // this deploy failed (no public record → cert never validated).
      progress('deploying celilo-website on the new hostname', 'celilo-website deployed');
      await net.celilo('module deploy celilo-website', 120_000);

      progress.done('all modules deployed');
    } catch (err) {
      stageError = err instanceof Error ? err.message : String(err);
      throw err;
    }
  }, 300_000);

  test('stage 2: new hostname public DNS → firewall external IP (not an internal leak)', async () => {
    requireStage();

    progress(`resolving ${NEW_HOST}`, 'resolves to a public IP');
    // register_route (D1/B1) points the public A record at the firewall's
    // external IP — a public address. A private/segmented-zone answer here
    // would be the "internal leak" the design forbids (public DNS must never
    // serve an RFC1918 address).
    const ip = await net.dig(NEW_HOST);
    expect(ip.length).toBeGreaterThan(0);
    expect(classifyIp(ip)).toEqual({ kind: 'public' });

    progress.done(`${NEW_HOST} resolves to a public (firewall external) IP`);
  }, 60_000);

  test('stage 3: new hostname serves valid HTTPS from the public internet', async () => {
    requireStage();

    // Public vantage: the name resolves to a public IP and serves valid HTTPS
    // with a real (Pebble) cert — the full public path, from one deploy.
    progress('asserting public vantage', 'public vantage asserted');
    await assertFrontedServicePositives(net, { fqdn: NEW_HOST, expectCA: 'Pebble' });

    progress('verifying site content', 'content verified');
    const page = await net.exec(
      'fw-ext',
      `curl -sf --max-time 10 --cacert ${PEBBLE_CERT} https://${NEW_HOST}/`,
    );
    expect(page.exitCode).toBe(0);
    expect(page.stdout.toLowerCase()).toContain('celilo');

    progress.done('new-hostname site verified end-to-end');
  }, 120_000);
});
