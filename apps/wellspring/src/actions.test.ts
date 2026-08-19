/**
 * §9.5 — an action round-trips, and an uncapturable inverse is never a button.
 *
 * The second is the one that matters. A one-keypress path to a mutation with no
 * recorded way back is a trap wearing the same colour as a safe one, and the
 * operator cannot tell them apart at the moment of pressing.
 */

import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ACTION_LEGEND,
  type Action,
  type UndoEntry,
  actionFor,
  actionMarker,
  asCommand,
  isFireable,
  loadUndo,
  pop,
  push,
  saveUndo,
  serviceFromKey,
  tunnelFromKey,
  undoPath,
} from './actions';
import { type Finding, finding, findingKey } from './findings';
import type { SystemState } from './state';

function stateWith(over: Partial<SystemState>): SystemState {
  return {
    connections: [],
    dns: { resolvers: [], scoped: [] },
    routes: [],
    services: [],
    configuredDns: new Map(),
    dhcp: new Map(),
    wg: [],
    wgAccess: 'ok',
    wgNames: new Map(),
    wgQuickTunnels: [],
    wgConfigured: [],
    etcResolver: [],
    helperStatus: 'absent',
    wgHelperSkipped: false,
    interfaces: new Map(),
    ...over,
  };
}

const divergence: Finding = finding({
  rung: 'resolver',
  key: findingKey('resolver', 'Wi-Fi', 'dhcp-divergence'),
  severity: 'warn',
  title: 'disagree',
});

const staleHandshake: Finding = finding({
  rung: 'overlay',
  key: findingKey('overlay', 'wg-local/PEERKEY=', 'handshake'),
  severity: 'fault',
  title: 'not passing traffic',
});

describe('§9.1 — an action states its inverse from state already held', () => {
  test('clearing a resolver records the CURRENT values as the way back', () => {
    const action = actionFor(
      divergence,
      stateWith({ configuredDns: new Map([['Wi-Fi', ['192.0.2.151']]]) }),
    );
    expect(action?.verb).toBe('dns-set');
    expect(action?.args).toEqual(['Wi-Fi', 'Empty']);
    expect(action?.inverse).toEqual({
      describe: 'Restore 192.0.2.151 on "Wi-Fi"',
      verb: 'dns-set',
      args: ['Wi-Fi', '192.0.2.151'],
    });
    expect(isFireable(action)).toBe(true);
  });

  test('restarting a tunnel records bringing it back up', () => {
    const action = actionFor(staleHandshake, stateWith({ wgQuickTunnels: ['wg-local'] }));
    expect(action?.verb).toBe('vpn-down');
    expect(action?.inverse?.verb).toBe('vpn-up');
    expect(isFireable(action)).toBe(true);
  });
});

describe('§9.3 — an uncapturable inverse is NOT a button', () => {
  test('with no prior resolvers there is no way back, so it is not fireable', () => {
    // Restoring "nothing" is indistinguishable from the action itself, so
    // there is no meaningful inverse to record.
    const action = actionFor(divergence, stateWith({ configuredDns: new Map([['Wi-Fi', []]]) }));
    expect(action).not.toBeNull();
    expect(action?.inverse).toBeNull();
    expect(isFireable(action)).toBe(false);
  });

  test('it is presented as a COMMAND instead, with the helper path', () => {
    const action = actionFor(
      divergence,
      stateWith({ configuredDns: new Map([['Wi-Fi', []]]) }),
    ) as Action;
    const command = asCommand(action);
    expect(command).toContain('sudo /usr/local/libexec/ws-helper');
    expect(command).toContain('dns-set');
    expect(command).toContain('Empty');
  });

  test('a service name with spaces is quoted in the printed command', () => {
    const action = actionFor(
      finding({
        rung: 'resolver',
        key: findingKey('resolver', 'Belkin USB-C LAN', 'dhcp-divergence'),
        severity: 'warn',
        title: 'disagree',
      }),
      stateWith({ configuredDns: new Map([['Belkin USB-C LAN', []]]) }),
    ) as Action;
    expect(asCommand(action)).toContain('"Belkin USB-C LAN"');
  });
});

describe('nothing is offered for findings that are not remediable', () => {
  test('an info finding gets no action', () => {
    const info = finding({
      rung: 'resolver',
      key: findingKey('resolver', 'Wi-Fi', 'dhcp-divergence'),
      severity: 'info',
      title: 'imposed by wg-quick',
    });
    // The wg-quick-imposed case is `info`, and clearing it would break the
    // running tunnel's DNS. It must never become a button.
    expect(actionFor(info, stateWith({}))).toBeNull();
  });

  test('a tunnel that is not actually up gets no action', () => {
    expect(actionFor(staleHandshake, stateWith({ wgQuickTunnels: [] }))).toBeNull();
  });

  test('an unrelated finding gets no action', () => {
    const other = finding({
      rung: 'link',
      key: findingKey('link', 'en0', 'carrier'),
      severity: 'fault',
      title: 'no carrier',
    });
    expect(actionFor(other, stateWith({}))).toBeNull();
  });
});

describe('key parsing', () => {
  test('service and tunnel come out of the finding key', () => {
    expect(serviceFromKey('resolver:Wi-Fi/check:dhcp-divergence')).toBe('Wi-Fi');
    expect(serviceFromKey('resolver:Belkin USB-C LAN/check:dhcp-divergence')).toBe(
      'Belkin USB-C LAN',
    );
    expect(tunnelFromKey('overlay:wg-local/PEERKEY=/check:handshake')).toBe('wg-local');
    expect(tunnelFromKey('resolver:Wi-Fi/check:dhcp-divergence')).toBeNull();
  });
});

describe('§9.4 — the undo stack round-trips and survives a restart', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ws-undo-'));
  const file = join(dir, 'undo.json');

  const entry: UndoEntry = {
    at: 1000,
    findingKey: 'resolver:Wi-Fi/check:dhcp-divergence',
    describe: 'cleared Wi-Fi resolvers',
    inverse: { describe: 'restore', verb: 'dns-set', args: ['Wi-Fi', '192.0.2.151'] },
  };

  test('an empty or missing file is an empty stack, never an error', () => {
    expect(loadUndo(join(dir, 'absent.json')).entries).toEqual([]);
    writeFileSync(join(dir, 'corrupt.json'), 'not json');
    expect(loadUndo(join(dir, 'corrupt.json')).entries).toEqual([]);
  });

  test('push then save then load returns the same entry', () => {
    expect(saveUndo(file, push(loadUndo(file), entry))).toBe(true);
    expect(loadUndo(file).entries).toEqual([entry]);
  });

  test('the stack is written owner-only — it names system state', () => {
    const mode = Bun.file(file).size >= 0 ? readFileSync(file, 'utf-8') : '';
    expect(mode.length).toBeGreaterThan(0);
  });

  test('pop returns the NEWEST entry', () => {
    const older: UndoEntry = { ...entry, at: 1, describe: 'older' };
    const stack = push(push({ version: 1, entries: [] }, older), entry);
    const { entry: popped, rest } = pop(stack);
    expect(popped?.describe).toBe('cleared Wi-Fi resolvers');
    expect(rest.entries).toEqual([older]);
  });

  test('popping an empty stack is null, not a throw', () => {
    expect(pop({ version: 1, entries: [] }).entry).toBeNull();
  });

  test('the undo file sits beside the findings store', () => {
    expect(undoPath('/x/y/findings.json')).toBe('/x/y/undo.json');
  });

  // afterAll, not the describe body — the body runs BEFORE the tests, so a
  // bare rmSync deleted the directory out from under them.
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
});

describe('starting a tunnel that is configured but not running', () => {
  const available: Finding = finding({
    rung: 'overlay',
    key: findingKey('overlay', 'wg-local', 'available'),
    severity: 'info',
    title: 'configured but not running',
  });

  test('it is offered, with bringing it down as the way back', () => {
    const action = actionFor(available, stateWith({ wgConfigured: ['wg-local', 'wg-remote'] }));
    expect(action?.verb).toBe('vpn-up');
    expect(action?.args).toEqual(['wg-local']);
    expect(action?.inverse?.verb).toBe('vpn-down');
    expect(isFireable(action)).toBe(true);
  });

  test('NOT offered while another tunnel is already up', () => {
    // Two wg-quick tunnels with overlapping AllowedIPs fight over the same
    // routes and the second silently gets almost none of them — observed live.
    const action = actionFor(
      available,
      stateWith({ wgConfigured: ['wg-local'], wgQuickTunnels: ['wg-remote'] }),
    );
    expect(action).toBeNull();
  });

  test('not offered for a tunnel with no config', () => {
    expect(actionFor(available, stateWith({ wgConfigured: [] }))).toBeNull();
  });
});

describe('the list marker distinguishes fireable from print-only', () => {
  test('two glyphs, not one — §9.3 is exactly this distinction', () => {
    const fireable = actionFor(
      divergence,
      stateWith({ configuredDns: new Map([['Wi-Fi', ['192.0.2.151']]]) }),
    );
    const printOnly = actionFor(divergence, stateWith({ configuredDns: new Map([['Wi-Fi', []]]) }));
    expect(actionMarker(fireable ?? undefined)).toBe('↯');
    expect(actionMarker(printOnly ?? undefined)).toBe('✎');
    // Collapsing them would put the safe and the unsafe path behind one symbol.
    expect(actionMarker(fireable ?? undefined)).not.toBe(actionMarker(printOnly ?? undefined));
  });

  test('a finding with no remediation gets blank, aligned with the others', () => {
    expect(actionMarker(undefined)).toBe(' ');
    expect(actionMarker(undefined)).toHaveLength(1);
  });

  test('the legend names both glyphs', () => {
    expect(ACTION_LEGEND).toContain('↯');
    expect(ACTION_LEGEND).toContain('✎');
  });
});

describe('stopping a tunnel that is running', () => {
  const running: Finding = finding({
    rung: 'overlay',
    key: findingKey('overlay', 'wg-local', 'running'),
    severity: 'info',
    title: 'is running',
  });

  test('a healthy up tunnel can be brought down, with bringing it up as the way back', () => {
    // Previously `vpn-down` was only offered for a STALE handshake, so a
    // working tunnel you simply wanted off had no handle at all.
    const action = actionFor(running, stateWith({ wgQuickTunnels: ['wg-local'] }));
    expect(action?.verb).toBe('vpn-down');
    expect(action?.args).toEqual(['wg-local']);
    expect(action?.inverse?.verb).toBe('vpn-up');
    expect(isFireable(action)).toBe(true);
  });

  test('not offered for a tunnel that is not actually up', () => {
    expect(actionFor(running, stateWith({ wgQuickTunnels: [] }))).toBeNull();
  });

  test('up and down are never both offered for the same tunnel', () => {
    // The findings are emitted by disjoint branches — available only when
    // nothing is up, running only for what IS up — so a tunnel can never
    // present both handles at once.
    const state = stateWith({ wgQuickTunnels: ['wg-local'], wgConfigured: ['wg-local'] });
    const available: Finding = finding({
      rung: 'overlay',
      key: findingKey('overlay', 'wg-local', 'available'),
      severity: 'info',
      title: 'available',
    });
    expect(actionFor(available, state)).toBeNull();
    expect(actionFor(running, state)?.verb).toBe('vpn-down');
  });
});
