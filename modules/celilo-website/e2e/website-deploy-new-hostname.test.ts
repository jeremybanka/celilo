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
 * Topology: default — greenwave owns the WAN, fw-main is downstream with only
 * RFC1918 legs and delegates exposure upstream. The production shape.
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
 * Stages 4–6 are the celilo#626 gate. #626 was a public record left pointing
 * at an address the fleet no longer held, for nine days, while every check
 * celilo had reported healthy — because they all looked from INSIDE, where the
 * split-horizon resolver answers with an address that genuinely works.
 *
 *   4. The names reached the ledger, and the address the registrar detected is
 *      the firewall's WAN address — arrived at with nothing configured,
 *      stored or passed in.
 *   5. With public DNS correct, the `public_dns` check finds nothing. The
 *      POSITIVE CONTROL, and not a formality: a check that cries wolf on a
 *      healthy fleet is worse than no check, because it teaches an operator to
 *      ignore the one signal #626 needed.
 *   6. The WAN address moves. BEFORE anything repairs it, the same check runs
 *      again and must report the divergence and NAME the hostname — that
 *      window is #626 exactly. Then `refresh_registrations` repairs the record
 *      (the ledger can no longer carry an address to replay, which is what
 *      pinned git-ssh.git.celilo.computer to a dead address for 33 days across
 *      ~3,100 "successful" republishes), and the check goes quiet again.
 *
 * Stages 5–6 need a vantage point the fleet does not control, so the topology
 * carries a SECOND public resolver and an echo service. celilo refuses to
 * accept a resolver it is itself configured to use as evidence about the
 * public internet, and `system init` points it at comcast-resolver — so
 * verifying public reachability needs an independent one, exactly as the real
 * world has your ISP's resolver and 1.1.1.1.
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

/**
 * The container that actually holds the fleet's WAN address.
 *
 * Under the `default` topology that is greenwave (`fw-isp`), the upstream router —
 * celilo's own firewall is downstream with only RFC1918 legs and delegates
 * exposure upstream. Naming it once keeps stage 6 from quietly targeting a box
 * that has no public address to move.
 */
const WAN_OWNER = 'fw-isp';

/** The address the ISP hands the customer when the WAN lease moves (stage 6). */
const NEW_WAN_IP = '203.0.113.150';

/**
 * Where celilo checks public DNS FROM, and what it compares against.
 *
 * The resolver is deliberately NOT the one the fleet uses. `system init` points
 * celilo at comcast-resolver, and celilo refuses to accept a resolver it is
 * itself configured to use as evidence about the public internet — so the
 * topology carries a second, independent public resolver (the rig's 1.1.1.1).
 * The echo service is where the EXPECTATION comes from: an off-fleet observer
 * of the address the fleet appears to come from, rather than the registrar's
 * own report of what it published.
 */
const OFF_FLEET_RESOLVER = SIMULATOR_IPS.PUBLIC_RESOLVER;
const ECHO_URL = 'http://ip-echo.lab/';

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
   * Run the `public_dns` check once and return how many findings it produced.
   *
   * `celilo monitor run <target>` reports `<target>: N failing, M resolved`,
   * computed straight from the findings — so this is the check's own verdict,
   * not a reading of downstream alert state.
   */
  async function runPublicDnsCheck(): Promise<number> {
    const result = await net.celilo('monitor run public_dns', 90_000);
    const match = result.stdout.replace(/\x1b\[[0-9;]*m/g, '').match(/(\d+) failing/);
    if (!match) throw new Error(`Could not read the check verdict from:\n${result.stdout}`);
    return Number(match[1]);
  }

  /** Live alert keys, which name the category and the subject hostname. */
  async function liveAlertKeys(): Promise<string[]> {
    const result = await net.celilo('alerts list --json');
    const parsed = JSON.parse(result.stdout) as { key: string }[];
    return parsed.map((a) => a.key);
  }

  afterAll(async () => {
    await net?.stop();
  });

  test('stage 1: one deploy wires the full public path for the new hostname', async () => {
    try {
      net = await network()
        .topology('default')
        .dmz({ caddy: '10.226.10.10' })
        .observe('publicInternet')
        .start();

      progress('publishing celilo-website to e2e registry', 'module published');
      await net.publishModule(MODULE_DIR);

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
  //
  // This used to also read the ledger's IP column back and assert it said
  // `auto`. There is no such column any more: a caller cannot supply an
  // address and the ledger cannot hold one, so "published without a supplied
  // address" is a structural impossibility rather than a runtime property —
  // a strict upgrade over asserting it (design.md D1).
  test('stage 4: the public record was registered without any IP being supplied', async () => {
    requireStage();

    progress('reading the dns_registrations ledger', 'ledger read');

    // Both names are in the ledger: the one register_route introduced, and
    // caddy's own base hostname from on_install.
    const table = await net.celilo('dns registrations');
    const ledger = table.stdout.replace(/\x1b\[[0-9;]*m/g, '');
    expect(ledger).toContain(NEW_HOST);
    expect(ledger).toContain(`www.${DOMAIN}`);

    // And the address the registrar actually detected is the customer
    // firewall's WAN address — the address the internet must dial, arrived at
    // with nothing configured, stored, or passed in. Asserted against the
    // authoritative server so this is what the public internet is served.
    expect(await digAuthoritative(NEW_HOST)).toBe(externalWanIp());

    progress.done(`${NEW_HOST} published by source-IP detection → ${externalWanIp()}`);
  }, 60_000);

  // ── Stage 5: the public-DNS check, from OUTSIDE, agrees with reality ──────
  //
  // The positive control, and it is not a formality. A check that reports a
  // divergence on a healthy fleet is worse than no check: it trains an
  // operator to ignore it, which is how the #626 outage would have gone
  // unnoticed even with this check running. Stage 6 makes the same call after
  // breaking something, and the pair is what gives either result meaning.
  test('stage 5: the public_dns check runs from off-fleet and finds nothing wrong', async () => {
    requireStage();

    progress('pointing the check at an off-fleet vantage', 'vantage configured');
    // The resolver is NOT the fleet's own (dns.primary is comcast-resolver);
    // celilo would refuse it if it were, which is the point of having two
    // public resolvers in the topology at all.
    await net.celilo(`system config set public_dns.resolver ${OFF_FLEET_RESOLVER}`);
    await net.celilo(`system config set public_dns.echo_url ${ECHO_URL}`);

    progress('scheduling the check', 'monitor added');
    await net.celilo('monitor add public_dns --interval 15m');

    progress('running the check against a healthy fleet', 'no findings');
    expect(await runPublicDnsCheck()).toBe(0);

    progress.done('public_dns check is quiet when public DNS is correct');
  }, 120_000);

  // ── Stage 6: the WAN address moves, and the record follows ────────────────
  //
  // Fault injection, not a cheat: an ISP re-leasing a different WAN address is
  // an ordinary event, and the whole promise of source-IP registration is that
  // it survives one. The live failure was silent — the refresh ran every 15
  // minutes and reported success while publishing an address that answered
  // nothing — so nothing short of moving the address actually tests it.
  //
  // The check is run BEFORE the refresh on purpose. That window — public DNS
  // still serving the old address while the fleet is already somewhere else —
  // is the whole of celilo#626, which lasted nine days. Every in-fleet check
  // was green throughout it; this stage asserts that this one is not.
  test('stage 6: the check SEES the divergence, and the refresh repairs it', async () => {
    requireStage();

    progress('moving the firewall WAN address', `WAN now ${NEW_WAN_IP}`);
    // base64 rather than inline: net.exec wraps the command in an OUTER host
    // shell, where `$(...)` and `$VAR` would be expanded before the container
    // ever sees them.
    const script = [
      'set -e',
      // The WAN prefix is derived from the topology constant rather than
      // written out: this awk pattern hardcoded the old `100.100.0.` and the
      // renumber to TEST-NET-3 left it behind, matching nothing and leaving
      // `$EXT` empty — the failure then looked like the address change itself.
      `EXT=$(ip -o -4 addr show | awk '/${externalWanIp().split('.').slice(0, 3).join('[.]')}[.]/{print $2; exit}')`,
      // Delete first: Linux drops secondary addresses when the primary on the
      // same prefix goes away (promote_secondaries is off by default), so
      // adding first and deleting after would leave the interface bare.
      `ip addr del ${externalWanIp()}/24 dev "$EXT"`,
      `ip addr add ${NEW_WAN_IP}/24 dev "$EXT"`,
      // The connected route went with the old address, taking the default
      // route with it.
      'ip route replace default via 203.0.113.101 dev "$EXT"',
      'ip -4 addr show dev "$EXT"',
    ].join('\n');
    const encoded = Buffer.from(script).toString('base64');
    // fw-isp, NOT fw-main. On the `default` topology greenwave owns the WAN and
    // fw-main is downstream holding only RFC1918 legs, so there is no WAN
    // address on fw-main to move. Run this against fw-main and `$EXT` is empty,
    // the address change silently does nothing, and the stage fails looking
    // like a defect in the check it is trying to exercise.
    await net.exec(WAN_OWNER, `echo ${encoded} | base64 -d > /tmp/wan-change.sh`);
    const applied = await net.exec(WAN_OWNER, 'bash /tmp/wan-change.sh');
    expect(applied.stdout).toContain(NEW_WAN_IP);

    // ── The check must SEE it, before anything repairs it ───────────────────
    //
    // Public DNS still serves the old address; the fleet is now somewhere
    // else. This is celilo#626 exactly, in the state it sat in for nine days
    // with every in-fleet check reporting healthy.
    //
    // The two halves of that divergence are asserted separately first, and not
    // for tidiness: if the check says nothing, this is what tells you WHY.
    // A `public_dns` check reports nothing in three different situations — the
    // records agree, the evidence could not be obtained (deliberately silent
    // until it persists), or the divergence is inside one TTL of the last
    // assert. Only one of those is a bug, and a bare "expected > 0" cannot
    // tell them apart.

    // Moving an interface address breaks every connection through it, so the
    // fleet's egress becomes observable as the new address on its own
    // schedule. Waiting on the observable condition — what an off-fleet
    // service actually sees us as — rather than sleeping a guessed interval.
    progress('waiting for the fleet egress to move', `egress now ${NEW_WAN_IP}`);
    let observedEgress = '';
    for (let attempt = 0; attempt < 12 && observedEgress !== NEW_WAN_IP; attempt++) {
      const echo = await net.exec('management', `curl -s --max-time 5 ${ECHO_URL}`);
      observedEgress = echo.stdout.trim();
      if (observedEgress !== NEW_WAN_IP) await new Promise((resolve) => setTimeout(resolve, 5_000));
    }
    // The echo service is an independent third party reporting the address the
    // fleet appears to come from. If this is wrong, nothing downstream means
    // anything — the check's whole expectation comes from here.
    expect(observedEgress).toBe(NEW_WAN_IP);

    // …and public DNS has NOT followed, because nothing has re-asserted it yet.
    // Asked through the same off-fleet resolver the check uses, so this is
    // literally the value the check is about to compare.
    const stale = await net.exec('management', `dig +short @${OFF_FLEET_RESOLVER} ${NEW_HOST} A`);
    expect(stale.stdout.trim()).toBe(externalWanIp());

    // The check is deliberately NOT instant here. A divergence only becomes a
    // finding once it has outlived the record's own TTL, measured from the last
    // assert — without that, every ISP re-lease would page during the seconds
    // public DNS legitimately lags. The site was deployed moments ago, so the
    // first checks after the WAN move fall inside that window and stay quiet.
    //
    // So this polls for the finding to APPEAR, which is the honest shape: it
    // waits on the condition the check actually requires, and a check that
    // never fires still fails the test.
    //
    // It polls for THIS hostname's finding, not for any finding at all. Every
    // ledger name diverges after a WAN move, and each becomes reportable when
    // its OWN TTL elapses — including the apex, which celilo now watches as the
    // companion of caddy's `www`. Waiting for the first finding of any kind and
    // then asserting the subject is a race: the run that exposed this stopped
    // on `iamtheinternet.org` while `nexus` was still inside its window, and an
    // earlier green run had simply won the same race.
    progress('waiting for the divergence to outlive the record TTL', 'divergence reported');
    let reportedNewHost = false;
    for (let attempt = 0; attempt < 12 && !reportedNewHost; attempt++) {
      if ((await runPublicDnsCheck()) > 0) {
        // The alert key carries the category and the subject, so an operator
        // reading `celilo alerts list` learns WHICH name the internet cannot
        // reach — a count alone would not tell them.
        const keys = await liveAlertKeys();
        reportedNewHost = keys.some((k) => k.includes('public_dns') && k.includes(NEW_HOST));
      }
      if (!reportedNewHost) await new Promise((resolve) => setTimeout(resolve, 10_000));
    }
    expect(reportedNewHost).toBe(true);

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

    // ── …and the check goes quiet again ─────────────────────────────────────
    //
    // Polled rather than asserted once: the off-fleet resolver caches for up
    // to its configured 60s, so the repaired answer becomes visible to it on
    // its own schedule. This waits on the observable condition — the check's
    // own verdict — rather than sleeping a guessed interval.
    progress('waiting for the check to clear', 'check clear');
    let cleared = false;
    for (let attempt = 0; attempt < 8 && !cleared; attempt++) {
      cleared = (await runPublicDnsCheck()) === 0;
      if (!cleared) await new Promise((resolve) => setTimeout(resolve, 10_000));
    }
    expect(cleared).toBe(true);

    progress.done(`${NEW_HOST} self-healed to ${NEW_WAN_IP}, and the check followed`);
  }, 420_000);

  // ── Stage 7: the module is where its manifest says it is ──────────────────
  //
  // #435: a module deployed somewhere its manifest never intended, and the
  // suite could not tell. Placement is reported from live infrastructure
  // rather than from the manifest, so this compares two independent sources —
  // what caddy DECLARES and where celilo actually PUT it — and the address it
  // landed on must be inside that zone's subnet, which is where a
  // mis-allocation (the rollout's IPAM collision with a live address) shows up.
  test('stage 7: the deployed module sits in the zone it declares', async () => {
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
