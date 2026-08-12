/**
 * E2E test: `module remove caddy` cleanly tears down everything caddy
 * deployed, and a subsequent `module deploy caddy` succeeds from a clean
 * slate.
 *
 * Regression guard for T1c in packages/e2e/E2E_TEST_UPDATES.md. Before
 * T1a–T1c landed:
 *   - `module remove` never invoked `on_uninstall` (T1a fixed)
 *   - caddy had no teardown script — DNAT rules orphaned on fw-main
 *     forever, certs and Caddyfile lingered (T1b fixed)
 *   - we had no e2e proof that uninstall + redeploy is symmetric
 *
 * This test deploys caddy on the default (two-hop) topology,
 * verifies HTTPS works, removes caddy with --force (skipping the
 * non-TTY confirmation prompt for hook failures), asserts the side
 * effects from setup-network.ts have been reversed, then redeploys
 * and asserts HTTPS works again.
 */

import { afterAll, describe, expect, test } from 'bun:test';
import { assertFrontedServicePositives, network, progress } from '@celilo/e2e';
import type { NetworkHandle } from '@celilo/e2e/types';

const PEBBLE_CERT = '/usr/local/share/ca-certificates/pebble-acme-root.crt';

describe('caddy uninstall round-trip', () => {
  let net: NetworkHandle;
  let stageError: string | null = null;

  function requireStage(_label: string) {
    if (stageError) throw new Error(`Skipped — prior stage failed (${stageError})`);
  }

  afterAll(async () => {
    await net?.stop();
  });

  // ── Stage 1: deploy ────────────────────────────────────────────────────────
  test('stage 1: deploy caddy and verify HTTPS', async () => {
    try {
      net = await network()
        .topology('default')
        .dmz({ caddy: '10.226.10.10' })
        .observe('publicInternet')
        .start();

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
        `module secret set namecheap ddns_passwords '{"iamtheinternet.org":"test123"}'`,
      );
      await net.celilo('module config set caddy hostname www');
      await net.celilo(`module config set caddy hostnames '["www.iamtheinternet.org"]'`);
      await net.configureAcme();
      await net.celilo('module config set caddy acme_email admin@iamtheinternet.org');

      progress('deploying namecheap', 'namecheap deployed');
      await net.celilo('module deploy namecheap');

      progress('deploying caddy', 'caddy deployed');
      await net.celilo('module deploy caddy', 180_000);

      progress('verifying HTTPS from internet', 'HTTPS verified');
      await net.waitFor(
        async () => {
          const result = await net.exec(
            'fw-ext',
            `curl -sf --max-time 5 --cacert ${PEBBLE_CERT} https://www.iamtheinternet.org 2>&1`,
          );
          return result.stdout.includes('Caddy reverse proxy is running');
        },
        60_000,
        'HTTPS response from www.iamtheinternet.org',
      );

      // Positive vantage assertion (ISS-0117): the internet resolves the name to a public
      // IP and serves valid HTTPS while caddy is deployed (the post-uninstall reversal is
      // checked in stage 2).
      progress('asserting public vantage', 'public vantage asserted');
      await assertFrontedServicePositives(net, { fqdn: 'www.iamtheinternet.org' });

      progress.done('caddy deployed and serving HTTPS');
    } catch (err) {
      stageError = err instanceof Error ? err.message : String(err);
      throw err;
    }
  }, 300_000);

  // ── Stage 2: remove caddy and verify cleanup ──────────────────────────────
  test('stage 2: remove caddy and verify side-effects are reversed', async () => {
    requireStage('deploy');

    // Pre-assert that DNAT rules ARE present (so the post-remove
    // assertion has meaning — if they were already missing for some
    // unrelated reason, the post-remove "no DNAT" check would pass
    // vacuously).
    const preRules = await net.exec('fw-main', 'iptables -t nat -L PREROUTING -n');
    expect(preRules.stdout).toContain('10.226.10.10');

    progress('removing caddy', 'caddy removed');
    // --force: skip the non-TTY "continue removing despite hook failure?"
    // prompt. The hook should succeed, but in a kept network with
    // partial cleanup state we still want a clean removal.
    await net.celilo('module remove caddy --force');

    // ── Cleanup assertions ─────────────────────────────────────────────────

    // 1. iptables DNAT for caddy's ports gone from fw-main.
    progress('asserting DNAT rules removed', 'DNAT rules removed');
    const postRules = await net.exec('fw-main', 'iptables -t nat -L PREROUTING -n');
    // The exact `--to-destination 10.226.10.10:80` and `:443` lines
    // installed by iptables.exposeService should be gone. (Unrelated
    // 10.226.10.10 mentions could remain if some other rule references
    // it; we look for the destination-port shape specifically.)
    expect(postRules.stdout).not.toMatch(/10\.226\.10\.10:80\b/);
    expect(postRules.stdout).not.toMatch(/10\.226\.10\.10:443\b/);

    // 2. caddy systemd service stopped on the caddy host.
    progress('asserting caddy service stopped', 'caddy stopped');
    const svc = await net.exec('caddy', 'systemctl is-active caddy 2>&1 || true');
    // is-active prints "active" / "inactive" / "failed" / etc. After
    // teardown's `systemctl stop` it should be inactive (or unit-not-
    // found if `disable` removed it from the unit file list).
    expect(svc.stdout.trim()).not.toBe('active');

    // 3. Caddyfile and certificates removed (teardown's cleanCaddyState).
    progress('asserting caddy state cleared', 'state cleared');
    const caddyfile = await net.exec(
      'caddy',
      'test -f /etc/caddy/Caddyfile && echo present || echo gone',
    );
    expect(caddyfile.stdout.trim()).toBe('gone');
    const certs = await net.exec(
      'caddy',
      'test -d /var/lib/caddy/.local/share/caddy/certificates && echo present || echo gone',
    );
    expect(certs.stdout.trim()).toBe('gone');

    // 4. Public DNS for www.iamtheinternet.org is unchanged. DDNS
    //    records persist by design — caddy's teardown doesn't (and
    //    shouldn't) call `dns_registrar.unregisterHost`. The next
    //    deploy will overwrite them anyway.
    progress('asserting public DNS persists', 'DNS persists');
    const dnsLookup = await net.dig('www.iamtheinternet.org');
    expect(dnsLookup.length).toBeGreaterThan(0);

    // 5. Module is gone from celilo's DB. `module list` shows one row
    //    per module; check the stdout to make sure the caddy row is gone.
    //    `not.toMatch` with a word-boundary regex avoids false hits on
    //    a substring like "caddy-direct-internet".
    const moduleList = await net.celilo('module list');
    expect(moduleList.stdout).not.toMatch(/^\s*caddy\s/m);

    progress.done('all post-uninstall assertions passed');
  }, 120_000);

  // ── Stage 3: redeploy and verify ───────────────────────────────────────────
  test('stage 3: redeploy caddy from a clean slate and verify HTTPS again', async () => {
    requireStage('deploy');

    progress('re-importing caddy', 'caddy re-imported');
    await net.celilo('module import caddy');

    // Same configuration as stage 1.
    progress('re-configuring caddy', 'caddy re-configured');
    await net.celilo('module config set caddy hostname www');
    await net.celilo(`module config set caddy hostnames '["www.iamtheinternet.org"]'`);
    await net.configureAcme();
    await net.celilo('module config set caddy acme_email admin@iamtheinternet.org');

    progress('redeploying caddy', 'caddy redeployed');
    await net.celilo('module deploy caddy', 180_000);

    progress('verifying HTTPS again', 'HTTPS verified after redeploy');
    await net.waitFor(
      async () => {
        const result = await net.exec(
          'fw-ext',
          `curl -sf --max-time 5 --cacert ${PEBBLE_CERT} https://www.iamtheinternet.org 2>&1`,
        );
        return result.stdout.includes('Caddy reverse proxy is running');
      },
      60_000,
      'HTTPS response from www.iamtheinternet.org after redeploy',
    );

    progress.done('uninstall + redeploy round-trip succeeded');
  }, 300_000);
});
