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
/** Where celilo deploys the signal module — an ordinary `internal` system. */
const SIGNAL_HOST_IP = '192.168.0.60';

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
      net = await network().internal({ signal: SIGNAL_HOST_IP }).withSignalRelease().start();

      progress('adding the signal host', 'machine added');
      await net.celilo(`machine add ${SIGNAL_HOST_IP} --ssh-user root`);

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
      const alerts = JSON.parse(
        (await net.celilo('alerts list --json')).stdout.trim() || '[]',
      ) as { key: string; severity: string; message: string }[];

      const link = alerts.find((a) => a.key === 'module:signal/check:account_linked');
      expect(link).toBeDefined();
      // A fresh install has not been through the QR scan: reachable but unable
      // to send. That is a WARNING — never paged for, never silently healthy.
      // Treating it as a failure would make every first deploy look broken.
      expect(link?.severity).toBe('warning');
      expect(link?.message).toContain('not linked yet');

      // The daemon itself is fine — which is only true because the libsignal
      // native we built loaded. Without it there is no daemon to talk to.
      expect(alerts.some((a) => a.key === 'module:signal/check:daemon_responding')).toBe(
        false,
      );
      expect(run.stdout).toContain('signal');

      progress.done('unlinked account reported');
    } catch (error) {
      stageError = 'stage 2';
      throw error;
    }
  }, 300_000);

  test('stage 3: a non-secret question is picked up across processes', async () => {
    requireStage('stage 3');
    try {
      progress('adding a person and an ack-capable route', 'route added');
      await net.celilo('person add peter --timezone UTC');
      await net.celilo(`route add peter signal --address ${PETER} --can-ack`);

      progress('raising a config question on the bus', 'question raised');
      // Raised through the CLI, so it lands in the bus database the way a
      // deploy's question does — a DIFFERENT process from the responder that
      // will pick it up. A watch-based responder would see nothing here.
      await net.celilo(
        'events emit config.required.demo.admin_email ' +
          `'{"scope":"demo","key":"admin_email","description":"Address for ACME"}'`,
      );

      progress('running the responder', 'poll complete');
      const poll = await net.celilo('alerts poll', 120_000);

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
          `'{"scope":"demo","key":"api_token","description":"Provider API token"}'`,
      );

      const poll = await net.celilo('alerts poll', 120_000);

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
});
