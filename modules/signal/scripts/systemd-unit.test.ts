/**
 * The daemon must be started in a mode where celilo can actually READ.
 *
 * This is the whole bug, and it lives in a systemd unit template rather than
 * in any TypeScript — which is why nothing else here can catch it.
 *
 * signal-cli's `--receive-mode` defaults to `on-start`, which registers a
 * STRONG receive handler. That both starts a continuous receive thread and
 * makes `Manager.isReceiving()` permanently true, so:
 *
 *   - every inbound message is drained off the Signal server by the daemon
 *     itself and pushed to an SSE stream on /api/v1/events that celilo is not
 *     connected to — the reply arrives and is thrown away;
 *   - celilo's `receive` JSON-RPC call is refused outright with
 *     "Receive command cannot be used if messages are already being received."
 *
 * Verified in signal-cli 0.14.6: DaemonCommand.java:78, :114;
 * ManagerImpl.java:1494-1501, :1605; ReceiveCommand.java:125.
 *
 * `manual` registers the handler as WEAK — no receive thread, `isReceiving()`
 * false, and `receive` drains the server-side queue on demand. That is celilo's
 * polling model, and the ack path cannot work without it.
 */

import { describe, expect, test } from 'bun:test';

const UNIT = await Bun.file(
  new URL('../ansible/roles/signal/templates/signal-cli.service.j2', import.meta.url),
).text();

describe('signal-cli systemd unit', () => {
  test('starts the daemon with auto-receive DISABLED', () => {
    expect(UNIT).toContain('--receive-mode=manual');
  });

  test('the flag is on the ExecStart line, not merely mentioned in a comment', () => {
    const execStart = UNIT.slice(UNIT.indexOf('ExecStart='));
    expect(execStart).toContain('--receive-mode=manual');
    expect(execStart).toContain('daemon --http');
  });
});
