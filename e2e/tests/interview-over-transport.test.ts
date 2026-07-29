/**
 * E2E test: answering a deploy interview from a phone, headlessly.
 *
 * This is the payoff the whole alerting design was shaped around. An alert and
 * an interview question are the same message with different reply semantics,
 * so one transport carries both — the send path, the token table and the
 * inbound path are shared, and only what `targetId` points at differs.
 *
 * What is proven here that no unit test can:
 *
 *   1. A question raised on the bus by one process is DELIVERED by the
 *      responder running in another. (`bus.watch` fires only for in-process
 *      emissions, which is exactly the bug this catches.)
 *   2. The reply travels the real inbound path — simulator → receive → token
 *      lookup → sender match → answer published — and the waiting query gets it.
 *   3. A `secret.*` question is REFUSED over the transport even on a headless
 *      box with a perfectly good route. That refusal is a security property,
 *      not a preference, so it gets an e2e assertion rather than only a unit one.
 *
 * The simulator is used rather than the real signal-cli because this test needs
 * a human to reply on cue. `signal-contract.test.ts` is what keeps the simulator
 * honest against the actual binary.
 */

import { afterAll, describe, expect, test } from 'bun:test';
import { network, progress } from '@celilo/e2e';
import type { NetworkHandle } from '@celilo/e2e/types';

const SIM = 'http://192.168.0.91:8080';
const PETER = '+15550001';

describe('answering a deploy interview over a notification transport', () => {
  let net: NetworkHandle;
  let stageError: string | null = null;

  function requireStage(label: string) {
    if (stageError) throw new Error(`Skipped ${label} — prior stage failed (${stageError})`);
  }

  /** Everything the simulator has been asked to send. */
  async function sentMessages(): Promise<{ recipient: string; message: string }[]> {
    const result = await net.exec('management', `curl -s ${SIM}/_control/sent`);
    return JSON.parse(result.stdout.trim() || '[]');
  }

  /** Queue a reply as if a human typed it. */
  async function reply(from: string, body: string): Promise<void> {
    const payload = JSON.stringify({ from, body });
    await net.exec(
      'management',
      `curl -s -X POST ${SIM}/_control/inbound -H 'Content-Type: application/json' -d '${payload}'`,
    );
  }

  afterAll(async () => {
    await net?.stop();
  });

  test('stage 1: a route can be configured and reaches the transport', async () => {
    try {
      net = await network().withSignalSim().start();

      progress('waiting for the signal simulator', 'simulator ready');
      await net.waitFor(
        async () => {
          const result = await net.exec(
            'management',
            `curl -s -o /dev/null -w '%{http_code}' ${SIM}/api/v1/check`,
          );
          return result.stdout.trim() === '200';
        },
        60_000,
        'signal simulator up',
      );

      progress('importing and configuring the signal module', 'signal configured');
      await net.celilo('module import signal');
      await net.celilo('module config set signal rpc_url http://192.168.0.91:8080');

      progress('adding a person and an ack-capable route', 'route added');
      await net.celilo('person add peter --timezone UTC');
      await net.celilo(`route add peter signal --address ${PETER} --can-ack`);

      const routes = await net.celilo('route list');
      expect(routes.stdout).toContain('peter');
      expect(routes.stdout).toContain(PETER);

      progress.done('route configured');
    } catch (error) {
      stageError = 'stage 1';
      throw error;
    }
  }, 300_000);

  test('stage 2: a non-secret question is delivered and the reply answers it', async () => {
    requireStage('stage 2');
    try {
      progress('raising a config question on the bus', 'question raised');
      // Raised through the CLI, so it lands in the bus database the way a
      // deploy's question does — a different process from the responder.
      await net.celilo(
        `events emit config.required.demo.admin_email ` +
          `'{"scope":"demo","key":"admin_email","description":"Address for ACME"}'`,
      );

      progress('running the responder so it delivers the question', 'question delivered');
      await net.celilo('alerts poll');

      const delivered = await sentMessages();
      const question = delivered.find((m) => m.message.includes('admin_email'));
      expect(question).toBeDefined();
      expect(question?.recipient).toBe(PETER);

      // The token instruction is bare and last — someone answering from a
      // phone should not have to parse a menu.
      const token = /reply ([0-9A-Z]{6})/.exec(question?.message ?? '')?.[1];
      expect(token).toBeDefined();

      progress('replying as the operator would', 'reply sent');
      await reply(PETER, `${token} admin@iamtheinternet.org`);
      await net.celilo('alerts poll');

      progress('checking the answer reached the waiting question', 'answer published');
      const events = await net.celilo('events tail --limit 20');
      expect(events.stdout).toContain('admin@iamtheinternet.org');

      progress.done('interview answered over the transport');
    } catch (error) {
      stageError = 'stage 2';
      throw error;
    }
  }, 300_000);

  test('stage 3: a secret question is never delivered over the transport', async () => {
    requireStage('stage 3');
    try {
      const before = (await sentMessages()).length;

      progress('raising a secret question', 'secret question raised');
      await net.celilo(
        `events emit secret.required.demo.api_token ` +
          `'{"scope":"demo","key":"api_token","description":"Provider API token"}'`,
      );
      await net.celilo('alerts poll');

      const after = await sentMessages();
      // Nothing new, and specifically nothing naming the secret. Typing a
      // credential into a chat puts it in the transport's message store and
      // the device's history before the responder ever sees it — the
      // out-of-band write the interview protocol requires is meaningless when
      // the inbound channel is itself the leak.
      expect(after.length).toBe(before);
      expect(after.some((m) => m.message.includes('api_token'))).toBe(false);

      progress.done('secret question refused');
    } catch (error) {
      stageError = 'stage 3';
      throw error;
    }
  }, 300_000);
});
