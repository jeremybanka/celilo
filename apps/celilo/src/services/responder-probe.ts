/**
 * Responder liveness probe.
 *
 * busInterview waits forever for a reply (timeoutMs: 0 by design). For
 * non-interactive callers (no TTY, no piped responder) that means a
 * silent hang. The probe gives those callers a way to fail fast: emit
 * a short-timeout query on the bus, return whether any responder was
 * listening.
 *
 * Responders register a `responder.probe` watch and reply with their
 * kind. As long as one is running on the same bus DB, the probe sees
 * a reply and returns true.
 */

import { defineEvents, openBus } from '@celilo/event-bus';

const NO_SCHEMAS = defineEvents({});

export const RESPONDER_PROBE_EVENT = 'responder.probe' as const;

export interface ResponderProbeReply {
  kind: 'terminal' | 'programmatic' | 'daemon';
  emittedBy: string;
}

/**
 * Probe the bus for a live responder.
 *
 * @param busDbPath sqlite path the bus and any responder share
 * @param timeoutMs how long to wait for a reply (default 1500ms)
 * @returns true if at least one responder replied within the window
 */
export async function probeForResponder(busDbPath: string, timeoutMs = 1500): Promise<boolean> {
  const bus = openBus({ dbPath: busDbPath, events: NO_SCHEMAS });
  try {
    const replies = await bus.query(RESPONDER_PROBE_EVENT as never, {} as never, {
      timeoutMs,
      pollIntervalMs: 100,
      expect: 'first',
    });
    return replies.length > 0;
  } finally {
    bus.close();
  }
}
