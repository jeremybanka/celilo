/**
 * §9 — actions, and the inverse every one of them records first.
 *
 * This is what makes a remediation button defensible. The risk in changing DNS
 * on a network you are already lost on is not the change — it is having no way
 * back. With a recorded inverse the worst case is a round trip.
 *
 * The rule that follows from that, and the reason §9.3 exists: **if the prior
 * state cannot be read, the action is not offered as a button.** It is printed
 * as a command instead. An action whose inverse could not be captured is one
 * the operator would be performing blind, and a one-keypress path to that is a
 * trap wearing the same colour as a safe one.
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { CommandRunner } from './exec';
import type { Finding } from './findings';
import { HELPER_PATH, checkHelper, helperFacts } from './helper/guard';
import type { SystemState } from './state';

/**
 * A mutation, its inverse, and how to describe both.
 *
 * `verb`/`args` and `inverseVerb`/`inverseArgs` are helper verbs — the helper
 * validates them again on its own side, so this is a proposal, never a trusted
 * command.
 */
export interface Action {
  /** The finding this remediates. Ties the undo entry back to a cause. */
  findingKey: string;
  describe: string;
  verb: string;
  args: string[];
  /** Null when the prior state could not be read — then it is NOT a button. */
  inverse: { describe: string; verb: string; args: string[] } | null;
}

/** A performed action, persisted so `ws undo` survives a restart. */
export interface UndoEntry {
  at: number;
  findingKey: string;
  describe: string;
  inverse: { describe: string; verb: string; args: string[] };
}

export interface UndoStack {
  version: 1;
  entries: UndoEntry[];
}

/**
 * PURE — what, if anything, can be fired for this finding.
 *
 * Deliberately narrow. Every entry here is a mutation that runs as root, so the
 * set grows only with a reason, and each one must be able to state its inverse
 * from state wellspring already has.
 */
export function actionFor(finding: Finding, state: SystemState): Action | null {
  // Revert a service's resolvers to whatever DHCP offers.
  if (finding.key.endsWith('/check:dhcp-divergence') && finding.severity === 'warn') {
    const service = serviceFromKey(finding.key);
    if (!service) return null;
    const prior = state.configuredDns.get(service) ?? [];
    return {
      findingKey: finding.key,
      describe: `Clear the resolvers configured on "${service}" so it uses the DHCP-supplied ones`,
      verb: 'dns-set',
      args: [service, 'Empty'],
      // The inverse needs the CURRENT values. An empty prior set is not a
      // capturable inverse — restoring "nothing" would be indistinguishable
      // from the action itself, so this becomes a printed command instead.
      inverse:
        prior.length > 0
          ? {
              describe: `Restore ${prior.join(', ')} on "${service}"`,
              verb: 'dns-set',
              args: [service, ...prior],
            }
          : null,
    };
  }

  // Start a tunnel that is configured but not running.
  if (finding.key.endsWith('/check:available')) {
    const tunnel = /^overlay:(.+)\/check:available$/.exec(finding.key)?.[1];
    if (!tunnel || !state.wgConfigured.includes(tunnel)) return null;
    // Do not offer to start one while another is already up: two wg-quick
    // tunnels with overlapping AllowedIPs fight over the same routes, and the
    // second silently gets almost none of them.
    if (state.wgQuickTunnels.length > 0) return null;
    return {
      findingKey: finding.key,
      describe: `Bring the tunnel "${tunnel}" up`,
      verb: 'vpn-up',
      args: [tunnel],
      // It was down before, so bringing it down again is the way back.
      inverse: { describe: `Bring "${tunnel}" back down`, verb: 'vpn-down', args: [tunnel] },
    };
  }

  // Stop a tunnel that is running.
  if (finding.key.endsWith('/check:running')) {
    const tunnel = /^overlay:(.+)\/check:running$/.exec(finding.key)?.[1];
    if (!tunnel || !state.wgQuickTunnels.includes(tunnel)) return null;
    return {
      findingKey: finding.key,
      describe: `Bring the tunnel "${tunnel}" down`,
      verb: 'vpn-down',
      args: [tunnel],
      // It was up before, so bringing it up again is the way back.
      inverse: { describe: `Bring "${tunnel}" back up`, verb: 'vpn-up', args: [tunnel] },
    };
  }

  // Restart a tunnel whose handshake has gone stale.
  if (finding.key.endsWith('/check:handshake') && finding.severity === 'fault') {
    const tunnel = tunnelFromKey(finding.key);
    if (!tunnel || !state.wgQuickTunnels.includes(tunnel)) return null;
    return {
      findingKey: finding.key,
      describe: `Bring the tunnel "${tunnel}" down`,
      verb: 'vpn-down',
      args: [tunnel],
      // It was up before, so bringing it up again is a real inverse.
      inverse: {
        describe: `Bring "${tunnel}" back up`,
        verb: 'vpn-up',
        args: [tunnel],
      },
    };
  }

  return null;
}

/** PURE — `resolver:Wi-Fi/check:dhcp-divergence` → `Wi-Fi`. */
export function serviceFromKey(key: string): string | null {
  return /^resolver:(.+)\/check:dhcp-divergence$/.exec(key)?.[1] ?? null;
}

/** PURE — `overlay:wg-local/PEERKEY/check:handshake` → `wg-local`. */
export function tunnelFromKey(key: string): string | null {
  const target = /^overlay:(.+)\/check:handshake$/.exec(key)?.[1];
  return target ? (target.split('/')[0] ?? null) : null;
}

/**
 * PURE — §9.3. Is this safe to offer as ONE KEYPRESS?
 *
 * Only when the inverse was captured. Everything else is printed, so the
 * operator performs it knowing there is no recorded way back.
 */
export type FireableAction = Action & { inverse: NonNullable<Action['inverse']> };

export function isFireable(action: Action | null): action is FireableAction {
  return action !== null && action.inverse !== null;
}

/**
 * PURE — the list marker for a finding's remediation.
 *
 * Two glyphs, not one, because §9.3's distinction is the whole point: `↯` can
 * be fired here and has a recorded way back, `✎` is a command you run yourself
 * with no recorded way back. Collapsing them would put the safe and the
 * unsafe path behind the same symbol, which is exactly the trap that section
 * exists to avoid.
 */
export function actionMarker(action: Action | undefined): string {
  if (!action) return ' ';
  return isFireable(action) ? '↯' : '✎';
}

/** PURE — the legend, defined once so both surfaces say the same thing. */
// Surface-NEUTRAL wording. One legend shared by the TUI and the menu, so they
// cannot drift on what the glyphs mean — which means it cannot name a keystroke
// that only one of them has.
export const ACTION_LEGEND = '↯ reversible, way back recorded · ✎ no way back — run it yourself';

/** PURE — the command to print when it is not fireable. */
export function asCommand(action: Action): string {
  return `sudo ${HELPER_PATH} ${action.verb} ${action.args.map(quote).join(' ')}`;
}

function quote(arg: string): string {
  return /^[A-Za-z0-9._-]+$/.test(arg) ? arg : JSON.stringify(arg);
}

/**
 * The helper must be verified before EVERY privileged invocation, not trusted
 * from install time — the interesting attack is the file changing afterwards.
 */
export function helperUsable(): { ok: true } | { ok: false; reason: string } {
  return checkHelper(helperFacts());
}

// ---------------------------------------------------------------------------
// The undo stack
// ---------------------------------------------------------------------------

const EMPTY_STACK: UndoStack = { version: 1, entries: [] };

export function undoPath(storePath: string): string {
  return join(dirname(storePath), 'undo.json');
}

/** I/O — never throws. A corrupt stack is an empty one. */
export function loadUndo(path: string): UndoStack {
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf-8')) as UndoStack;
    return parsed.version === 1 && Array.isArray(parsed.entries) ? parsed : { ...EMPTY_STACK };
  } catch {
    return { ...EMPTY_STACK };
  }
}

/** I/O — a FAILED WRITE MUST BLOCK THE ACTION. See `performAction`. */
export function saveUndo(path: string, stack: UndoStack): boolean {
  try {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `${JSON.stringify(stack, null, 2)}\n`, { mode: 0o600 });
    return true;
  } catch {
    return false;
  }
}

/** PURE — push an entry. Newest last. */
export function push(stack: UndoStack, entry: UndoEntry): UndoStack {
  return { version: 1, entries: [...stack.entries, entry] };
}

/** PURE — the most recent action and the stack without it. */
export function pop(stack: UndoStack): { entry: UndoEntry | null; rest: UndoStack } {
  const entries = [...stack.entries];
  const entry = entries.pop() ?? null;
  return { entry, rest: { version: 1, entries } };
}

export type ActionOutcome =
  | { ok: true; entry: UndoEntry }
  | { ok: false; reason: string; performed: false };

/**
 * Perform an action, recording its inverse FIRST.
 *
 * The ordering is the safety property, and so is the failure mode: if the
 * inverse cannot be PERSISTED, the action does not run. A mutation whose undo
 * record was silently lost is worse than not acting at all, because the
 * operator believes there is a way back.
 */
export async function performAction(
  action: Action,
  run: CommandRunner,
  undoFile: string,
  nowMs: number,
): Promise<ActionOutcome> {
  if (!isFireable(action)) {
    return {
      ok: false,
      performed: false,
      reason: 'the prior state could not be read, so there is no recorded way back',
    };
  }

  const guard = helperUsable();
  if (!guard.ok) return { ok: false, performed: false, reason: guard.reason };

  const entry: UndoEntry = {
    at: nowMs,
    findingKey: action.findingKey,
    describe: action.describe,
    inverse: action.inverse,
  };

  if (!saveUndo(undoFile, push(loadUndo(undoFile), entry))) {
    return {
      ok: false,
      performed: false,
      reason: `could not persist the undo record to ${undoFile} — refusing to act without a way back`,
    };
  }

  const result = await run(['sudo', HELPER_PATH, action.verb, ...action.args], 15_000);
  if (result.code !== 0) {
    // The action failed, so its undo entry is a lie. Take it back off.
    saveUndo(undoFile, pop(loadUndo(undoFile)).rest);
    return {
      ok: false,
      performed: false,
      reason: `helper refused or failed: ${result.stderr.trim() || `exit ${result.code}`}`,
    };
  }
  return { ok: true, entry };
}

/** §9.4 — reverse the most recent action. */
export async function undoLast(
  run: CommandRunner,
  undoFile: string,
): Promise<{ ok: boolean; message: string }> {
  const { entry, rest } = pop(loadUndo(undoFile));
  if (!entry) return { ok: false, message: 'nothing to undo' };

  const guard = helperUsable();
  if (!guard.ok) return { ok: false, message: guard.reason };

  const result = await run(
    ['sudo', HELPER_PATH, entry.inverse.verb, ...entry.inverse.args],
    15_000,
  );
  if (result.code !== 0) {
    // Leave the entry in place: it is still the way back, and dropping it
    // because one attempt failed would discard the only record of how.
    return {
      ok: false,
      message: `undo failed, entry KEPT: ${result.stderr.trim() || `exit ${result.code}`}`,
    };
  }
  saveUndo(undoFile, rest);
  return { ok: true, message: entry.inverse.describe };
}
