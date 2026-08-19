import { describe, expect, test } from 'bun:test';
import {
  diffRuleset,
  driftAgainstLive,
  parseRuleset,
  parseSnapshot,
  snapshotCommand,
} from './ruleset-diff';

const MASQ = '-A POSTROUTING -s 10.0.10.0/24 -o vlan192 -j MASQUERADE';
const DNS_DNAT =
  '-A PREROUTING -d 192.168.0.253 -p udp --dport 53 -j DNAT --to-destination 10.0.10.53:53';

function ruleset(nat: string[], filter: string[] = []): string {
  return [
    '# Managed by celilo',
    '*nat',
    ':PREROUTING ACCEPT [0:0]',
    ...nat,
    'COMMIT',
    '*filter',
    ':FORWARD DROP [0:0]',
    ...filter,
    'COMMIT',
    '',
  ].join('\n');
}

describe('parseRuleset', () => {
  test('qualifies each rule with its table and drops comments, chains and COMMIT', () => {
    expect(parseRuleset(ruleset([MASQ], ['-A FORWARD -o vlan192 -j ACCEPT']))).toEqual([
      `nat ${MASQ}`,
      'filter -A FORWARD -o vlan192 -j ACCEPT',
    ]);
  });

  test('the same rule from iptables-save and from the renderer compare equal', () => {
    // iptables-save carries counters and reports --state in kernel order; the
    // renderer writes neither. Without normalising both, every converge would
    // read as removing rules it is in fact re-rendering.
    const saved = '[42:1337] -A  FORWARD  -m state --state RELATED,ESTABLISHED -j ACCEPT';
    const rendered = '-A FORWARD -m state --state ESTABLISHED,RELATED -j ACCEPT';
    expect(parseRuleset(`*filter\n${saved}\nCOMMIT`)).toEqual(
      parseRuleset(`*filter\n${rendered}\nCOMMIT`),
    );
  });

  test('normalises implicit host masks and redundant protocol match modules', () => {
    const saved =
      '-A PREROUTING -d 10.77.20.10/32 -p tcp -m tcp --dport 53 -j DNAT --to-destination 10.77.30.10:53';
    const rendered =
      '-A PREROUTING -d 10.77.20.10 -p tcp --dport 53 -j DNAT --to-destination 10.77.30.10:53';
    expect(parseRuleset(`*nat\n${saved}\nCOMMIT`)).toEqual(
      parseRuleset(`*nat\n${rendered}\nCOMMIT`),
    );
  });
});

describe('diffRuleset', () => {
  test('a removal celilo previously rendered is attributable — the registry explains it', () => {
    const diff = diffRuleset({
      rendered: ruleset([MASQ]),
      persisted: ruleset([MASQ, DNS_DNAT]),
      previous: ruleset([MASQ, DNS_DNAT]),
    });
    expect(diff.removals).toEqual([`nat ${DNS_DNAT}`]);
    expect(diff.attributable).toEqual([`nat ${DNS_DNAT}`]);
    expect(diff.unattributable).toEqual([]);
  });

  test('a rule celilo never rendered is UNATTRIBUTABLE — the incident case', () => {
    // The hand-added SNAT that a converge silently erased: persisted (someone
    // ran iptables-save into rules.v4) but absent from what celilo last
    // rendered, so no registry change explains removing it.
    const handAdded = '-A POSTROUTING -o vlan192 -j MASQUERADE';
    const diff = diffRuleset({
      rendered: ruleset([MASQ]),
      persisted: ruleset([MASQ, handAdded]),
      previous: ruleset([MASQ]),
    });
    expect(diff.unattributable).toEqual([`nat ${handAdded}`]);
    expect(diff.attributable).toEqual([]);
  });

  test('no previous render → bootstrap, and nothing is held against the operator', () => {
    const diff = diffRuleset({
      rendered: ruleset([MASQ]),
      persisted: ruleset([MASQ, DNS_DNAT]),
      previous: null,
    });
    expect(diff.bootstrap).toBe(true);
    expect(diff.unattributable).toEqual([]);
  });

  test('a converge that removes nothing is clean', () => {
    const same = ruleset([MASQ, DNS_DNAT]);
    const diff = diffRuleset({ rendered: same, persisted: same, previous: same });
    expect(diff.removals).toEqual([]);
    expect(diff.bootstrap).toBe(false);
  });
});

describe('driftAgainstLive', () => {
  test('reports live rules missing from the persisted file', () => {
    const drift = driftAgainstLive(ruleset([MASQ]), ruleset([MASQ, DNS_DNAT]));
    expect(drift).toEqual([`nat ${DNS_DNAT}`]);
  });

  test('is empty when the live table matches what is persisted', () => {
    expect(driftAgainstLive(ruleset([MASQ]), ruleset([MASQ]))).toEqual([]);
  });

  test('does not report iptables-save canonicalisation as live-only drift', () => {
    const persisted = [
      '*nat',
      '-A PREROUTING -d 10.77.20.10 -p tcp --dport 53 -j DNAT --to-destination 10.77.30.10:53',
      'COMMIT',
      '*filter',
      '-A INPUT -i enp5s0 -p tcp --dport 22 -j DROP',
      '-A FORWARD -d 10.77.20.11 -p udp --dport 53 -j ACCEPT',
      'COMMIT',
    ].join('\n');
    const live = [
      '*nat',
      '-A PREROUTING -d 10.77.20.10/32 -p tcp -m tcp --dport 53 -j DNAT --to-destination 10.77.30.10:53',
      'COMMIT',
      '*filter',
      '-A INPUT -i enp5s0 -p tcp -m tcp --dport 22 -j DROP',
      '-A FORWARD -d 10.77.20.11/32 -p udp -m udp --dport 53 -j ACCEPT',
      'COMMIT',
    ].join('\n');

    expect(driftAgainstLive(persisted, live)).toEqual([]);
  });
});

describe('snapshotCommand / parseSnapshot', () => {
  const run = (persisted: string, previous: string | null, live: string) =>
    parseSnapshot(
      [
        '#CELILO-SECTION persisted',
        persisted,
        '#CELILO-SECTION previous',
        ...(previous === null ? [] : ['#CELILO-PREV-PRESENT', previous]),
        '#CELILO-SECTION live',
        live,
      ].join('\n'),
    );

  test('reads all three inputs in one round trip', () => {
    expect(snapshotCommand('/etc/iptables/rules.v4')).toContain(
      '/etc/iptables/rules.v4.celilo-prev',
    );
    expect(snapshotCommand('/etc/iptables/rules.v4')).toContain('iptables-save');
  });

  test('splits the sections back apart', () => {
    const snap = run('*nat\nCOMMIT', '*filter\nCOMMIT', '*mangle\nCOMMIT');
    expect(snap.persisted).toBe('*nat\nCOMMIT');
    expect(snap.previous).toBe('*filter\nCOMMIT');
    expect(snap.live).toBe('*mangle\nCOMMIT');
  });

  test('an ABSENT previous render is null, not an empty ruleset', () => {
    // The difference decides bootstrap-vs-refuse, so it cannot ride on
    // emptiness: a genuinely empty prev file must not read as "never written".
    expect(run('*nat\nCOMMIT', null, '').previous).toBeNull();
    expect(run('*nat\nCOMMIT', '', '').previous).toBe('');
  });
});
