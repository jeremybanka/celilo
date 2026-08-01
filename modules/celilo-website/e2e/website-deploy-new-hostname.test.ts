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
 *   caddy 10.226.10.10 (DMZ) — base hostname www.iamtheinternet.org.
 *   site  nexus.iamtheinternet.org — new hostname, not a caddy base hostname.
 *
 * Asserts, from ONE deploy:
 *   - the single `module deploy celilo-website` succeeds (its own health_check
 *     retries https://nexus/ for 45s, so success ⇒ DNS+cert+HTTPS converged),
 *   - the new hostname's public DNS resolves to the firewall external IP — a
 *     public address, not an internal/DMZ leak (D1/B1),
 *   - from the public-internet vantage the name resolves public and serves
 *     valid HTTPS with a real (Pebble) cert.
 *
 * Stages 4–5 close the two seams the rollout of #464/#466 exposed, which this
 * test could previously not tell apart from success:
 *
 *   4. The record was published WITHOUT the caller supplying an IP. Both a
 *      stored-IP registration and a source-IP one land on the same address in
 *      a healthy fleet, so asserting the address alone cannot distinguish them
 *      — and only one of them survives a WAN address change. The ledger is
 *      where the difference is visible (`auto` vs a literal).
 *   5. …and that difference is load-bearing: `refresh_registrations` replays
 *      the ledger every 15 minutes with `ip: ip ?? undefined`, so a null row
 *      SELF-HEALS after the WAN address moves while a stored row re-asserts
 *      the dead value forever. That is how git-ssh.git.celilo.computer stayed
 *      pinned to an address that answered nothing for 33 days, re-published
 *      ~3,100 times, every one reported "successful".
 */

import { afterAll, describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import {
  SIMULATOR_IPS,
  assertFrontedServicePositives,
  classifyIp,
  externalWanIp,
  network,
  progress,
} from '@celilo/e2e';
import type { NetworkHandle } from '@celilo/e2e/types';

const MODULE_DIR = join(import.meta.dir, '..');
const DOMAIN = 'iamtheinternet.org';
// The NEW public hostname: a sub-domain under the managed zone that is NOT in
// caddy.hostnames. Reaching it publicly depends entirely on register_route.
const NEW_HOST = `nexus.${DOMAIN}`;
const PEBBLE_CERT = '/usr/local/share/ca-certificates/pebble-acme-root.crt';

/** The address the ISP hands the customer when the WAN lease moves (stage 5). */
const NEW_WAN_IP = '100.100.0.150';

describe('celilo-website deploy on a NEW public hostname', () => {
  let net: NetworkHandle;
  let stageError: string | null = null;

  function requireStage() {
    if (stageError) throw new Error(`Skipped — prior stage failed (${stageError})`);
  }

  /**
   * Ask the AUTHORITATIVE public nameserver, not the recursive resolver.
   * The zone's TTL is 300s and the test budget is 300s, so a cached answer
   * would make a stale record indistinguishable from a repaired one. What is
   * under test is what public DNS is *serving*, which is exactly what the
   * authoritative server holds.
   */
  async function digAuthoritative(fqdn: string): Promise<string> {
    const result = await net.exec(
      'management',
      `dig +short @${SIMULATOR_IPS.NAMECHEAP_DNS} ${fqdn} A`,
    );
    return result.stdout.trim().split('\n')[0]?.trim() ?? '';
  }

  /**
   * The IP column of the `celilo dns registrations` row for `fqdn` — the
   * literal address that was stored, or 'auto' when none was (a null row).
   *
   * Rows arrive wrapped in the CLI's box drawing and ANSI colour, so both are
   * stripped before matching.
   */
  async function ledgerIpFor(fqdn: string): Promise<string> {
    const table = await net.celilo('dns registrations');
    const plain = table.stdout.replace(/\x1b\[[0-9;]*m/g, '');
    const match = plain.match(
      new RegExp(`^[\\s│◆|]*${fqdn.replace(/\./g, '\\.')}\\s+(\\S+)`, 'm'),
    );
    if (!match) throw new Error(`No dns_registrations row for ${fqdn}:\n${plain}`);
    return match[1];
  }

  afterAll(async () => {
    await net?.stop();
  });

  test('stage 1: one deploy wires the full public path for the new hostname', async () => {
    try {
      net = await network()
        .topology('direct-internet')
        .dmz({ caddy: '10.226.10.10' })
        .observe('publicInternet')
        .start();

      progress('publishing celilo-website to e2e registry', 'module published');
      await net.publishModule(MODULE_DIR);

      progress('deploying firewall (provides dmz)', 'firewall deployed');
      await net.deployFirewall({ zones: ['dmz'] });

      progress('adding machines', 'machines added');
      await net.celilo('machine add 10.226.10.10 --ssh-user root');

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
    // Ask what the PUBLIC internet is served, which means asking the
    // authoritative nameserver. This used to ask the management box's own
    // resolver — but that box sits on `internal` and gets the split-horizon
    // INTERNAL view, so the answer was an internal address by design and the
    // "no RFC1918 in public DNS" property was never actually under test.
    const publicIp = await digAuthoritative(NEW_HOST);
    expect(publicIp.length).toBeGreaterThan(0);
    expect(classifyIp(publicIp)).toEqual({ kind: 'public' });

    // The internal view is a different answer, and that is the point of
    // split-horizon: a LAN client cannot hairpin through the public address,
    // so it is handed one it can actually route to. Both must be true at
    // once — a single answer serving both views would mean either a public
    // RFC1918 leak or an unreachable internal name.
    const internalIp = await net.dig(NEW_HOST);
    expect(internalIp.length).toBeGreaterThan(0);
    expect(classifyIp(internalIp).kind).toBe('zone');
    expect(internalIp).not.toBe(publicIp);

    progress.done(`${NEW_HOST}: public ${publicIp}, internal ${internalIp}`);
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

  // ── Stage 4: the record was published by SOURCE IP, with none supplied ─────
  test('stage 4: the public record was registered without any IP being supplied', async () => {
    requireStage();

    progress('reading the dns_registrations ledger', 'ledger read');

    // `auto` is how `celilo dns registrations` renders a null `ip` — the
    // ledger's record that the caller omitted it and the registrar detected
    // the source address. A literal here means someone stored a copy of the
    // external IP, which is the defect (#464/#466): it looks identical today
    // and goes stale the moment the WAN address moves (stage 5).
    expect(await ledgerIpFor(NEW_HOST)).toBe('auto');

    // caddy's own base hostname goes through the same path at on_install.
    expect(await ledgerIpFor(`www.${DOMAIN}`)).toBe('auto');

    // And the address the registrar actually detected is the customer
    // firewall's WAN address — the address the internet must dial, arrived at
    // with nothing configured, stored, or passed in. Asserted against the
    // authoritative server so this is what the public internet is served.
    expect(await digAuthoritative(NEW_HOST)).toBe(externalWanIp());

    progress.done(`${NEW_HOST} published by source-IP detection → ${externalWanIp()}`);
  }, 60_000);

  // ── Stage 5: the WAN address moves, and the record follows ────────────────
  //
  // Fault injection, not a cheat: an ISP re-leasing a different WAN address is
  // an ordinary event, and the whole promise of source-IP registration is that
  // it survives one. The live failure was silent — the refresh ran every 15
  // minutes and reported success while publishing an address that answered
  // nothing — so nothing short of moving the address actually tests it.
  test('stage 5: after the WAN address moves, the periodic refresh repairs the record', async () => {
    requireStage();

    progress('moving the firewall WAN address', `WAN now ${NEW_WAN_IP}`);
    // base64 rather than inline: net.exec wraps the command in an OUTER host
    // shell, where `$(...)` and `$VAR` would be expanded before the container
    // ever sees them.
    const script = [
      'set -e',
      "EXT=$(ip -o -4 addr show | awk '/100[.]100[.]0[.]/{print $2; exit}')",
      // Delete first: Linux drops secondary addresses when the primary on the
      // same prefix goes away (promote_secondaries is off by default), so
      // adding first and deleting after would leave the interface bare.
      `ip addr del ${externalWanIp()}/24 dev "$EXT"`,
      `ip addr add ${NEW_WAN_IP}/24 dev "$EXT"`,
      // The connected route went with the old address, taking the default
      // route with it.
      'ip route replace default via 100.100.0.101 dev "$EXT"',
      'ip -4 addr show dev "$EXT"',
    ].join('\n');
    const encoded = Buffer.from(script).toString('base64');
    await net.exec('fw-main', `echo ${encoded} | base64 -d > /tmp/wan-change.sh`);
    const applied = await net.exec('fw-main', 'bash /tmp/wan-change.sh');
    expect(applied.stdout).toContain(NEW_WAN_IP);

    progress('running the registrar refresh', 'refresh complete');
    // The same hook the dispatcher fires on `timer.tick.15m`. The framework
    // injects the ledger rows, so this exercises the real replay path rather
    // than a re-registration.
    const refresh = await net.celilo('module run-hook namecheap refresh_registrations', 120_000);
    expect(refresh.stdout).toContain(NEW_HOST);

    progress('checking the public record followed', 'record repaired');
    const repaired = await digAuthoritative(NEW_HOST);
    expect(repaired).toBe(NEW_WAN_IP);
    // Still a public address — a repair that leaked an RFC1918 answer into
    // public DNS would be a worse failure than the stale record.
    expect(classifyIp(repaired)).toEqual({ kind: 'public' });

    // The ledger stays null. A refresh that "helpfully" writes the detected
    // address back would convert a self-healing row into the stale kind, and
    // the next WAN move would be silent again.
    expect(await ledgerIpFor(NEW_HOST)).toBe('auto');

    progress.done(`${NEW_HOST} self-healed to ${NEW_WAN_IP} on the periodic refresh`);
  }, 180_000);

  // ── Stage 6: the module is where its manifest says it is ──────────────────
  //
  // #435: a module deployed somewhere its manifest never intended, and the
  // suite could not tell. Placement is reported from live infrastructure
  // rather than from the manifest, so this compares two independent sources —
  // what caddy DECLARES and where celilo actually PUT it — and the address it
  // landed on must be inside that zone's subnet, which is where a
  // mis-allocation (the rollout's IPAM collision with a live address) shows up.
  test('stage 6: the deployed module sits in the zone it declares', async () => {
    requireStage();

    progress('comparing declared zone against live placement', 'placement verified');

    const declared = await net.celilo('module show-zone caddy');
    expect(declared.stdout).toContain('Zone: dmz');

    const status = await net.celilo('module status caddy');
    expect(status.stdout).toContain('zone dmz');
    expect(status.stdout).not.toContain('zone internal');

    // And the address it actually holds is inside that zone. Read back from
    // celilo rather than restated here — a placement labelled `dmz` while
    // holding an address from somewhere else (the rollout's IPAM collision
    // handed out an address already live on another box) is exactly the
    // failure a label-only assertion would sail past.
    const pool = await net.celilo('machine list');
    const assigned = pool.stdout
      .replace(/\x1b\[[0-9;]*m/g, '')
      .split(/\n\s*\n/)
      .find((block) => block.includes('Assigned: caddy'));
    expect(assigned).toBeDefined();
    // celilo's own zone inference for the box, arrived at from its address —
    // a third independent view that must agree with the other two.
    expect(assigned).toContain('(dmz)');
    const address = (assigned?.match(/IP:\s+(\d+\.\d+\.\d+\.\d+)/) ?? [])[1];
    expect(address).toBeDefined();
    expect(classifyIp(address as string)).toEqual({ kind: 'zone', zone: 'dmz' });

    progress.done(`caddy declared dmz and landed in dmz on ${address}`);
  }, 60_000);
});
