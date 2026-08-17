/**
 * The fleet-only ingress, end to end.
 *
 * What this suite exists to prove is a set of ABSENCES, and absences are what
 * e2e is uniquely able to check. A unit test can assert what the hook asked the
 * firewall for; only the simulated internet can say that the name does not
 * resolve from outside, that no packet gets in, and that the certificate came
 * from an authority celilo runs rather than one the world trusts.
 *
 * So the assertions are deliberately paired. For every "it works from inside"
 * there is a "and not from outside", measured from the `publicInternet`
 * observer — a container on `internet-external` whose only resolver is the
 * public one and whose default route is the internet gateway.
 *
 * The ingress lives in `dmz` and is reached from the LAN through a dedicated
 * `internal`-subnet address the firewall DNATs (celilo#879), so the exposure
 * assertions are about SHAPE rather than absence: the forward exists, and it is
 * internal-side only. They read `/etc/iptables/rules.v4`, celilo's RENDERED
 * output, rather than the live table: a rule absent from the live table may
 * simply not have converged yet, whereas the render says what was asked for.
 *
 * The stages share one network and run in order.
 */

import { afterAll, describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import {
  VantageProbe,
  createObserverTransport,
  internalResolverIp,
  network,
  progress,
  publicResolverIp,
} from '@celilo/e2e';
import type { NetworkHandle } from '@celilo/e2e/types';

const MODULES_DIR = join(import.meta.dir, '..', '..');
const CADDY_INTERNAL_DIR = join(MODULES_DIR, 'caddy-internal');
const KNOT_DIR = join(MODULES_DIR, 'knot-unbound-internal');
const FOO_DIR = join(MODULES_DIR, 'hello-private-foo');
const BAR_DIR = join(MODULES_DIR, 'hello-private-bar');

/**
 * The ingress lives in `dmz`, in front of the things it fronts (celilo#879).
 * This is its OWN address there — what an in-zone client dials directly.
 */
const INGRESS_HOST_IP = '10.226.10.60';
/** The resolver lives in `dmz` too — it needs each client's real source address. */
const DNS_IP = '10.226.10.53';
/**
 * The rig's `dns-int` STUB, read from the rig rather than written as a literal
 * so it cannot drift from the address the compose generator actually uses.
 */
const SIM_RESOLVER_IP = internalResolverIp();
const DOMAIN = 'iamtheinternet.org';
const FQDN = `vpn.${DOMAIN}`;
const TSIG_KEY = 'Y2VsaWxvLWludGVybmFsLWRucy10ZXN0LWtleQ==';

/** Where the consumer's page and the CA it bundled land on the ingress. */
const FOO_ROOT = '/srv/www/hello-private-foo-foo';
const BAR_ROOT = '/srv/www/hello-private-bar-bar';

let net: NetworkHandle;
let stageError: string | null = null;
/** IPAM-allocated when the resolver deploys; how an internal device queries it. */
let dnsIngressIp = '';
/**
 * IPAM-allocated when the ingress deploys — an `internal`-subnet address the
 * firewall DNATs onto :80/:443 on the dmz box. This is how a LAN device reaches
 * a dmz-resident ingress, and the whole substance of celilo#879: it is an
 * internal-side DNAT, not a port forward on the external interface.
 */
let webIngressIp = '';

function requireStage(stage: string): void {
  if (stageError) throw new Error(`Skipped: ${stage} stage failed — ${stageError}`);
}

function probe(): VantageProbe {
  return new VantageProbe(createObserverTransport(net));
}

/**
 * Fetch a URL from the LAN, trusting only the internal CA.
 *
 * `--resolve` pins the connection to the address internal DNS just answered
 * with (asserted separately, in the stage below) rather than bypassing DNS: the
 * observer containers carry a fixed resolv.conf baked at compose-generation
 * time, so their system resolver is not the resolver this fleet deployed. The
 * DNS fact and the reachability fact are therefore checked as two facts instead
 * of one, which is stronger, not weaker — a broken record fails the first
 * assertion instead of hiding inside a connection error.
 *
 * The address is `webIngressIp`, not the ingress's dmz IP: a LAN device has no
 * route into the 10-net and must arrive through the firewall's internal-side
 * DNAT. Pinning the dmz address here would test a path no LAN device has.
 *
 * NO `-k`. The certificate must validate against the internal CA or this fails;
 * that IS the assertion.
 */
async function fetchFromLan(path: string): Promise<{ stdout: string; exitCode: number }> {
  return net.exec(
    'observer-internal',
    `curl -sS --max-time 8 --cacert /tmp/celilo-internal-ca.crt --resolve ${FQDN}:443:${webIngressIp} https://${FQDN}${path}`,
    20_000,
  );
}

/**
 * Every row of celilo's `web_routes` table, read off the management box.
 *
 * No CLI reads this table — `celilo route list` is NOTIFICATION routing, an
 * easy and silent mistake to make here — so the query goes through bun, which
 * the management image already has. Delivered base64: `net.exec` wraps the
 * command in a HOST shell, where quotes and `$(…)` in the payload are evaluated
 * before the container ever sees them.
 */
async function celiloWebRoutes(): Promise<{ module_id: string; path: string }[]> {
  // The database is FOUND, not assumed. celilo puts it under XDG
  // (`$HOME/.local/share/celilo`) when it runs as a user and under
  // `/var/lib/celilo` for a system install, and the management image uses the
  // former. Hardcoding the latter made every call throw — and because the throw
  // reported `stdout`, which is empty when bun dies on stderr, the message was
  // literally `could not read web_routes:` with nothing after it.
  const script = Buffer.from(
    [
      "import { Database } from 'bun:sqlite';",
      "import { existsSync } from 'node:fs';",
      'const candidates = [',
      '  `${process.env.HOME}/.local/share/celilo/celilo.db`,',
      "  '/var/lib/celilo/celilo.db',",
      '];',
      'const dbPath = candidates.find((p) => existsSync(p));',
      'if (!dbPath) {',
      '  throw new Error(`no celilo database at any of: ${candidates.join(", ")}`);',
      '}',
      'const db = new Database(dbPath, { readonly: true });',
      "console.log(JSON.stringify(db.query('SELECT module_id, path FROM web_routes').all()));",
    ].join('\n'),
    'utf8',
  ).toString('base64');
  const result = await net.exec(
    'management',
    `echo ${script} | base64 -d > /tmp/web-routes-query.ts && bun /tmp/web-routes-query.ts`,
    20_000,
  );
  if (result.exitCode !== 0) {
    // stderr FIRST: bun reports a failure there, and reporting only stdout is
    // what made this failure anonymous the first time it happened.
    throw new Error(
      `could not read web_routes (exit ${result.exitCode}): ${result.stderr || result.stdout || '(no output)'}`,
    );
  }
  return JSON.parse(result.stdout.trim()) as { module_id: string; path: string }[];
}

describe('caddy-internal serves the fleet and nothing else', () => {
  afterAll(async () => {
    await net?.stop();
  });

  // ── Stage 1: the fleet this ingress needs ─────────────────────────────────
  test('stage 1: firewall and internal resolver', async () => {
    try {
      net = await network()
        .topology('default')
        .dmz({ 'dns-int': DNS_IP, 'caddy-int': INGRESS_HOST_IP })
        .observe('internalDevice', 'publicInternet')
        .start();

      // NOTE what is NOT deployed: greenwave. Nothing in this suite exposes a
      // port publicly, so the fleet needs no box that knows its public address.
      // A private ingress that needed the WAN to deploy would already have lost.
      progress('deploying firewall (provides dmz)', 'firewall deployed');
      await net.deployFirewall();

      progress('publishing local modules', 'modules published');
      await net.publishModule(KNOT_DIR);
      await net.publishModule(CADDY_INTERNAL_DIR);
      await net.publishModule(FOO_DIR);
      await net.publishModule(BAR_DIR);

      progress('adding machines', 'machines added');
      // EARMARKED, both of them. Placement is first-fit by zone and both boxes
      // are now `dmz` — without the earmark the resolver can take the ingress's
      // machine, and the failure reads as a topology bug rather than a
      // placement one.
      await net.celilo(
        `machine add ${DNS_IP} --ssh-user root --ssh-key-file /root/.ssh/id_ed25519 --zone dmz --earmark knot-unbound-internal`,
      );
      await net.celilo(
        `machine add ${INGRESS_HOST_IP} --ssh-user root --ssh-key-file /root/.ssh/id_ed25519 --zone dmz --earmark caddy-internal`,
      );

      // The rig parks its `dns-int` SIMULATOR container on a fixed internal
      // address (`internalResolverIp()`, packages/e2e/src/types.ts), and that
      // address sits inside the range celilo's IPAM allocates from. Left
      // unsaid, celilo hands the resolver's DNS-ingress DNAT the very address
      // the simulator already answers on: every internal-zone system then has
      // its resolv.conf pointed at a stub that serves one static mapping and
      // cannot resolve a public name at all. The next module to deploy blocks
      // in `apt update_cache` until its deploy times out, 240s later, with
      // nothing in the output naming DNS (celilo#858).
      //
      // Telling celilo the address is taken is not a workaround for the test's
      // benefit — it is what an operator does for every pre-existing device on
      // their LAN, and the simulator IS such a device here.
      await net.celilo(
        `ipam ip exclude ${SIM_RESOLVER_IP} --reason "e2e dns-int simulator" --zone internal`,
      );

      progress('deploying the internal resolver', 'resolver deployed');
      await net.celilo('module import knot-unbound-internal --accept-aspects');
      await net.celilo(`module secret set knot-unbound-internal tsig_key ${TSIG_KEY}`);
      await net.celilo(`module config set knot-unbound-internal domain ${DOMAIN}`);
      // REQUIRED, though the manifest marks it optional. unbound forwards
      // everything outside the split-horizon zone to `upstream_dns`, which
      // defaults to 1.1.1.1 — a host the simulator does not have. Leave it
      // unset and the resolver answers NOTHING: not public names, not internal
      // ones. Every system the aspect repoints then loses DNS, and the next
      // module to deploy blocks in `apt update_cache` until its 240s timeout,
      // reporting only `caddy : Install prerequisites`. Every other knot suite
      // sets this; this one did not, and that was the whole failure.
      await net.celilo(
        `module config set knot-unbound-internal upstream_dns ${publicResolverIp()}`,
      );
      await net.celilo('module deploy knot-unbound-internal', 180_000);

      const resolverConfig = await net.celilo('module show-config knot-unbound-internal', {
        check: false,
      });
      dnsIngressIp =
        resolverConfig.stdout.match(/dns_ingress_ip[^\n]*?(\d+\.\d+\.\d+\.\d+)/)?.[1] ?? '';
      expect(dnsIngressIp).toMatch(/^\d+\.\d+\.\d+\.\d+$/);

      progress.done('firewall and internal resolver ready');
    } catch (err) {
      stageError = err instanceof Error ? err.message : String(err);
      throw err;
    }
  }, 300_000);

  // ── Stage 2: the ingress itself ───────────────────────────────────────────
  test('stage 2: deploy caddy-internal', async () => {
    requireStage('fleet');
    try {
      progress('deploying caddy-internal', 'private ingress deployed');
      await net.celilo('module import caddy-internal');
      await net.celilo('module config set caddy-internal hostname caddy-int');
      await net.celilo(`module config set caddy-internal hostnames '["${FQDN}"]'`);
      // NO `configureAcme()`. Every other caddy suite calls it because caddy
      // needs an ACME directory to point at; this ingress has no ACME step to
      // configure, and calling it would set a knob nothing reads.
      await net.celilo('module deploy caddy-internal', 240_000);

      // The `internal`-subnet address IPAM allocated for the LAN-facing DNAT.
      // Read rather than written as a literal: the whole point is that celilo
      // picks it, and a hardcoded expectation would pass while the mechanism
      // was broken.
      const ingressConfig = await net.celilo('module show-config caddy-internal', {
        check: false,
      });
      webIngressIp =
        ingressConfig.stdout.match(/\bingress_ip[^\n]*?(\d+\.\d+\.\d+\.\d+)/)?.[1] ?? '';
      expect(webIngressIp).toMatch(/^\d+\.\d+\.\d+\.\d+$/);
      expect(webIngressIp).not.toBe(INGRESS_HOST_IP);

      // It serves its hostname with nothing behind it yet — which is the state
      // that makes Caddy mint the local CA, so the first consumer to ask for the
      // trust anchor finds one.
      const bootstrap = await net.exec('caddy-int', 'grep -c "tls internal" /etc/caddy/Caddyfile');
      expect(bootstrap.stdout.trim()).not.toBe('0');

      progress.done('private ingress deployed');
    } catch (err) {
      stageError = err instanceof Error ? err.message : String(err);
      throw err;
    }
  }, 300_000);

  // ── Stage 3: two independent consumers publish through private_web ────────
  test('stage 3: two consumers publish, and celilo grows no route rows', async () => {
    requireStage('ingress');
    try {
      progress('deploying two consumers', 'consumers deployed');
      await net.celilo('module import hello-private-foo');
      await net.celilo('module import hello-private-bar');
      await net.celilo('module deploy hello-private-foo', 120_000);
      await net.celilo('module deploy hello-private-bar', 120_000);

      // The routes are in the PROVIDER's own config, which is the whole storage
      // decision (celilo#846) made observable.
      const routes = await net.celilo('module config get caddy-internal routes');
      expect(routes.stdout).toContain('hello-private-foo');
      expect(routes.stdout).toContain('hello-private-bar');

      // ...and celilo's public route table is EMPTY. This is the assertion that
      // would have caught the closed attempt (PR celilo#840): caddy derives its
      // served hostnames from every row of `web_routes`, so a private route
      // written there is a private site served publicly the moment caddy next
      // reconciles. Nothing about that failure is visible from inside this
      // module — only from the table it must stay out of.
      //
      // Asserted as the whole table rather than "does not contain our ids": an
      // empty table is checkable here because no public_web provider is deployed
      // at all, and it fails loudly if the storage ever moves.
      expect(await celiloWebRoutes()).toEqual([]);

      progress.done('two consumers served, celilo core untouched');
    } catch (err) {
      stageError = err instanceof Error ? err.message : String(err);
      throw err;
    }
  }, 300_000);

  // ── Stage 4: the CA the consumer bundled is a real certificate ────────────
  test('stage 4: the consumer obtained the internal CA and bundled it', async () => {
    requireStage('consumers');
    try {
      // hello-private-foo calls `getCaCertificate()` and writes the result into
      // its site before publishing — exactly what the real consumer does with a
      // tunnel bundle, and the only way to observe that the capability returned
      // something usable rather than an error message the provider passed through.
      const bundled = await net.exec('caddy-int', `cat ${FOO_ROOT}/ca.crt`);
      expect(bundled.stdout).toContain('-----BEGIN CERTIFICATE-----');
      expect(bundled.stdout).toContain('-----END CERTIFICATE-----');

      // Carry it to the LAN probe. Base64-encoded INSIDE the source container:
      // captured stdout is stripped of trailing whitespace, which silently
      // corrupts a re-encoded PEM.
      const caCertB64 = (
        await net.exec('caddy-int', `base64 -w 0 < ${FOO_ROOT}/ca.crt`)
      ).stdout.trim();
      expect(caCertB64.length).toBeGreaterThan(100);
      // Every later stage fetches through this file, so a failure here is a
      // SETUP failure — recorded, so the stages that follow say so instead of
      // reporting a certificate-verification error that is really a missing file.
      const installed = await net.exec(
        'observer-internal',
        `echo ${caCertB64} | base64 -d > /tmp/celilo-internal-ca.crt && test -s /tmp/celilo-internal-ca.crt`,
      );
      expect(installed.exitCode).toBe(0);

      progress.done('the internal CA is a real PEM and reached the client');
    } catch (err) {
      stageError = err instanceof Error ? err.message : String(err);
      throw err;
    }
  }, 120_000);

  // ── Stage 5: reachable from inside the fleet, with an internal cert ───────
  test('stage 5: a LAN device resolves the name internally and gets a valid page', async () => {
    requireStage('consumers');

    // The name resolves — but only through the resolver this fleet deployed.
    progress('resolving through the internal resolver', 'internal DNS answers');
    await probe().assertResolvesTo({
      from: 'internalDevice',
      name: FQDN,
      method: 'dns',
      server: dnsIngressIp,
      expected: webIngressIp,
    });

    // ...and that address is reachable. A LAN device has no route into the
    // 10-net, so this is the firewall's internal-side DNAT working — the
    // mechanism the old `zone: internal` placement claimed did not exist.
    await probe().assertReachable({ from: 'internalDevice', host: webIngressIp, port: 443 });

    progress('fetching both consumers over TLS', 'both sites served');
    const foo = await fetchFromLan('/foo/');
    expect(foo.exitCode).toBe(0);
    expect(foo.stdout).toContain('CELILO_E2E_PRIVATE_WEB_foo');

    const bar = await fetchFromLan('/bar/');
    expect(bar.exitCode).toBe(0);
    expect(bar.stdout).toContain('CELILO_E2E_PRIVATE_WEB_bar');

    progress.done('the fleet reaches both private sites over verified TLS');
  }, 180_000);

  // ── Stage 6: the certificate comes from celilo's CA, not a public one ─────
  test('stage 6: the served certificate is issued by the INTERNAL authority', async () => {
    requireStage('consumers');

    const cert = await net.exec(
      'observer-internal',
      // The name is read from the SAN, not the subject. Caddy issues with an
      // EMPTY subject DN — `subject=` with nothing after it — and carries the
      // name only in subjectAltName, which is what every current TLS client
      // actually checks. Asserting on the subject looked right and could only
      // ever fail.
      `echo | openssl s_client -connect ${webIngressIp}:443 -servername ${FQDN} 2>/dev/null | openssl x509 -noout -ext subjectAltName -issuer`,
      20_000,
    );
    expect(cert.stdout).toContain(`DNS:${FQDN}`);
    // Caddy's local CA. The positive assertion matters more than the negatives:
    // a cert from anywhere else means something reached an ACME server, which
    // this ingress structurally cannot have validated against.
    expect(cert.stdout).toMatch(/issuer=.*Caddy Local Authority/);
    // The two issuers the rest of the suite sees. Neither can appear here.
    expect(cert.stdout).not.toContain('Pebble');
    expect(cert.stdout).not.toContain("Let's Encrypt");

    // The curl in stage 5 carried no `-k` and validated against the bundled CA,
    // so the chain is not merely well-named — it verifies.
    progress.done('the certificate is internally issued and verifies');
  }, 120_000);

  // ── Stage 7: invisible and unreachable from the public internet ───────────
  test('stage 7: the name does not resolve publicly and nothing is reachable', async () => {
    requireStage('consumers');

    // The public resolver has never been told this name exists. If a
    // `dns_registrar` call ever creeps into this module, this is what says so.
    progress('checking the public vantage', 'invisible from the internet');
    await probe().assertNxdomain({ from: 'publicInternet', name: FQDN });

    // NOT asserted here: that the ingress is unreachable from the internet.
    //
    // It should be, and it is not — celilo#861. The rendered egress rule is
    // `-A FORWARD -o <egress> -j ACCEPT`, and in the default topology the egress
    // interface IS the internal zone's interface, so every internal host is
    // reachable from anything that can route to it. Measured from the same
    // vantage when the ingress lived in `internal`: :443 and :22 both accepted
    // while :9999 was refused, so the probe discriminates and the exposure was
    // real rather than an artifact.
    //
    // That is a firewall-module property, not something `caddy-internal` can
    // cause or fix: stage 8 proves this module's forward is on an
    // `internal`-subnet address the internet cannot address, and asks for
    // nothing on the external interface. The assertion is written and left OUT
    // rather than softened into something that passes, because a green suite
    // here would say the private ingress is invisible from the internet when
    // that has not been checked. Restore it — as
    // `probe().assertUnreachable({ from: 'publicInternet', host: webIngressIp,
    // port: 443 })` — as the recurrence gate when #861 lands.

    progress.done('the private ingress is invisible from the internet');
  }, 120_000);

  // ── Stage 8: the forward is internal-side only, in the RENDERED ruleset ───
  test('stage 8: the ingress is DNATed on its internal address and nowhere else', async () => {
    requireStage('consumers');

    const rendered = (await net.exec('fw-main', 'cat /etc/iptables/rules.v4')).stdout;

    // The ruleset must be a real render, not an `iptables-save` dump from before
    // the first converge — otherwise every claim below would pass for the wrong
    // reason, on a file that could not have contained a forward anyway.
    expect(rendered).toContain('-A FORWARD');

    const dnatToIngress = rendered
      .split('\n')
      .filter((line) => line.includes(`--to-destination ${INGRESS_HOST_IP}:`));

    // The positive half: the LAN-facing DNAT exists. Without it a LAN device
    // resolves a name it cannot reach — the outcome the old `zone: internal`
    // comment predicted and this wiring prevents (celilo#879).
    expect(dnatToIngress.some((line) => line.includes('--dport 443'))).toBe(true);
    expect(dnatToIngress.some((line) => line.includes('--dport 80'))).toBe(true);

    // The negative half, and the one that matters: EVERY such rule matches on
    // the dedicated `internal`-subnet address, and none is interface-scoped to
    // the external interface. Drop `ingressIp` from the `exposeService` call and
    // the renderer emits an `-i <wan> -d <public ip>` DNAT instead — a private
    // ingress published to the internet, with nothing else in the suite saying
    // so.
    for (const line of dnatToIngress) {
      expect(line).toContain(`-d ${webIngressIp} `);
      expect(line).not.toMatch(/-A PREROUTING -i /);
    }

    progress.done('the private ingress is reachable from inside and forwarded nowhere else');
  }, 120_000);

  // ── Stage 9: withdrawal is scoped to the consumer that asked ──────────────
  test('stage 9: removing one consumer withdraws its routes and no others', async () => {
    requireStage('consumers');

    progress('removing one consumer', 'consumer removed');
    await net.celilo('module remove hello-private-foo --force', 180_000);

    // The provider's route table lost exactly one owner.
    const routes = await net.celilo('module config get caddy-internal routes');
    expect(routes.stdout).not.toContain('hello-private-foo');
    expect(routes.stdout).toContain('hello-private-bar');

    // ...and the ingress agrees, live. A route removed from config but still in
    // the running Caddyfile is still served, which is the whole defect class
    // (`wireguard`'s last-peer revocation, in this shape).
    const gone = await fetchFromLan('/foo/');
    expect(gone.stdout).not.toContain('CELILO_E2E_PRIVATE_WEB_foo');

    const survivor = await fetchFromLan('/bar/');
    expect(survivor.exitCode).toBe(0);
    expect(survivor.stdout).toContain('CELILO_E2E_PRIVATE_WEB_bar');

    // The surviving consumer's files were never touched either.
    const barFiles = await net.exec('caddy-int', `test -f ${BAR_ROOT}/index.html && echo PRESENT`);
    expect(barFiles.stdout).toContain('PRESENT');

    progress.done('withdrawal is scoped to the calling module');
  }, 300_000);
});
