/**
 * E2E test: the deploy-interview path over a real notification transport.
 *
 * An alert and an interview question are the same message with different reply
 * semantics, so one transport carries both — the send path, the token table and
 * the inbound path are shared, and only what `targetId` points at differs. This
 * exercises that against a genuinely deployed signal module.
 *
 * ── WHAT THIS PROVES, AND WHAT IT CANNOT ───────────────────────────────────
 *
 * Proves:
 *   1. The signal module DEPLOYS inside a sealed network. Its release tarball
 *      is served by the sim internet rather than the download being skipped —
 *      skipping it would prove nothing about the real path.
 *   2. `target_ip` derives from the infrastructure the module landed on, so the
 *      transport is reachable at an address nobody configured by hand.
 *   3. A question raised on the bus by ONE process is picked up by the
 *      responder in ANOTHER. (`bus.watch` fires only for in-process emissions;
 *      this is the failure that would otherwise reach production silently.)
 *   4. A `secret.*` question is REFUSED before any transport call, on a
 *      headless box with a perfectly good route. That is a security property,
 *      so it gets an e2e assertion rather than only a unit one.
 *   5. A never-linked account is REPORTED degraded — reachable but unable to
 *      send. The transport's own health check is how an operator learns their
 *      alerting channel is dead, the one thing that cannot be discovered by
 *      waiting for an alert.
 *   6. signal-cli runs on AARCH64, using the libsignal native we build
 *      ourselves (upstream publishes no linux-aarch64 build). Without it the
 *      daemon dies at startup, so a passing stage 2 is proof the native
 *      loaded.
 *
 * Cannot prove: that a message reaches a phone. That needs a LINKED Signal
 * account, and CDSI/SVR2 remote attestation makes a local substitute
 * impossible — DNS and even the TLS trust store are ours in e2e, attestation
 * is not. See design.md D16. The delivered-and-answered loop is covered
 * against the simulator in `apps/celilo/src/services/alerting/*.test.ts`.
 * ───────────────────────────────────────────────────────────────────────────
 */

import { afterAll, describe, expect, test } from 'bun:test';
import { network, progress } from '@celilo/e2e';
import type { NetworkHandle } from '@celilo/e2e/types';

const PETER = '+15550001';
/**
 * Where celilo deploys the signal module — a system on celilo's CONTROL PLANE,
 * which is the zone its manifest declares (#436): it holds the operator's
 * Signal identity and its job is to report on everything while depending on
 * nothing. It used to be placed on `internal`, which selection accepted only
 * because the manifest then said `internal` too; once the manifest moved, every
 * run failed with "No infrastructure available for zone 'secure-mgmt'".
 */
const SIGNAL_HOST_IP = '10.226.120.60';

describe('deploy interviews over a notification transport', () => {
  let net: NetworkHandle;
  let stageError: string | null = null;

  function requireStage(label: string) {
    if (stageError) throw new Error(`Skipped ${label} — prior stage failed (${stageError})`);
  }

  afterAll(async () => {
    await net?.stop();
  });

  test('stage 1: the signal module deploys inside a sealed network', async () => {
    try {
      net = await network().secureMgmt({ signal: SIGNAL_HOST_IP }).withSignalRelease().start();

      progress('adding the signal host', 'machine added');
      await net.celilo(`machine add ${SIGNAL_HOST_IP} --ssh-user root --zone secure-mgmt`);

      progress('importing and configuring the signal module', 'signal configured');
      await net.celilo('module import signal');
      // The release tarball is SERVED by the sim internet. A module that
      // fetches an artifact from the internet must still be deployable inside
      // a sealed network, and the honest way to test that is to serve it.
      await net.celilo('module config set signal release_base_url http://signal-release.lab');
      // The libsignal aarch64 native, built from the module's own recipe at
      // build-infra time and served from our apt repo — the same mechanism
      // production uses, just a different host.
      await net.celilo(
        'module config set signal libsignal_deb_url ' +
          'http://apt.celilo.lab/pool/libsignal-jni_0.96.3_arm64.deb',
      );
      await net.celilo('module secret set signal account_number +15551234567');

      progress('deploying signal', 'signal deployed');
      const deploy = await net.celilo('module deploy signal', 280_000);

      // The deploy records the system it landed on. That record is where hooks
      // read the daemon's address from (`systems[]`), and it exists only
      // because this was a real deploy — which is the point of doing one.
      expect(deploy.stdout).toContain(SIGNAL_HOST_IP);

      const modules = await net.celilo('module list');
      expect(modules.stdout).toContain('signal');

      // #435: the module landed in the zone its manifest declares. This is the
      // assertion that was missing when signal shipped declaring a hosted
      // system it had no terraform for — the machine path was forced by the
      // test, so nobody found out until a real fleet chose a container.
      const zone = await net.celilo('module show-zone signal');
      expect(zone.stdout).toContain('secure-mgmt');
      expect(deploy.stdout).not.toContain('10.226.1.');

      // Who celilo can reach, and by which policy. Set up BEFORE any monitor
      // runs: an alert captures its escalation policy when it FIRES and a
      // later refresh does not adopt one, so assigning the policy afterwards
      // would leave every alert here un-pageable and stage 2b would be
      // asserting nothing.
      progress('configuring who gets paged', 'escalation configured');
      await net.celilo('person add peter --timezone UTC');
      await net.celilo(`route add peter signal --address ${PETER} --can-ack`);
      await net.celilo('escalation-policy add oncall');
      await net.celilo('escalation-policy step oncall peter signal --after 0m');
      await net.celilo('escalation-policy assign oncall signal');

      progress.done('signal deployed from the sim internet');
    } catch (error) {
      stageError = 'stage 1';
      throw error;
    }
  }, 300_000);

  test('stage 2: a never-linked account is reported degraded, not healthy', async () => {
    requireStage('stage 2');
    try {
      // No `monitor add` here on purpose: a module declaring
      // hooks.health_check.interval gets a monitor on first deploy, so
      // watching a transport is the default rather than something to
      // remember. Asserting that is more valuable than creating one.
      progress('checking the monitor was created by the deploy', 'monitor found');
      const monitors = await net.celilo('monitor list');
      expect(monitors.stdout).toContain('signal');

      progress('running the health check', 'health check complete');
      const run = await net.celilo('monitor run signal', 120_000);

      // `monitor run` prints a summary; the alert it produced is the real
      // surface, and carries the key, severity and message.
      const alerts = JSON.parse((await net.celilo('alerts list --json')).stdout.trim() || '[]') as {
        key: string;
        severity: string;
        message: string;
      }[];

      const link = alerts.find((a) => a.key === 'module:signal/check:account_linked');
      expect(link).toBeDefined();
      // A fresh install has not been through the QR scan: reachable but unable
      // to send. That is a WARNING — never paged for, never silently healthy.
      // Treating it as a failure would make every first deploy look broken.
      expect(link?.severity).toBe('warning');
      expect(link?.message).toContain('not linked yet');

      // The endpoint itself answers — which is only true because the libsignal
      // native we built loaded. Without it there is no daemon to talk to.
      // Named rpc_endpoint_answers rather than daemon_responding on purpose:
      // it proves the socket replies, NOT that celilo can read messages off it
      // (#541). That distinction is what let a refused-receive daemon report
      // healthy for a week.
      expect(alerts.some((a) => a.key === 'module:signal/check:rpc_endpoint_answers')).toBe(false);
      expect(run.stdout).toContain('signal');

      progress.done('unlinked account reported');
    } catch (error) {
      stageError = 'stage 2';
      throw error;
    }
  }, 300_000);

  /**
   * The seam #450 lived in, and the reason it reached production.
   *
   * `notification.ts` called `rpcEndpoint(...)` without importing it. The
   * capability factory threw `ReferenceError` the moment it was invoked, and
   * the loader rendered that as "signal does not provide the notification
   * capability" — pointing at deployment when the cause was a missing import.
   * Every configuration surface checked out; alerts fired; nothing was ever
   * delivered; and the sweep said `0 notified`, which is byte-identical to a
   * night when there was nothing to send.
   *
   * So this asserts on DELIVERY, not on the alert row: that celilo got as far
   * as calling into the transport. It cannot assert a message reached a phone
   * — that needs a LINKED account and CDSI/SVR2 attestation makes a local
   * substitute impossible (design D16) — but "the capability loaded and was
   * invocable" is precisely what broke, and it is fully observable here.
   */
  test('stage 2b: a firing alert reaches the transport, and a failure names why', async () => {
    requireStage('stage 2b');
    try {
      progress('sweeping until the alert is past its grace window', 'sweep delivered');
      // The sweep holds a newly-fired alert for a grace period before paging.
      // Poll the real condition rather than sleeping through it.
      let sweepOut = '';
      await net.waitFor(
        async () => {
          sweepOut = (await net.celilo('alerts sweep', 90_000)).stdout;
          return sweepOut.includes('FAILED') || sweepOut.includes('1 notified');
        },
        210_000,
        'the sweep attempts a delivery',
        () => `last sweep output:\n${sweepOut}`,
      );

      // Accounted for, not dropped. `0 notified` and nothing else is the
      // output that made #450 invisible for the length of the rollout.
      expect(sweepOut).toContain('FAILED module:signal/check:account_linked');

      // The load-bearing assertion. This exact sentence is what the capability
      // loader emits when the module's factory cannot be constructed — the
      // #450 signature. Its absence means the factory was built and
      // `notification.send` was actually called; the send then failed at the
      // daemon, because the account has never been through the QR scan.
      expect(sweepOut).not.toContain('does not provide the notification capability');

      const reason = (sweepOut.match(/FAILED module:signal\/check:account_linked: (.*)/) ?? [])[1];
      expect(reason?.trim().length ?? 0).toBeGreaterThan(0);
      // A capability-resolution failure is the one class of failure that
      // leaves no other trace anywhere — nothing reaches signal-cli, so its
      // journal is silent too. Anything mentioning the capability here means
      // celilo never got to the transport.
      expect(reason).not.toContain('capability');

      progress.done(`delivery attempted through the transport; failed with: ${reason}`);
    } catch (error) {
      stageError = 'stage 2b';
      throw error;
    }
  }, 300_000);

  test('stage 3: a non-secret question is picked up across processes', async () => {
    requireStage('stage 3');
    try {
      progress('raising a config question on the bus', 'question raised');
      // Raised through the CLI, so it lands in the bus database the way a
      // deploy's question does — a DIFFERENT process from the responder that
      // will pick it up. A watch-based responder would see nothing here.
      await net.celilo(
        'events emit config.required.demo.admin_email ' +
          // The REAL ConfigRequiredPayload shape — `module`, not `scope`.
          // A synthetic payload is rejected as malformed by the responders
          // that consume this family, so getting it right is the test.
          `'{"module":"demo","key":"admin_email","type":"string","required":true,` +
          `"description":"Address for ACME"}'`,
      );

      progress('running the responder', 'poll complete');
      // `--ask-after 0` skips the grace: this stage is about what happens when
      // NO responder is attached, and stage 5 covers the grace itself.
      const poll = await net.celilo('alerts poll --ask-after 0', 120_000);

      // The account is never linked here, so the send genuinely fails. Two
      // things must hold, and the second is the one worth an e2e:
      //   1. the responder FOUND the question — raised by another process, so
      //      a watch-based responder would have seen nothing at all;
      //   2. the failure is REPORTED, not swallowed. A deploy blocked on a
      //      question nobody received looks exactly like a slow deploy.
      expect(poll.stdout).toContain('COULD NOT BE DELIVERED');
      expect(poll.stdout).toContain('config.required.demo.admin_email');

      progress.done('question picked up across processes');
    } catch (error) {
      stageError = 'stage 3';
      throw error;
    }
  }, 300_000);

  test('stage 4: a secret question is refused before any transport call', async () => {
    requireStage('stage 4');
    try {
      progress('raising a secret question', 'secret question raised');
      await net.celilo(
        'events emit secret.required.demo.api_token ' +
          `'{"module":"demo","key":"api_token","type":"string","required":true,` +
          `"description":"Provider API token"}'`,
      );

      const poll = await net.celilo('alerts poll --ask-after 0', 120_000);

      // Nothing naming the secret leaves celilo. Typing a credential into a
      // chat puts it in the transport's message store and the device's history
      // before the responder ever sees it — the out-of-band write the
      // interview protocol requires is meaningless when the inbound channel is
      // itself the leak.
      // Refused before any transport call, so it is not even counted as a
      // failed delivery — nothing about it left celilo at all.
      expect(poll.stdout).not.toContain('api_token');
      expect(poll.stdout).not.toContain('secret.required');

      progress.done('secret question refused');
    } catch (error) {
      stageError = 'stage 4';
      throw error;
    }
  }, 300_000);

  /**
   * Two responders can see the same question: the wire bridge in `api-serve`
   * (or a terminal responder) watches the interview families, and this
   * transport polls an overlapping set.
   *
   * The bus itself is fine with that — first reply wins, the rest are
   * audit-only stale-replies. The problem is NOISE: a phone that buzzes about
   * a question you are already answering at a terminal is a phone you learn to
   * ignore, and then it fails to reach you when something is actually wrong.
   *
   * So a question is left alone for a grace period. This proves the transport
   * declines to race a responder it cannot even see.
   */
  test('stage 5: a fresh question is left for an attached responder', async () => {
    requireStage('stage 5');
    try {
      progress('attaching a responder', 'responder attached');
      // base64 rather than a heredoc: dockerExec wraps the command in an outer
      // host shell, where heredocs and nested quotes silently mangle.
      const values = Buffer.from(
        JSON.stringify({ config: { 'demo.smtp_host': 'mail.iamtheinternet.org' } }),
      ).toString('base64');
      await net.exec('management', `echo ${values} | base64 -d > /tmp/responder-values.json`);

      // Attached FIRST, on purpose: a bus watch seeds its high-water mark to
      // MAX(id) at registration, so a responder started after the question was
      // raised never sees it. Durations need units — a bare number is
      // milliseconds, and `--max-duration 30` exits in 30ms.
      await net.exec(
        'management',
        'nohup celilo events respond --values /tmp/responder-values.json ' +
          '--idle-timeout 8s --max-duration 60s > /tmp/responder.log 2>&1 & echo started',
      );

      progress('raising a question while it is attached', 'question raised');
      await net.celilo(
        'events emit config.required.demo.smtp_host ' +
          `'{"module":"demo","key":"smtp_host","type":"string","required":true,` +
          `"description":"Mail relay"}'`,
      );

      // Default grace — the question is seconds old, so the transport must
      // NOT take it. This is the assertion the whole stage exists for.
      const poll = await net.celilo('alerts poll', 120_000);
      expect(poll.stdout).not.toContain('smtp_host');
      expect(poll.stdout).not.toContain('question(s) asked');

      progress('waiting for the attached responder to answer', 'answered');
      await net.waitFor(
        async () => {
          const tail = await net.celilo('events tail --limit 30');
          return tail.stdout.includes('mail.iamtheinternet.org');
        },
        60_000,
        'attached responder answered',
      );

      progress('checking the attached responder won', 'verified');
      // And the transport still never asked — the question was answered by
      // whoever was actually present, which is the entire point.
      const after = await net.celilo('alerts poll --ask-after 0', 120_000);
      expect(after.stdout).not.toContain('smtp_host');

      progress.done('attached responder won; transport stayed quiet');
    } catch (error) {
      stageError = 'stage 5';
      throw error;
    }
  }, 300_000);
});
