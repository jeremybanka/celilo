/**
 * E2E test: caddy deploys with multiple hostnames and the on_install
 * hook actually waits for ACME certs on every one before reporting
 * success.
 *
 * Regression guard for two production bugs that compounded in the
 * lunacycle deploy on 2026-04-29:
 *
 *  1. `certExistsForHostname` polled `/var/lib/caddy/.local/share/...`
 *     but the apt-installed caddy on Ubuntu stores its data under
 *     `/home/caddy/.local/share/...`. Every poll returned false, so
 *     after 90s the loop gave up.
 *
 *  2. The timeout was logged as `logger.warn` and the hook returned
 *     success, leaving caddy in VERIFIED state with no cert for any
 *     of its configured hostnames. Downstream consumers (and users)
 *     hit `tlsv1 alert internal_error` on https://<host>/.
 *
 * The fix:
 *   - cert path uses `~caddy/.local/share/caddy/...` so the remote
 *     bash resolves the right home dir per distro.
 *   - polling timeout throws instead of warning, surfacing the
 *     failure so deploys don't claim VERIFIED with broken TLS.
 *
 * What this test enforces:
 *   - With two hostnames configured on caddy, both certs are issued
 *     within the on_install ACME wait (otherwise the deploy throws).
 *   - HTTPS works for both hostnames from the public internet.
 *
 * Topology: default — greenwave owns the WAN, fw-main delegates upstream (the
 * production shape). Two distinct DNS labels
 * under the same registrar zone exercise the multi-host Caddyfile
 * path that motivates the cert-detection wait loop.
 */

import { afterAll, describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { assertFrontedHostnames, progress } from '@celilo/e2e';
import { CADDY_DEPLOYMENT } from '@celilo/e2e/fixtures';
import type { NetworkHandle } from '@celilo/e2e/types';

const CADDY_MODULE_DIR = join(import.meta.dir, '..');
const DOMAIN = 'iamtheinternet.org';
const HOSTNAMES = [`www.${DOMAIN}`, `auth.${DOMAIN}`];
const PEBBLE_CERT = '/usr/local/share/ca-certificates/pebble-acme-root.crt';

describe('caddy multi-hostname deploy', () => {
  let net: NetworkHandle;

  afterAll(async () => {
    await net?.stop();
  });

  test('issues ACME certs for every configured hostname', async () => {
    net = await CADDY_DEPLOYMENT().topology('default').observe('publicInternet').start();

    // Publish the local caddy source — without this the test pulls the
    // last-published version from the e2e registry, missing the very
    // setup-network change we're trying to regression-test.
    progress('publishing local caddy to e2e registry', 'caddy published');
    await net.publishModule(CADDY_MODULE_DIR);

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

    progress('configuring modules', 'modules configured');
    await net.celilo(
      `module secret set namecheap ddns_passwords '${JSON.stringify({ [DOMAIN]: 'test123' })}'`,
    );
    await net.celilo('module config set caddy hostname www');
    await net.celilo(`module config set caddy hostnames '${JSON.stringify(HOSTNAMES)}'`);
    await net.celilo(`module config set caddy acme_email admin@${DOMAIN}`);
    await net.configureAcme();

    progress('deploying namecheap', 'namecheap deployed');
    await net.celilo('module deploy namecheap');

    // Caddy's on_install waits for ACME certs on every hostname and
    // throws if any are still pending at the end of the budget. A
    // successful deploy here is the load-bearing assertion: it means
    // the polling found `<hostname>/<hostname>.crt` for both
    // hostnames at the right path. Before the ~caddy fix, deploying
    // would either hang past the budget or — under the old
    // warn-on-timeout behavior — succeed with no certs. Both modes
    // are caught here.
    progress('deploying caddy with two hostnames', 'caddy deployed');
    await net.celilo('module deploy caddy', 240_000);

    // Verify the cert files actually landed where the poll looked.
    // This is belt-and-suspenders: if the deploy succeeded but the
    // cert is somehow at a different location, that'd indicate a new
    // path drift the unit test didn't catch.
    progress('verifying cert files exist on caddy', 'cert files present');
    for (const hostname of HOSTNAMES) {
      const probe = await net.exec(
        'caddy',
        `ls ~caddy/.local/share/caddy/certificates/*/${hostname}/${hostname}.crt 2>/dev/null | head -1`,
      );
      expect(probe.stdout.trim()).toContain(`${hostname}.crt`);
    }

    progress('verifying HTTPS from public internet', 'HTTPS verified for both hostnames');
    for (const hostname of HOSTNAMES) {
      await net.waitFor(
        async () => {
          const result = await net.exec(
            'fw-ext',
            `curl -sf --max-time 5 --cacert ${PEBBLE_CERT} https://${hostname}/ 2>&1`,
          );
          return result.stdout.includes('Caddy reverse proxy is running');
        },
        30_000,
        `HTTPS response from ${hostname}`,
      );
    }

    // Positive vantage assertion (ISS-0117): from the public internet, every fronted hostname
    // resolves to a public IP and serves valid HTTPS.
    progress('asserting public vantage for all hostnames', 'public vantage asserted');
    await assertFrontedHostnames(net, HOSTNAMES, {});

    progress.done('multi-hostname caddy verified end-to-end');
  }, 360_000);
});
