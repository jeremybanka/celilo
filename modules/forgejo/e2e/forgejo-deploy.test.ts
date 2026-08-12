// cele2e-ci-unsafe: fails solo, multi-mode (machine-add SSH / probe / CELILO_PUBLISH_TOKEN)
// and ~12min runtime — see ISS-0163. Quarantined from `--ci-safe` (the nightly); still runs
// under `--complete` / explicit pattern. Remove this line once ISS-0163 is fixed.
/**
 * E2E test: forgejo deploys behind Caddy with Authentik OIDC + git-over-SSH
 * exposed via the firewall. Phase 1.6 of openspec/specs/forgejo-runner/spec.md.
 *
 * Topology: default — greenwave owns the WAN, fw-main is downstream with only
 * RFC1918 legs and delegates exposure upstream. The production shape.
 *   fw-main    10.226.1.254   iptables NAT + external routing
 *   caddy      10.226.10.10      DMZ, reverse-proxies forgejo.<domain>
 *   authentik  10.226.20.30      app zone, IDP (OIDC issuer)
 *   forgejo    10.226.20.42      app zone, git forge
 *
 * Dependency order:
 *   namecheap → iptables → caddy → authentik → forgejo
 *
 * Stages (from spec openspec/specs/forgejo-runner/spec.md "E2E Test Plan"):
 *   1. Prerequisites — boot network, deploy namecheap/iptables/caddy/authentik.
 *      Authentik is the slow one (first-boot migrations), so it's part of
 *      the prereq stage rather than a sibling.
 *   2. Forgejo deploy — module deploy forgejo, assert systemd active +
 *      /api/v1/version=200 from inside the LXC.
 *   3. OIDC client verification — curl Authentik /api/v3/providers/oauth2/
 *      from `management` using the bootstrap token; assert the "forgejo"
 *      client exists with the right redirect URI.
 *   4. Forgejo auth source registered — `forgejo admin auth list` inside
 *      the LXC; assert an "authentik" OAuth2 source exists.
 *   5. Public HTTPS reachable — curl https://forgejo.<domain>/ from
 *      `fw-ext`; assert 200 and the body contains "Forgejo".
 *   6. OIDC login flow (browser) — Playwright via SOCKS5 proxy walks
 *      the SSO redirect; lands in the Forgejo dashboard. Playwright
 *      is a hard dep of this e2e workspace (see package.json); its
 *      postinstall downloads the chromium binary automatically.
 *   7. Git over SSH — generate SSH key on `management`, register via
 *      Forgejo API, push to a scratch repo, clone, diff trees.
 *   8. Uninstall cleanly — `module remove forgejo` removes Caddy route,
 *      firewall mapping, and (where supported) the Authentik OIDC client.
 *
 * Reuse mode: set CELILO_E2E_REUSE=1 to reconnect to an existing network
 * instead of booting one. Critical for iteration since Authentik's
 * first-boot migrations are slow.
 *
 * The spec quotes a 7200s (2 hr) timeout for the Authentik stage. That's
 * an upper bound for badly-thrashing CI hardware; locally Authentik
 * comes up in 3-5 min. We use 600_000 (10 min) as a reasonable bound
 * — matches what the full-stack-pipeline test gets away with.
 */

import { afterAll, describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { network, progress, publicResolverIp } from '@celilo/e2e';
import type { NetworkHandle } from '@celilo/e2e/types';
import { chromium } from 'playwright';

const FORGEJO_MODULE_DIR = join(import.meta.dir, '..');
const AUTHENTIK_MODULE_DIR = join(import.meta.dir, '..', '..', 'authentik');
const KNOT_MODULE_DIR = join(import.meta.dir, '..', '..', 'knot-unbound-internal');
const PROBE_MODULE_DIR = join(import.meta.dir, '..', '..', 'source-forge-probe');
const RUNNER_MODULE_DIR = join(import.meta.dir, '..', '..', 'forgejo-runner');
// ISS-0156 touched caddy (registers hostnames with a zoneRoutableValue so the
// resolver can build per-zone views) and iptables (deployFirewall imports it;
// it also carries the DNS-ingress DNAT / egress-NAT changes). Publish the LOCAL
// source for both so the import picks up the post-pin-removal code rather than
// the registry copy that may still carry the old /etc/hosts-pin fields.
const CADDY_MODULE_DIR = join(import.meta.dir, '..', '..', 'caddy');
const IPTABLES_MODULE_DIR = join(import.meta.dir, '..', '..', 'iptables');

const DOMAIN = 'iamtheinternet.org';
const FORGEJO_FQDN = `forgejo.${DOMAIN}`;
const AUTH_FQDN = `auth.${DOMAIN}`;
// Dedicated SSH hostname (see modules/forgejo/scripts/setup.ts
// `gitSshHostname` for the rationale). External DNS for this name
// points at the firewall (same public IP as forgejo.<domain>);
// internal DNS points straight at forgejo's container IP. Either
// way, `git clone ssh://git@git-ssh.<domain>` resolves to the right
// place for an SSH connection to land at forgejo:2222.
const GIT_SSH_FQDN = `git-ssh.${FORGEJO_FQDN}`;
const PEBBLE_CERT = '/usr/local/share/ca-certificates/pebble-acme-root.crt';

// ISS-0156: the internal resolver now lives in the dmz (a PROTECTED zone) so it
// can see each querying client's real source IP for source-based split-horizon
// views — well-known.ts enforces required_zone='dmz' for dns_internal. A dmz IP
// that doesn't collide with caddy (10.226.10.10) or forgejo-runner (10.226.10.20).
const DNS_INT_IP = '10.226.10.53';
const FORGEJO_IP = '10.226.20.42';
const RUNNER_IP = '10.226.10.20';
// Firewall NAT IP — the LAN-reachable ingress git-ssh.<fqdn> resolves to
// (ISS-0094/0111). The firewall DNATs <nat_ip>:2222 → forgejo:2222.
const FW_NAT_IP = '10.226.1.253';
const AUTHENTIK_IP = '10.226.20.30';
const TSIG_KEY = 'Y2VsaWxvLWZvcmdlam8tdGVzdC10c2lnLWtleQ==';

const ADMIN_EMAIL = `admin@${DOMAIN}`;
const AUTHENTIK_ADMIN_PASSWORD = 'TestAdmin123!';
const FORGEJO_ADMIN_USERNAME = 'forgejo-admin';
const SSH_EXTERNAL_PORT = 2222;

describe('forgejo deploy', () => {
  let net: NetworkHandle;
  let stageError: string | null = null;

  function requireStage(_label: string) {
    if (stageError) throw new Error(`Skipped — prior stage failed (${stageError})`);
  }

  afterAll(async () => {
    await net?.stop();
  });

  // ── Stage 1: prerequisites (network + knot + namecheap + iptables + caddy + authentik) ──
  //
  // ISS-0156 makes this test the integration proof that the /etc/hosts pins
  // are no longer needed. Cross-zone resolution of caddy-fronted hostnames
  // (forgejo-runner in dmz reaching git/forgejo.<domain>; forgejo in app
  // reaching auth.<domain>) used to rely on each consumer pinning caddy's dmz
  // IP into /etc/hosts. Those pins (and the forge_dmz_ip/idp_dmz_ip/
  // caddy_dmz_ip/dmz_ip capability fields that fed them) are GONE. Resolution
  // now flows through the dmz-resident internal resolver's source-based
  // split-horizon views:
  //   - caddy registers each hostname it serves with the resolver, supplying
  //     a zoneRoutableValue (its dmz IP). The registration fires reconcile_views.
  //   - the resolver, placed in the dmz so it sees each client's real source
  //     IP (protected↔protected is NOT NAT'd), answers a fronted hostname with
  //     caddy's dmz IP for protected-zone clients (dmz/app/secure) and the
  //     firewall natIp for `internal`-zone clients.
  //   - knot's base-module aspect rewrites /etc/resolv.conf on every fleet
  //     system to point at this resolver, so forgejo (app) and forgejo-runner
  //     (dmz) resolve auth/git/forgejo.<domain> → caddy's dmz IP via their
  //     own zone view — no pins.
  //
  // DEPLOY ORDER is therefore load-bearing: knot (resolver) + caddy must be
  // up, and caddy must have registered its hostnames (populating the views),
  // BEFORE forgejo/forgejo-runner try to resolve them. The sequence below is
  // namecheap → knot → caddy → authentik → forgejo → forgejo-runner.

  test('stage 1: stand up infra and deploy authentik', async () => {
    try {
      net = await network()
        .topology('default')
        // ISS-0156: dns-int joins caddy + forgejo-runner in the dmz (PROTECTED
        // zone) so the resolver sees real client source IPs for split-horizon
        // views; well-known.ts enforces dns_internal's required_zone='dmz'.
        .dmz({ caddy: '10.226.10.10', 'forgejo-runner': RUNNER_IP, 'dns-int': DNS_INT_IP })
        .app({ authentik: AUTHENTIK_IP, forgejo: FORGEJO_IP })
        .start();

      // Publish every module this test deploys from LOCAL source BEFORE the
      // firewall import. ISS-0156 removed the /etc/hosts pins (and the
      // forge_dmz_ip/idp_dmz_ip/caddy_dmz_ip/dmz_ip capability fields) from
      // caddy/forgejo/forgejo-runner/authentik source; cross-zone resolution
      // now flows entirely through the dmz resolver's per-zone split-horizon
      // views. The registry copy may still carry the old pin code, so the test
      // MUST use local source. iptables + caddy go first because deployFirewall
      // does `module import iptables` and caddy registers its hostnames (with a
      // zoneRoutableValue) so the resolver can build per-zone views.
      progress('publishing modules to e2e registry', 'modules published');
      await net.publishModule(IPTABLES_MODULE_DIR);
      await net.publishModule(KNOT_MODULE_DIR);
      await net.publishModule(CADDY_MODULE_DIR);
      await net.publishModule(AUTHENTIK_MODULE_DIR);
      await net.publishModule(FORGEJO_MODULE_DIR);
      await net.publishModule(RUNNER_MODULE_DIR);

      // Honest model: the firewall provides the dmz, app, and secure
      // zones before any service is placed in them. (internal is
      // pre-seeded.) It also installs the DNS-ingress DNAT the resolver's
      // on_install uses to front :53 for internal-zone clients.
      progress('deploying firewall (provides dmz, app, secure)', 'firewall deployed');
      await net.deployFirewall({ zones: ['dmz', 'app', 'secure'] });

      // The UPSTREAM firewall. On the `default` topology fw-main holds only RFC1918
      // legs and owns no external edge, so `exposeService` delegates the public half
      // to greenwave — the box that actually knows the fleet's address.
      await net.deployGreenwave();

      progress('adding machines', 'machines added');
      await net.celilo('machine add 10.226.10.10 --ssh-user root');
      // Earmark the app-zone machines so the infrastructure selector picks
      // the right host for each module. Two machines in the same zone
      // without earmarks would race.
      await net.celilo(`machine add ${AUTHENTIK_IP} --ssh-user root --earmark authentik`);
      await net.celilo(`machine add ${FORGEJO_IP} --ssh-user root --earmark forgejo`);
      await net.celilo(`machine add ${RUNNER_IP} --ssh-user root --earmark forgejo-runner`);
      // dns-int now sits in the dmz (3 dmz machines: caddy, forgejo-runner,
      // dns-int). --zone dmz is explicit (matches the canonical split-horizon
      // test) and the earmark steers the selector to this host for the resolver.
      await net.celilo(
        `machine add ${DNS_INT_IP} --ssh-user root --zone dmz --earmark knot-unbound-internal`,
      );

      progress('importing modules', 'modules imported');
      // namecheap first — knot requires dns_registrar at import time
      // so the provider must be known to celilo before knot's
      // import-time validation runs. --accept-aspects is required on
      // knot because its manifest declares a base_module_aspect;
      // without the flag, the prompt would hang in this
      // non-interactive test.
      await net.celilo('module import namecheap');
      await net.celilo('module import knot-unbound-internal --accept-aspects');
      await net.celilo('module import caddy');
      await net.celilo('module import authentik');
      await net.celilo('module import forgejo');
      await net.celilo('module import forgejo-runner');

      progress('configuring modules', 'modules configured');
      await net.celilo(`module secret set knot-unbound-internal tsig_key ${TSIG_KEY}`);
      await net.celilo(
        `module config set knot-unbound-internal upstream_dns ${publicResolverIp()}`,
      );
      await net.celilo(`module config set knot-unbound-internal domain ${DOMAIN}`);
      await net.celilo(
        `module secret set namecheap ddns_passwords '${JSON.stringify({ [DOMAIN]: 'test123' })}'`,
      );
      await net.celilo('module config set caddy hostname www');
      // Pre-stage every hostname Caddy will host. authentik adds
      // auth.<domain> via its own register_route; forgejo adds
      // forgejo.<domain> via registerReverseProxy. Pre-staging all of
      // them up front means the cross-module ensure interview doesn't
      // fire mid-deploy (no responder is configured for this test).
      await net.celilo(
        `module config set caddy hostnames '["www.${DOMAIN}","${AUTH_FQDN}","${FORGEJO_FQDN}"]'`,
      );
      await net.celilo(`module config set caddy acme_email ${ADMIN_EMAIL}`);
      await net.configureAcme();

      await net.celilo(`module secret set authentik admin_password ${AUTHENTIK_ADMIN_PASSWORD}`);
      await net.celilo(`module config set authentik admin_email ${ADMIN_EMAIL}`);
      await net.celilo(`module config set authentik domain ${DOMAIN}`);

      await net.celilo(`module config set forgejo forgejo_fqdn ${FORGEJO_FQDN}`);
      await net.celilo(`module config set forgejo admin_email ${ADMIN_EMAIL}`);
      await net.celilo('module config set forgejo-runner runner_name celilo-light-1');

      // namecheap first — it provides dns_registrar which knot
      // requires for its primary deploy.
      progress('deploying namecheap', 'namecheap deployed');
      await net.celilo('module deploy namecheap');

      // Knot (the resolver) deploys early — and now lives in the dmz. Its
      // base-module aspect fires on_install and rewrites /etc/resolv.conf on
      // every machine in the fleet (dmz, app, secure, internal zones) — caddy,
      // authentik, forgejo, forgejo-runner, fw-main, dns-int. From this point
      // on those systems resolve internal FQDNs via this resolver, by their own
      // zone view. Its generate also allocates a dns_ingress_ip and its
      // on_install DNATs :53 onto it (via the firewall) for internal clients.
      progress('deploying knot-unbound-internal (dmz; fans out aspect)', 'knot deployed');
      await net.celilo('module deploy knot-unbound-internal', 180_000);

      // Caddy registers each hostname it serves with the resolver, supplying a
      // zoneRoutableValue (its dmz IP). The registration fires reconcile_views,
      // so the resolver builds per-zone views that answer auth/forgejo/git.
      // <domain> with caddy's dmz IP for protected-zone clients. This is what
      // lets forgejo (app) discover its OIDC issuer and the runner (dmz) reach
      // the forge — replacing the removed /etc/hosts pins. MUST be before
      // forgejo/forgejo-runner deploy so the views exist when they resolve.
      progress('deploying caddy (registers hostnames → resolver views)', 'caddy deployed');
      await net.celilo('module deploy caddy', 180_000);

      progress('deploying authentik (slow first-boot migrations)', 'authentik deployed');
      await net.celilo('module deploy authentik', 600_000);

      // Install git + openssh-client on the containers that stage 6
      // (git-over-SSH) needs them on. Two vantages:
      //   - `management` runs the celilo CLI (`secret get`) + HTTPS
      //     API calls to forgejo (the Caddy reverse-proxy path).
      //   - `fw-ext` is the external vantage that exercises the
      //     firewall.exposeService DNAT path for port 2222. From
      //     inside the customer LAN (where `management` sits), DNS
      //     resolves forgejo.<domain> to caddy's DMZ IP and the
      //     firewall NAT IP — neither serves SSH:2222. A real
      //     external user reaches forgejo via the public IP →
      //     firewall DNAT → forgejo:2222. fw-ext mirrors that path
      //     (its DNS resolves the FQDN to the firewall's public
      //     IP). Running SSH ops from fw-ext is the only faithful
      //     way to verify firewall.exposeService end-to-end.
      progress('installing git + openssh-client on management + fw-ext', 'tools installed');
      const aptInstall =
        'apt-get update -q && apt-get install -y --no-install-recommends git openssh-client';
      await net.exec('management', aptInstall, 120_000);
      await net.exec('fw-ext', aptInstall, 120_000);

      progress.done('prerequisites deployed');
    } catch (err) {
      stageError = `prerequisites: ${err instanceof Error ? err.message : String(err)}`;
      throw err;
    }
  }, 1_200_000);

  // ── Stage 2: forgejo deploy ──────────────────────────────────────────────

  test('stage 2: deploy forgejo and verify it is serving the API', async () => {
    requireStage('prerequisites');
    try {
      progress('deploying forgejo', 'forgejo deployed');
      await net.celilo('module deploy forgejo', 300_000);

      progress('verifying systemd unit is active', 'forgejo.service active');
      const unit = await net.exec('forgejo', 'systemctl is-active forgejo');
      expect(unit.stdout.trim()).toBe('active');

      progress('verifying /api/v1/version inside the LXC', 'API responding');
      await net.waitFor(
        async () => {
          const r = await net.exec(
            'forgejo',
            'curl -sf --max-time 5 http://127.0.0.1:3000/api/v1/version',
          );
          return r.exitCode === 0 && r.stdout.includes('version');
        },
        30_000,
        'Forgejo /api/v1/version',
      );

      progress.done('forgejo deployed and API responding');
    } catch (err) {
      stageError = `forgejo deploy: ${err instanceof Error ? err.message : String(err)}`;
      throw err;
    }
  }, 360_000);

  // ── Stage 3: Forgejo's "authentik" auth source registered ────────────────
  //
  // (The spec's separate "Authentik API query" stage was dropped — it just
  // re-verifies what this stage already proves. If Forgejo lists the
  // authentik source as OAuth2 + enabled, the OIDC client EXISTS in
  // Authentik AND the wiring through `forgejo admin auth add-oauth`
  // succeeded. The Authentik API check added no real coverage.)

  test('stage 3: Forgejo lists "authentik" as a registered OAuth2 auth source', async () => {
    requireStage('forgejo deploy');

    progress('reading forgejo admin auth list inside the LXC', 'auth source found');
    const result = await net.exec(
      'forgejo',
      'sudo -u forgejo GITEA_WORK_DIR=/var/lib/forgejo ' +
        '/opt/forgejo/forgejo --config /etc/forgejo/app.ini admin auth list',
    );
    expect(result.exitCode).toBe(0);
    // Format (Forgejo 9.x):
    //   ID  Name        Type        Enabled
    //   1   authentik   OAuth2      true
    const line = result.stdout
      .split('\n')
      .find((l: string) => /\bauthentik\b/.test(l) && /OAuth2/i.test(l));
    expect(line).toBeDefined();
    expect(line).toMatch(/true/);

    progress.done('auth source verified');
  }, 60_000);

  // ── Stage 4: public HTTPS reachable through Caddy ────────────────────────

  test('stage 4: forgejo is reachable over public HTTPS', async () => {
    requireStage('forgejo deploy');

    progress('curling https://forgejo.<domain>/ from fw-ext', 'forgejo serving over HTTPS');
    await net.waitFor(
      async () => {
        const r = await net.exec(
          'fw-ext',
          `curl -sf --max-time 5 --cacert ${PEBBLE_CERT} https://${FORGEJO_FQDN}/ 2>&1`,
        );
        return r.exitCode === 0 && r.stdout.length > 0;
      },
      60_000,
      `HTTPS response from ${FORGEJO_FQDN}`,
    );

    const page = await net.exec(
      'fw-ext',
      `curl -sf --max-time 10 --cacert ${PEBBLE_CERT} https://${FORGEJO_FQDN}/`,
    );
    expect(page.exitCode).toBe(0);
    // Forgejo's landing page advertises the product name in the <title>
    // and several visible strings.
    expect(page.stdout).toContain('Forgejo');

    progress.done('public HTTPS verified');
  }, 120_000);

  // ── Stage 5: OIDC login flow (browser-driven) ────────────────────────────
  //
  // Per the spec: Playwright via SOCKS5 proxy walks /user/login → "Sign in
  // with Authentik" → Authentik password prompt → back to the Forgejo
  // dashboard. Playwright is a hard workspace dep — `bun install` in this
  // dir downloads the chromium binary via playwright's own postinstall.

  test('stage 5: OIDC login flow via Playwright', async () => {
    requireStage('forgejo deploy');

    progress('launching browser via SOCKS5 (isp-external vantage)', 'browser ready');
    const handle = await net.browser({ vantage: 'isp-external', chromium });
    type MinimalBrowser = {
      newContext(opts: { ignoreHTTPSErrors: boolean }): Promise<MinimalContext>;
      close(): Promise<void>;
    };
    type MinimalContext = {
      newPage(): Promise<MinimalPage>;
      close(): Promise<void>;
    };
    type MinimalLocator = {
      first(): MinimalLocator;
      isVisible(): Promise<boolean>;
      inputValue(): Promise<string>;
      count(): Promise<number>;
      fill(value: string): Promise<void>;
      pressSequentially(text: string, opts?: { delay?: number }): Promise<void>;
      focus(): Promise<void>;
      click(opts?: { timeout?: number }): Promise<void>;
      evaluate<R, A>(fn: (el: HTMLInputElement, arg: A) => R, arg: A): Promise<R>;
    };
    type MinimalPage = {
      goto(url: string, opts?: { waitUntil?: string; timeout?: number }): Promise<unknown>;
      click(selector: string, opts?: { timeout?: number }): Promise<void>;
      fill(selector: string, value: string): Promise<void>;
      type(selector: string, text: string, opts?: { delay?: number }): Promise<void>;
      waitForSelector(
        selector: string,
        opts?: { timeout?: number; state?: string },
      ): Promise<unknown>;
      waitForURL(pattern: RegExp | string, opts?: { timeout?: number }): Promise<void>;
      locator(selector: string): MinimalLocator;
      textContent(selector: string): Promise<string | null>;
      content(): Promise<string>;
      title(): Promise<string>;
      url(): string;
      screenshot(opts?: { path?: string; fullPage?: boolean }): Promise<unknown>;
      waitForTimeout(ms: number): Promise<void>;
    };
    const browser = handle.browser as MinimalBrowser;
    try {
      const ctx = await browser.newContext({ ignoreHTTPSErrors: true });
      try {
        const page = await ctx.newPage();

        progress('navigating to Forgejo login page', 'login page loaded');
        await page.goto(`https://${FORGEJO_FQDN}/user/login`, {
          waitUntil: 'load',
          timeout: 30_000,
        });

        // Forgejo renders OAuth sources as `<a href="/user/oauth2/<name>">…`.
        // Match any of them rather than the exact slug — the name might
        // get URL-encoded ("Authentik" vs "authentik") and there's only
        // one source registered in this test so the * match is safe.
        progress('clicking the OAuth provider link', 'redirected to Authentik');
        await page.click('a[href*="/user/oauth2/"]', { timeout: 15_000 });

        progress('filling Authentik credentials', 'credentials submitted');
        // Authentik's login flow uses an "ak-flow-executor" SPA — selectors
        // vary by version. The identification + password stages live on
        // the same URL; after submitting the username, the password
        // stage component (ak-stage-password) replaces the previous
        // stage's shadow tree. Three subtleties matter here:
        //   1. The password input mounts ASYNCHRONOUSLY — wait for
        //      visible state, not just attached.
        //   2. The LIT shadow input is finicky. We've seen earlier
        //      iterations of this test submit a PARTIAL password
        //      because pressSequentially-with-delay raced the
        //      subsequent submit click — Authentik then logged a
        //      `login_failed` event with the stage at
        //      `default-authentication-password`, with no preceding
        //      `Successful authentication`, confirming the value
        //      Playwright thought it sent and the value Authentik
        //      received didn't match. Mitigation: try .fill first
        //      (current Playwright handles many LIT components
        //      correctly), then verify exact-match with
        //      AUTHENTIK_ADMIN_PASSWORD (not just length>0 —
        //      partial-fill is the failure mode we're catching).
        //      Fall back to pressSequentially if .fill misses.
        //   3. After clicking submit on password, the SPA may briefly
        //      render the authenticator-validate stage even though
        //      its `not_configured_action` is `skip`. The
        //      server-side auto-skip kicks in on the next GET; we
        //      handle that here by clicking the visible Continue
        //      button if the SPA is still on auth.<domain> after a
        //      short wait. This converges to user_login + the
        //      redirect back to forgejo.
        await page.waitForSelector('input[name="uidField"]', {
          timeout: 15_000,
          state: 'visible',
        });
        await page.fill('input[name="uidField"]', 'akadmin');
        await page.click('button[type="submit"]', { timeout: 15_000 });

        await page.waitForSelector('input[name="password"]', {
          timeout: 15_000,
          state: 'visible',
        });
        // Authentik's password input is wrapped in a LIT component
        // (ak-stage-password) with shadow DOM. Several approaches
        // we tried, with their failure modes:
        //
        //   1. .fill(): sets DOM `value` directly. inputValue()
        //      reads the right value, but the SPA's POST handler
        //      reads LIT's internal property — never updated —
        //      and submits EMPTY. HTML5 `required` blocks the
        //      form before Authentik sees it. Symptom: zero
        //      login_failed events, screenshot shows empty field
        //      with "Please fill out this field".
        //   2. native-setter + dispatchEvent('input'): synthetic
        //      events have `isTrusted: false`. LIT (security-
        //      hardened) appears to ignore non-trusted input
        //      events. Same symptom as .fill — no server-side
        //      auth attempts.
        //   3. pressSequentially({delay: 20-30ms}): sends real
        //      keystrokes, isTrusted=true. LIT consumes them but
        //      the FIRST few keystrokes race the component's
        //      mount/binding and get dropped. Symptom: login_failed
        //      with a partial password (e.g. "Tdmin123!").
        //   4. Increasing per-keystroke delay alone: each keystroke
        //      individually delayed doesn't help if LIT isn't
        //      ready when the EARLY keystrokes fire.
        //
        // The pattern that works: wait for LIT to fully initialize
        // BEFORE typing. Empirically ~1500ms after the input is
        // visible is enough for the component's keystroke
        // handlers to wire up. Then pressSequentially with a
        // generous per-key delay (50-80ms) gives the SPA time to
        // process each input event before the next arrives. If
        // any chars STILL race the mount, the exact-match check
        // catches it and throws a clear error.
        await page.waitForTimeout(1500);
        const pwdInput = page.locator('input[name="password"]').first();
        await pwdInput.click();
        await pwdInput.pressSequentially(AUTHENTIK_ADMIN_PASSWORD, { delay: 80 });
        const filledVal = await pwdInput.inputValue();
        if (filledVal !== AUTHENTIK_ADMIN_PASSWORD) {
          throw new Error(
            `Authentik password input mismatch — expected ${AUTHENTIK_ADMIN_PASSWORD.length} chars (${JSON.stringify(AUTHENTIK_ADMIN_PASSWORD)}), got ${filledVal.length} (${JSON.stringify(filledVal)}). Inspect /tmp/forgejo-oidc-timeout.png.`,
          );
        }
        await page.click('button[type="submit"]', { timeout: 15_000 });

        // After password submit, the Authentik SPA drives the rest
        // of the flow itself: it POSTs the stage, receives a 302
        // pointing back at the executor URL, fetches again, and the
        // server auto-advances through authenticator-validate
        // (`not_configured_action: skip` — akadmin has no MFA
        // configured) → user-login → final `xak-flow-redirect` →
        // back to /application/o/authorize → OIDC callback to
        // forgejo. NO Playwright-driven clicks needed in between.
        //
        // Earlier iterations of this test had an auto-advance loop
        // here that re-clicked the submit button while waiting —
        // that was harmful: on the (transient) MFA-validate render,
        // the loop submitted an EMPTY form, hit HTML5 required-
        // field validation, and stuck the SPA on the password form
        // with the field cleared. The diagnostic screenshot showed
        // "Please fill out this field". Removed.

        progress('waiting for return to Forgejo', 'landed in Forgejo dashboard');
        try {
          await page.waitForURL(new RegExp(`^https://${FORGEJO_FQDN}/`), {
            timeout: 45_000,
          });
        } catch (err) {
          // Diagnostic dump for OIDC-callback debugging: where did the
          // browser actually end up? What was on the page? Capture
          // everything we can before re-throwing the original error.
          // Path is e2e/results/<timestamp>/oidc-timeout.png + log
          // lines visible in stdout for analysis.
          try {
            const stuckUrl = page.url();
            const stuckTitle = await page.title();
            const html = await page.content();
            const visibleText = html
              .replace(/<script[\s\S]*?<\/script>/g, '')
              .replace(/<style[\s\S]*?<\/style>/g, '')
              .replace(/<[^>]+>/g, ' ')
              .replace(/\s+/g, ' ')
              .trim()
              .slice(0, 800);
            console.log('=== OIDC TIMEOUT DIAGNOSTIC ===');
            console.log(`stuck on URL: ${stuckUrl}`);
            console.log(`page title:   ${stuckTitle}`);
            console.log(`visible text: ${visibleText}`);
            await page.screenshot({
              path: '/tmp/forgejo-oidc-timeout.png',
              fullPage: true,
            });
            console.log('screenshot:   /tmp/forgejo-oidc-timeout.png');
            console.log('===');
          } catch (diagErr) {
            console.log(`(diagnostic capture failed: ${diagErr})`);
          }
          throw err;
        }
        const title = await page.title();
        expect(title).toContain('Forgejo');

        progress.done('OIDC login flow verified');
      } finally {
        await ctx.close();
      }
    } finally {
      await handle.close();
    }
  }, 240_000);

  // ── Stage 6: Git over SSH ────────────────────────────────────────────────

  test('stage 6: push and clone a scratch repo over SSH', async () => {
    requireStage('forgejo deploy');

    // SSH ops run from `fw-ext` (external vantage). The actual git
    // protocol traffic goes: fw-ext → public IP (203.0.113.100) →
    // firewall DNAT (port 2222) → forgejo:2222. That's the path a
    // real internet user takes — and the only path that exercises
    // firewall.exposeService end-to-end. See comment in stage 1's
    // tool-install step for why `management` can't do this directly
    // (split-horizon DNS lands SSH traffic on caddy or the firewall
    // NAT IP, neither of which serves port 2222).
    progress('generating SSH key on fw-ext', 'SSH key generated');
    await net.exec(
      'fw-ext',
      'rm -f /tmp/forgejo_id && ssh-keygen -t ed25519 -N "" -f /tmp/forgejo_id',
    );
    const pubKey = (await net.exec('fw-ext', 'cat /tmp/forgejo_id.pub')).stdout.trim();
    expect(pubKey.startsWith('ssh-ed25519')).toBe(true);

    progress('creating a Forgejo API token for the bootstrap admin', 'API token issued');
    const adminPasswordResult = await net.celilo(
      'module secret get forgejo bootstrap_admin_password',
    );
    // `module secret get` prints the secret value followed by a newline.
    // Strip everything but the last non-empty line in case headers leak in.
    const adminPassword = adminPasswordResult.stdout
      .split('\n')
      .map((l: string) => l.trim())
      .filter(Boolean)
      .pop() as string;
    expect(adminPassword.length).toBeGreaterThan(0);

    const tokenResp = await net.exec(
      'management',
      `curl -sf --max-time 10 --cacert ${PEBBLE_CERT} -u '${FORGEJO_ADMIN_USERNAME}:${adminPassword}' -H 'Content-Type: application/json' -d '{"name":"e2e-token","scopes":["write:repository","write:user"]}' https://${FORGEJO_FQDN}/api/v1/users/${FORGEJO_ADMIN_USERNAME}/tokens`,
    );
    expect(tokenResp.exitCode).toBe(0);
    const tokenBody = JSON.parse(tokenResp.stdout) as { sha1: string };
    const apiToken = tokenBody.sha1;
    expect(apiToken.length).toBeGreaterThan(0);

    progress('registering SSH key with Forgejo', 'SSH key registered');
    const keyJson = JSON.stringify({ title: 'e2e-key', key: pubKey });
    const keyResp = await net.exec(
      'management',
      `curl -sf --max-time 10 --cacert ${PEBBLE_CERT} -H 'Authorization: token ${apiToken}' -H 'Content-Type: application/json' -d ${JSON.stringify(keyJson)} https://${FORGEJO_FQDN}/api/v1/user/keys`,
    );
    expect(keyResp.exitCode).toBe(0);

    progress('creating a scratch repo via API', 'repo created');
    const createRepo = await net.exec(
      'management',
      `curl -sf --max-time 10 --cacert ${PEBBLE_CERT} -H 'Authorization: token ${apiToken}' -H 'Content-Type: application/json' -d '{"name":"scratch","auto_init":false}' https://${FORGEJO_FQDN}/api/v1/user/repos`,
    );
    expect(createRepo.exitCode).toBe(0);

    progress('pushing to the scratch repo over SSH from fw-ext', 'push succeeded');
    // The Forgejo SSH host key isn't trusted by fw-ext's known_hosts.
    // Disable host-key checking — this is e2e, not prod. Git's stderr
    // chatter doesn't fail the test because we use `git push --quiet`.
    //
    // URL uses GIT_SSH_FQDN (`git-ssh.forgejo.<domain>`), the dedicated
    // SSH hostname Forgejo advertises in its UI. Externally this
    // resolves to the firewall's public IP (same as forgejo.<domain>)
    // → DNAT 2222 → forgejo. The next stage verifies the same URL
    // works from inside the LAN, where it resolves to forgejo's
    // container IP directly via dns_internal.
    const sshOpts = `-o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -i /tmp/forgejo_id -p ${SSH_EXTERNAL_PORT}`;
    const repoUrl = `ssh://git@${GIT_SSH_FQDN}:${SSH_EXTERNAL_PORT}/${FORGEJO_ADMIN_USERNAME}/scratch.git`;
    // Push a trivial bun project rather than just a README — exercises
    // the real "host my code" use case: package.json + a source file +
    // a meaningful directory layout. The forgejo Actions runner (when
    // it lands per CI_PIPELINE.md Phase 2) will need to be able to
    // check out projects of this shape. This also gives us a real
    // commit graph (2 commits — init + add-greeter) so subsequent
    // tests can do log/diff/blame style operations against a non-
    // trivial history.
    // File contents go in as base64-encoded blobs to sidestep
    // shell-quoting hell. net.exec → dockerExec runs the cmd via
    // `docker compose ... exec bash -c <JSON.stringify(cmd)>`; JSON
    // escapes literal newlines to the two characters `\n`, which
    // bash inside the double-quoted argument does NOT re-expand to
    // a real newline. Result: heredocs inside the cmd never see
    // their EOF terminator and absorb the subsequent commands as
    // body. Base64 lets every command stay single-line — we join
    // them with ` && ` and `set -e` provides fail-fast.
    const b64 = (s: string) => Buffer.from(s).toString('base64');
    const PKG_JSON = b64(
      '{\n  "name": "scratch",\n  "version": "0.1.0",\n  "type": "module",\n  "scripts": {\n    "start": "bun run src/index.ts"\n  }\n}\n',
    );
    const README = b64(
      "# scratch\n\nA trivial bun project the forgejo e2e suite pushes to confirm\nreal-code push/clone works end-to-end. Hand-rolled to avoid the\nnon-determinism of `bun init`'s actual scaffold.\n",
    );
    const INDEX_TS = b64(
      "export function greet(name: string): string {\n  return `Hello, ${name}!`;\n}\n\nif (import.meta.main) {\n  console.log(greet('forgejo'));\n}\n",
    );
    const INDEX_TEST_TS = b64(
      "import { expect, test } from 'bun:test';\nimport { greet } from './index';\n\ntest('greets by name', () => {\n  expect(greet('e2e')).toBe('Hello, e2e!');\n});\n",
    );
    const pushCmd = [
      'set -e',
      'rm -rf /tmp/scratch-push /tmp/scratch-clone',
      'mkdir /tmp/scratch-push',
      'cd /tmp/scratch-push',
      'git init -q -b main',
      'git config user.email e2e@example.com',
      'git config user.name e2e',
      // Mimic `bun init`'s scaffold output. (Calling bun init directly
      // would generate a tsconfig.json and lockfile we don't need;
      // pinning the contents keeps the test deterministic.)
      `echo ${PKG_JSON} | base64 -d > package.json`,
      `echo ${README} | base64 -d > README.md`,
      'mkdir src',
      `echo ${INDEX_TS} | base64 -d > src/index.ts`,
      'git add .',
      'git commit -q -m "scratch: initial bun project"',
      // Second commit so the test exercises non-empty history beyond
      // the initial commit.
      `echo ${INDEX_TEST_TS} | base64 -d > src/index.test.ts`,
      'git add src/index.test.ts',
      'git commit -q -m "scratch: add greeter test"',
      `GIT_SSH_COMMAND="ssh ${sshOpts}" git push --quiet ${repoUrl} main`,
    ].join(' && ');
    // Pass pushCmd directly — dockerExecAsync already wraps in `bash -c
    // <cmd>` via spawn args (no shell tokenization at the outer
    // boundary). Wrapping with `bash -c '${pushCmd}'` would terminate
    // the outer single quotes on any literal `'` in the body
    // (we have several — `console.log(greet('forgejo'))`, etc.) and
    // bash would die with exit 2 on the resulting syntax garbage.
    const pushResult = await net.exec('fw-ext', pushCmd, 60_000);
    if (pushResult.exitCode !== 0) {
      console.error('=== STAGE 6 PUSH FAILED ===');
      console.error(`exitCode: ${pushResult.exitCode}`);
      console.error(`stdout:\n${pushResult.stdout}`);
      console.error(`stderr:\n${pushResult.stderr}`);
      console.error('===');
    }
    expect(pushResult.exitCode).toBe(0);

    progress('cloning the scratch repo over SSH from fw-ext', 'clone succeeded');
    // Avoid `$(...)` shell-command substitution anywhere in this cmd.
    // dockerExec wraps the cmd in double quotes for the host shell,
    // and host bash interpolates `$()` inside double quotes BEFORE
    // docker compose passes the resulting string to fw-ext bash.
    // The substitution would run on the host (no git repo at the
    // path) and silently break the assertion. Use pipes instead.
    const cloneCmd = [
      'set -e',
      `GIT_SSH_COMMAND="ssh ${sshOpts}" git clone --quiet ${repoUrl} /tmp/scratch-clone`,
      // Tree-level diff — every file should match.
      'diff -r /tmp/scratch-push /tmp/scratch-clone --exclude=.git',
      // History sanity check: two commits, in order. `grep -qx 2`
      // matches the line "2" exactly — no shell substitution.
      'cd /tmp/scratch-clone',
      'git rev-list --count HEAD | grep -qx 2',
      // File-level spot checks — the right content landed under the
      // right paths.
      'test -f /tmp/scratch-clone/package.json',
      'test -f /tmp/scratch-clone/src/index.ts',
      'test -f /tmp/scratch-clone/src/index.test.ts',
      'grep -q \'"name": "scratch"\' /tmp/scratch-clone/package.json',
      'grep -q "export function greet" /tmp/scratch-clone/src/index.ts',
    ].join(' && ');
    const cloneResult = await net.exec('fw-ext', cloneCmd, 60_000);
    if (cloneResult.exitCode !== 0) {
      console.error('=== STAGE 6 CLONE FAILED ===');
      console.error(`exitCode: ${cloneResult.exitCode}`);
      console.error(`stdout:\n${cloneResult.stdout}`);
      console.error(`stderr:\n${cloneResult.stderr}`);
      console.error(`cmd was:\n${cloneCmd}`);
      console.error('===');
    }
    expect(cloneResult.exitCode).toBe(0);

    progress.done('git-over-SSH round trip verified (external path, real bun project)');
  }, 240_000);

  // ── Stage 6b: internal SSH path ──────────────────────────────────────────
  //
  // From inside the customer LAN, split-horizon DNS resolves
  // git-ssh.<forgejo_fqdn> to forgejo's container IP (registered by
  // dns_internal in setup.ts). SSH should land directly at
  // forgejo:2222 — bypassing both caddy and the firewall DNAT.
  // Verifies that internal users get a working SSH path without
  // having to know caddy/firewall topology.

  test('stage 6b: SSH from management uses internal DNS path', async () => {
    requireStage('forgejo deploy');

    // Reuse the SSH key registered in stage 6 — copy it from fw-ext
    // to management. Both containers are inside the test network so
    // `docker cp` would work but `net.exec` only gives us in-container
    // command execution; easiest is to just cat the key on fw-ext
    // and write it on management.
    progress('copying SSH private key from fw-ext to management', 'key copied');
    // Encode on fw-ext (shell-side, via base64 -w 0), decode on
    // management. Two reasons we encode shell-side instead of in JS:
    //
    //   1. Heredoc-based copies collide with dockerExec's
    //      `JSON.stringify(cmd)` wrapping — literal newlines become
    //      `\n` chars and the heredoc body never sees its EOF
    //      terminator.
    //   2. Reading `cat /tmp/forgejo_id` via `net.exec` and then
    //      base64-encoding the captured stdout LOSES THE TRAILING
    //      NEWLINE: `dockerExec`'s `run()` strips trailing whitespace
    //      from the captured stdout, so the key arrives on
    //      management 1 byte short and OpenSSH rejects it with
    //      "Load key: error in libcrypto". Base64-encoding on fw-ext
    //      before capture preserves the raw bytes — whitespace
    //      stripping on the base64 payload is harmless (base64-d
    //      ignores whitespace).
    const privKeyB64Result = await net.exec('fw-ext', 'base64 -w 0 < /tmp/forgejo_id');
    expect(privKeyB64Result.exitCode).toBe(0);
    const privKeyB64 = privKeyB64Result.stdout.trim();
    await net.exec(
      'management',
      `umask 077 && echo ${privKeyB64} | base64 -d > /tmp/forgejo_id && chmod 600 /tmp/forgejo_id`,
    );

    progress('verifying git-ssh.<fqdn> resolves to the firewall NAT IP', 'DNS verified');
    // getent hosts prints "IP  HOSTNAME" — split on whitespace
    // in JS rather than piping to awk. The pipe-to-awk version got
    // tangled by outer-shell `$1` interpolation through the
    // dockerExec wrapping (the outer shell expanded `$1` to empty
    // before the inner shell ran awk).
    const dnsCheck = await net.exec('management', `getent hosts ${GIT_SSH_FQDN}`);
    expect(dnsCheck.exitCode).toBe(0);
    const resolvedIp = dnsCheck.stdout.trim().split(/\s+/)[0];
    // dns_internal points the SSH hostname at the firewall NAT IP
    // (ISS-0094/0111) — the same LAN-reachable ingress caddy-fronted
    // hostnames use — NOT forgejo's container IP (LAN devices can't route
    // into the service zone). The firewall DNATs <nat_ip>:2222 → forgejo:2222,
    // so `ssh git@git-ssh.<fqdn>` still lands on forgejo's SSH.
    expect(resolvedIp).toBe(FW_NAT_IP);

    progress('cloning the scratch repo over SSH from management', 'internal clone succeeded');
    // Fresh clone target dir; the external-path clone landed at
    // /tmp/scratch-clone on fw-ext (a different container), so this
    // one starts clean.
    const sshOpts = `-o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -i /tmp/forgejo_id -p ${SSH_EXTERNAL_PORT}`;
    const repoUrl = `ssh://git@${GIT_SSH_FQDN}:${SSH_EXTERNAL_PORT}/${FORGEJO_ADMIN_USERNAME}/scratch.git`;
    const internalCloneCmd = [
      'set -e',
      'rm -rf /tmp/scratch-internal',
      `GIT_SSH_COMMAND="ssh ${sshOpts}" git clone --quiet ${repoUrl} /tmp/scratch-internal`,
      // Spot-check the bun project pushed in stage 6 landed intact.
      // History is two commits; the source files are there with the
      // right content. (Tree diff against /tmp/scratch-push isn't
      // possible here — that lived on fw-ext, a different container.)
      // Same `$()`-on-the-host-shell trap as the external clone —
      // pipe through grep -qx 2 instead.
      'cd /tmp/scratch-internal',
      'git rev-list --count HEAD | grep -qx 2',
      'test -f /tmp/scratch-internal/package.json',
      'test -f /tmp/scratch-internal/src/index.ts',
      'grep -q \'"name": "scratch"\' /tmp/scratch-internal/package.json',
      'grep -q "export function greet" /tmp/scratch-internal/src/index.ts',
    ].join(' && ');
    const cloneResult = await net.exec('management', internalCloneCmd, 60_000);
    expect(cloneResult.exitCode).toBe(0);

    progress.done('internal SSH path verified');
  }, 180_000);

  // ── Stage 7: source_forge capability (issue/revoke runner token) ────────────
  //
  // Verifies the source_forge capability (openspec/specs/forgejo-runner/spec.md Phase A) against
  // the REAL deployed Forgejo, before the forgejo-runner module (Phase B) is
  // built on top of it. Creates the `celilo` org (the production registration
  // scope), then deploys the hostless `source-forge-probe` consumer whose
  // on_install hook calls capabilities.source_forge.issue_runner_token +
  // revoke_runner. The capability function runs on `management` (where celilo
  // runs) and authenticates to Forgejo's API as the bootstrap admin — the same
  // path the runner module's setup hook will take. Proves the endpoint paths,
  // the `{ token }` shape, Basic-auth-as-admin, and the runners-list shape
  // that the unit tests can only assume.

  test('stage 7: source_forge issues a real runner registration token', async () => {
    requireStage('forgejo deploy');

    progress('fetching the bootstrap admin password', 'admin password fetched');
    const pwResult = await net.celilo('module secret get forgejo bootstrap_admin_password');
    const adminPassword = pwResult.stdout
      .split('\n')
      .map((l: string) => l.trim())
      .filter(Boolean)
      .pop() as string;
    expect(adminPassword.length).toBeGreaterThan(0);

    // Create the `celilo` org — the production scope the runner registers
    // against (matches the source_forge unit tests + FORGEJO_RUNNER Decision 2).
    // 201 = created, 422 = already exists; both fine for idempotent reruns.
    progress('creating the celilo org', 'celilo org created');
    const orgResp = await net.exec(
      'management',
      `curl -s --max-time 10 --cacert ${PEBBLE_CERT} -o /dev/null -w '%{http_code}' -u '${FORGEJO_ADMIN_USERNAME}:${adminPassword}' -H 'Content-Type: application/json' -d '{"username":"celilo"}' https://${FORGEJO_FQDN}/api/v1/orgs`,
    );
    expect(['201', '422']).toContain(orgResp.stdout.trim());

    // Publish + import the hostless probe consumer, then deploy it — its
    // on_install hook exercises source_forge against the real Forgejo and writes
    // the issued token to /tmp/source-forge-token.txt on `management`.
    progress('publishing + importing source-forge-probe', 'probe imported');
    await net.publishModule(PROBE_MODULE_DIR);
    await net.celilo('module import source-forge-probe');

    progress('deploying source-forge-probe (runs the source_forge hook)', 'probe deployed');
    await net.celilo('module deploy source-forge-probe --debug', 120_000);

    // Assert a real, non-empty registration token came back from Forgejo.
    const token = (await net.exec('management', 'cat /tmp/source-forge-token.txt')).stdout.trim();
    expect(token.length).toBeGreaterThan(0);

    // Remove the probe so stage 8 can cleanly uninstall forgejo — a consumer
    // of source_forge would otherwise block the provider's removal.
    progress('removing source-forge-probe', 'probe removed');
    await net.celilo('module remove source-forge-probe --force', 60_000);

    progress.done(
      `source_forge issued a real ${token.length}-char registration token from Forgejo`,
    );
  }, 180_000);

  // ── Stage 7a: source_forge.registerRepo (build-bus Phase 3, ISS-0140) ───────
  //
  // Verifies registerRepo against the REAL deployed Forgejo — the Forgejo
  // Actions-secret + branch-protection API shapes that the unit tests can only
  // mock. Creates a repo under the `celilo` org, then deploys the probe with
  // `register_repo` config set so its on_install hook runs the REAL capability
  // code path (createForgejoSourceForge.registerRepo). Asserts via the Forgejo
  // API that (a) the repo now has a CELILO_PUBLISH_TOKEN Actions secret and
  // (b) branch protection exists on `main`.
  test('stage 7a: source_forge.registerRepo sets the Actions secret + branch protection', async () => {
    requireStage('forgejo deploy');

    progress('fetching the bootstrap admin password', 'admin password fetched');
    const pwResult = await net.celilo('module secret get forgejo bootstrap_admin_password');
    const adminPassword = pwResult.stdout
      .split('\n')
      .map((l: string) => l.trim())
      .filter(Boolean)
      .pop() as string;
    expect(adminPassword.length).toBeGreaterThan(0);
    const auth = `${FORGEJO_ADMIN_USERNAME}:${adminPassword}`;
    const api = (path: string, args = '') =>
      `curl -s --max-time 10 --cacert ${PEBBLE_CERT} -u '${auth}' ${args} https://${FORGEJO_FQDN}/api/v1${path}`;

    // Ensure the `celilo` org exists (201 created / 422 exists — both fine).
    progress('ensuring celilo org', 'celilo org ready');
    const orgResp = await net.exec(
      'management',
      `${api('/orgs', `-o /dev/null -w '%{http_code}' -H 'Content-Type: application/json' -d '{"username":"celilo"}'`)}`,
    );
    expect(['201', '422']).toContain(orgResp.stdout.trim());

    // Create the target repo celilo/probe-app (201 created / 409 exists).
    progress('creating celilo/probe-app', 'probe-app repo ready');
    const repoResp = await net.exec(
      'management',
      `${api('/orgs/celilo/repos', `-o /dev/null -w '%{http_code}' -H 'Content-Type: application/json' -d '{"name":"probe-app","auto_init":true}'`)}`,
    );
    expect(['201', '409']).toContain(repoResp.stdout.trim());

    // Deploy the probe with registerRepo configured → runs the real capability.
    progress('importing + configuring source-forge-probe', 'probe configured');
    await net.publishModule(PROBE_MODULE_DIR);
    await net.celilo('module import source-forge-probe');
    await net.celilo('module config set source-forge-probe register_repo celilo/probe-app');
    await net.celilo('module config set source-forge-probe register_token cpt-e2e-dummy-token');

    progress('deploying probe (runs registerRepo)', 'registerRepo ran');
    await net.celilo('module deploy source-forge-probe --debug', 120_000);

    const marker = (
      await net.exec('management', 'cat /tmp/source-forge-register.json')
    ).stdout.trim();
    const result = JSON.parse(marker) as { repo: string; protectedBranch: string };
    expect(result.repo).toBe('celilo/probe-app');
    expect(result.protectedBranch).toBe('main');

    // Verify via the Forgejo API: the Actions secret NAME is now present
    // (Forgejo never returns secret values — listing the name proves the PUT
    // landed) and branch protection exists on main.
    progress('verifying CELILO_PUBLISH_TOKEN secret via Forgejo API', 'secret verified');
    const secrets = await net.exec('management', api('/repos/celilo/probe-app/actions/secrets'));
    expect(secrets.stdout).toContain('CELILO_PUBLISH_TOKEN');

    progress('verifying branch protection via Forgejo API', 'branch protection verified');
    const bp = await net.exec('management', api('/repos/celilo/probe-app/branch_protections'));
    const rules = JSON.parse(bp.stdout) as Array<{ rule_name?: string; branch_name?: string }>;
    expect(rules.some((r) => (r.rule_name ?? r.branch_name) === 'main')).toBe(true);

    // Clean up so a consumer of source_forge doesn't block stage 8's uninstall.
    progress('removing source-forge-probe', 'probe removed');
    await net.celilo('module remove source-forge-probe --force', 60_000);

    progress.done('registerRepo set the secret + branch protection on the real Forgejo');
  }, 180_000);

  // ── Stage 7b: forgejo-runner deploys + registers ─────────────────────────
  //
  // The Phase B payoff (openspec/specs/forgejo-runner/spec.md): deploy the runner to its dmz
  // LXC. Its on_install hook calls source_forge.issue_runner_token (org `celilo`,
  // created in stage 7), SSHes into the LXC, runs `forgejo-runner register`,
  // and starts the daemon. We verify on the runner host directly — the .runner
  // state file + the active systemd unit — because Forgejo 9.0 has no
  // runner-list API (ISS-0110).

  test('stage 7b: forgejo-runner registers against the forge and runs', async () => {
    requireStage('forgejo deploy');

    progress('deploying forgejo-runner', 'forgejo-runner deployed');
    await net.celilo('module deploy forgejo-runner', 300_000);

    progress('verifying the runner daemon is active', 'daemon active');
    const unit = await net.exec('forgejo-runner', 'systemctl is-active forgejo-runner.service');
    expect(unit.stdout.trim()).toBe('active');

    progress('verifying the runner registered (.runner present)', 'runner registered');
    const reg = await net.exec(
      'forgejo-runner',
      'test -f /var/lib/forgejo-runner/.runner && echo REGISTERED || echo MISSING',
    );
    expect(reg.stdout).toContain('REGISTERED');

    // Phase 0 (FORGEJO_CI_PUBLISH D1): the role now provisions a minimal base +
    // mise so jobs can bring their own toolchain via .mise.toml. The deploy
    // running the role (apt mise repo + `apt install mise build-essential`) is
    // the real test; assert both landed and respond. Full bun-via-mise
    // materialization is exercised by the Phase 1 validation workflow on a live
    // runner (where egress to tool sources is also in play).
    progress('verifying the runner CI toolchain (mise + build-essential)', 'toolchain ready');
    const tc = await net.exec('forgejo-runner', 'mise --version && gcc --version | head -1');
    expect(tc.stdout).toMatch(/\d+\.\d+\.\d+/); // mise version line
    expect(tc.stdout).toContain('gcc'); // build-essential present

    progress.done('forgejo-runner deployed, registered, running, and CI-toolchain ready');
  }, 360_000);

  // ── Stage 8: uninstall cleanly ───────────────────────────────────────────

  test('stage 8: module remove forgejo unwinds everything cleanly', async () => {
    requireStage('forgejo deploy');

    // Remove the runner first — it consumes source_forge, so it would block the
    // forgejo provider's removal otherwise.
    progress('removing forgejo-runner', 'forgejo-runner removed');
    await net.celilo('module remove forgejo-runner --force', 120_000);

    progress('running celilo module remove forgejo', 'forgejo removed');
    await net.celilo('module remove forgejo --force', 180_000);

    // Module entry gone from celilo's DB — the definitive uninstall
    // signal. Caddy/firewall unregisters happen via the on_uninstall
    // hook; failures there don't roll back the DB delete (best-effort
    // teardown per teardown.ts), so we verify them separately below
    // with allowances for reload latency.
    progress('verifying forgejo no longer in module list', 'module entry gone');
    const list = await net.celilo('module list');
    expect(list.stdout).not.toContain('forgejo');

    // Caddy route: the forgejo LXC is still alive (terraform destroy
    // is a no-op for machine-based deploys), so a probe of the public
    // FQDN going through Caddy can still return 200 if the route is
    // still in the Caddyfile. We assert that whatever Caddy serves is
    // no longer Forgejo HTML — i.e., it falls through to caddy's
    // default site / another tenant's site / a 404 page.
    progress('verifying Caddy no longer routes forgejo subdomain', 'caddy route removed');
    await net.waitFor(
      async () => {
        const r = await net.exec(
          'fw-ext',
          `curl -sk --max-time 5 https://${FORGEJO_FQDN}/ 2>&1 || true`,
        );
        // Forgejo's landing page contains the product name in both <title>
        // and visible text. Absence proves Caddy isn't proxying to it.
        return !r.stdout.includes('Forgejo');
      },
      60_000,
      'Caddy stops routing forgejo subdomain',
    );

    // Firewall mapping for SSH should be gone too. Probe the external SSH
    // port: a closed/dropped TCP connection beats a successful banner.
    progress('verifying firewall SSH port closed', 'firewall mapping removed');
    const sshProbe = await net.exec(
      'fw-ext',
      // -G option to nc: TCP connect timeout. Exit 0 = open. We invert.
      `nc -z -G 3 -w 3 ${FORGEJO_FQDN} ${SSH_EXTERNAL_PORT} && echo OPEN || echo CLOSED`,
    );
    expect(sshProbe.stdout.trim()).toBe('CLOSED');

    progress.done('uninstall verified');
  }, 240_000);
});
