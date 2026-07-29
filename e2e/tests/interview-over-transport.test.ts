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
 *   5. An unlinked account is REPORTED failing. The transport's own health
 *      check is how an operator learns their alerting channel is dead — the
 *      one thing that cannot be discovered by waiting for an alert.
 *
 * Cannot prove: that a message reaches a phone. That needs a LINKED Signal
 * account, and CDSI/SVR2 remote attestation makes a local substitute
 * impossible — DNS and even the TLS trust store are ours in e2e, attestation
 * is not. See design.md D16. The delivered-and-answered loop is covered
 * against the simulator in `apps/celilo/src/services/alerting/*.test.ts`.
 * ───────────────────────────────────────────────────────────────────────────
 */

import { afterAll, describe, expect, test } from 'bun:test';
import { arch } from 'node:os';
import { network, progress } from '@celilo/e2e';
import type { NetworkHandle } from '@celilo/e2e/types';

/**
 * signal-cli needs `libsignal-client`, which upstream ships for x86_64 only —
 * on arm64 the daemon dies at startup with "no signal_jni in
 * java.library.path" regardless of which tarball is installed. That is an
 * upstream binary constraint, not something the simulation can route around,
 * so this test states it and skips rather than failing misleadingly on an
 * Apple-silicon workstation. The x86_64 contract test
 * (`signal-contract.test.ts`) pins `--platform=linux/amd64` and runs anywhere.
 */
const CAN_RUN_SIGNAL_CLI = arch() === 'x64';

const PETER = '+15550001';
/** Where celilo deploys the signal module — an ordinary `internal` system. */
const SIGNAL_HOST_IP = '192.168.0.60';

// A skipped suite otherwise reports a 0s green tick, which reads as "covered"
// when nothing ran. Say so out loud instead.
describe('signal host architecture', () => {
  test('reports when the deploy suite cannot run here', () => {
    if (!CAN_RUN_SIGNAL_CLI) {
      progress.done(
        `SKIPPED on ${arch()}: signal-cli needs libsignal-client, which upstream ships ` +
          'for x86_64 only. The deploy stages below did not run.',
      );
    }
    expect(typeof CAN_RUN_SIGNAL_CLI).toBe('boolean');
  });
});

describe.skipIf(!CAN_RUN_SIGNAL_CLI)(
  'deploy interviews over a notification transport',
  () => {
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
      await net.celilo('module secret set signal account_number +15551234567');

      progress('deploying signal', 'signal deployed');
      await net.celilo('module deploy signal', 280_000);

      // Derived from the infrastructure the module landed on — not settable,
      // which is exactly why this has to be a real deploy.
      const config = await net.celilo('module config list signal');
      expect(config.stdout).toContain(SIGNAL_HOST_IP);

      progress.done('signal deployed from the sim internet');
    } catch (error) {
      stageError = 'stage 1';
      throw error;
    }
  }, 300_000);

  test('stage 2: an unlinked account is reported failing, not healthy', async () => {
    requireStage('stage 2');
    try {
      progress('monitoring the transport', 'monitor created');
      await net.celilo('monitor add signal --interval 15m');

      progress('running the health check', 'health check complete');
      const run = await net.celilo('monitor run signal', 120_000);

      expect(run.stdout).toContain('account_linked');
      expect(run.stdout).not.toContain('0 failing');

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

      // The send fails (unlinked account) and that failure is reported rather
      // than swallowed. What matters here is that the question was FOUND: a
      // responder that never saw it would report nothing at all.
      expect(poll.stdout).toContain('transport');

      const pending = await net.celilo('events list-pending');
      expect(pending.stdout).toContain('admin_email');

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
      expect(poll.stdout).not.toContain('api_token');

      const pending = await net.celilo('events list-pending');
      expect(pending.stdout).toContain('api_token');

      progress.done('secret question refused');
    } catch (error) {
      stageError = 'stage 4';
      throw error;
    }
  }, 300_000);
  },
);
