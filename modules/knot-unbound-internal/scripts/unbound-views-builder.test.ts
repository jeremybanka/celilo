import { describe, expect, test } from 'bun:test';
import {
  VIEWS_INCLUDE_PATH,
  buildReconcileRemoteScript,
  buildUnboundViewsConfig,
  viewName,
} from './unbound-views-builder';

const ZONES = [
  { zone: 'dmz', subnet: '10.0.10.0/24' },
  { zone: 'app', subnet: '10.0.20.0/24' },
  { zone: 'secure', subnet: '10.0.30.0/24' },
];

describe('buildUnboundViewsConfig', () => {
  test('maps each zone subnet to its view and replicates every override into every view', () => {
    const out = buildUnboundViewsConfig(ZONES, [
      { host: 'git.celilo.computer', ip: '10.0.10.10' },
      { host: 'auth.celilo.computer', ip: '10.0.10.10' },
    ]);

    expect(out).toContain('access-control-view: 10.0.10.0/24 dmz-view');
    expect(out).toContain('access-control-view: 10.0.20.0/24 app-view');
    expect(out).toContain('access-control-view: 10.0.30.0/24 secure-view');

    // Each zone view carries both fronted hosts at caddy's zone IP.
    for (const zone of ['dmz', 'app', 'secure']) {
      expect(out).toContain(`name: "${zone}-view"`);
    }
    expect(out.match(/git\.celilo\.computer\. 300 IN A 10\.0\.10\.10/g)).toHaveLength(3);
    expect(out.match(/auth\.celilo\.computer\. 300 IN A 10\.0\.10\.10/g)).toHaveLength(3);
    // view-first so non-fronted names fall through to the global stub.
    expect(out.match(/view-first: yes/g)).toHaveLength(3);
  });

  test('is deterministic — zones and overrides sorted, stable output', () => {
    const a = buildUnboundViewsConfig(ZONES, [
      { host: 'b.celilo.computer', ip: '10.0.10.10' },
      { host: 'a.celilo.computer', ip: '10.0.10.10' },
    ]);
    const b = buildUnboundViewsConfig([...ZONES].reverse(), [
      { host: 'a.celilo.computer', ip: '10.0.10.10' },
      { host: 'b.celilo.computer', ip: '10.0.10.10' },
    ]);
    expect(a).toBe(b);
    // a sorts before b within each view.
    expect(a.indexOf('a.celilo.computer')).toBeLessThan(a.indexOf('b.celilo.computer'));
  });

  test('no overrides → valid empty views with a placeholder anchor (first deploy)', () => {
    const out = buildUnboundViewsConfig(ZONES, []);
    expect(out).toContain('access-control-view: 10.0.10.0/24 dmz-view');
    expect(out).toContain('name: "dmz-view"');
    expect(out).not.toContain('local-data:');
    // The placeholder keeps each view clause non-empty (unbound-checkconf-valid).
    expect(out.match(/local-zone: "celilo-views-placeholder\.invalid\." static/g)).toHaveLength(3);
  });

  test('gatewayIps → /32 passthrough overrides + a no-override lan-passthrough view (ISS-0156)', () => {
    const out = buildUnboundViewsConfig(
      ZONES,
      [{ host: 'git.celilo.computer', ip: '10.0.10.10' }],
      ['10.0.10.1', '10.0.20.1'], // firewall dmz + app gateways (internal-NAT sources)
    );
    // More-specific /32 entries route the gateway sources to the passthrough view.
    expect(out).toContain('access-control-view: 10.0.10.1/32 lan-passthrough');
    expect(out).toContain('access-control-view: 10.0.20.1/32 lan-passthrough');
    // The passthrough view carries NO override → falls through to Knot → natIp.
    expect(out).toContain('name: "lan-passthrough"');
    const passthroughBlock = out.slice(out.indexOf('name: "lan-passthrough"'));
    expect(passthroughBlock).not.toContain('300 IN A');
  });

  test('no gatewayIps → no passthrough view', () => {
    const out = buildUnboundViewsConfig(ZONES, [{ host: 'x.celilo.computer', ip: '10.0.10.10' }]);
    expect(out).not.toContain('lan-passthrough');
  });

  test('no zones → managed header only (inert valid include)', () => {
    const out = buildUnboundViewsConfig([], [{ host: 'x.celilo.computer', ip: '10.0.10.10' }]);
    expect(out).toContain('# Managed by celilo');
    expect(out).not.toContain('view:');
    expect(out).not.toContain('access-control-view');
  });

  test('appends a trailing dot to hosts and drops empty entries', () => {
    const out = buildUnboundViewsConfig(
      [
        { zone: 'dmz', subnet: '10.0.10.0/24' },
        { zone: '', subnet: '10.0.99.0/24' }, // dropped (no name)
      ],
      [
        { host: 'already.fqdn.', ip: '10.0.10.10' },
        { host: 'no.dot.host', ip: '10.0.10.10' },
        { host: '', ip: '10.0.10.10' }, // dropped
      ],
    );
    expect(out).toContain('"already.fqdn. 300 IN A 10.0.10.10"');
    expect(out).toContain('"no.dot.host. 300 IN A 10.0.10.10"');
    expect(out).not.toContain('99.0/24'); // empty-zone entry filtered
    expect(out.match(/name: "/g)).toHaveLength(1); // only the dmz view
  });

  test('viewName is the stable per-zone name', () => {
    expect(viewName('dmz')).toBe('dmz-view');
  });
});

describe('buildReconcileRemoteScript', () => {
  const b64 = Buffer.from('server:\n', 'utf-8').toString('base64');

  test('is a single line with NO embedded newline (ssh-quote-safe)', () => {
    const script = buildReconcileRemoteScript(b64);
    expect(script).not.toContain('\n');
  });

  test('writes the include via base64 decode, validates, reloads, and is fail-safe', () => {
    const script = buildReconcileRemoteScript(b64);
    expect(script).toContain(`base64 -d > ${VIEWS_INCLUDE_PATH}`);
    expect(script).toContain('unbound-checkconf');
    expect(script).toContain('systemctl reload unbound');
    expect(script).toContain('echo RECONCILE_OK');
    // Fail-safe: backup is taken and restored on invalid config.
    expect(script).toContain(`cp -f ${VIEWS_INCLUDE_PATH} ${VIEWS_INCLUDE_PATH}.bak`);
    expect(script).toContain(`mv -f ${VIEWS_INCLUDE_PATH}.bak ${VIEWS_INCLUDE_PATH}`);
    expect(script).toContain('exit 1');
  });

  test('ensures the include directory exists', () => {
    const script = buildReconcileRemoteScript('Zm9v', '/etc/unbound/unbound.conf.d/celilo-views.conf');
    expect(script).toContain('mkdir -p /etc/unbound/unbound.conf.d');
  });

  test('decoding the embedded base64 round-trips the config content', () => {
    const cfg = buildUnboundViewsConfig(ZONES, [{ host: 'git.celilo.computer', ip: '10.0.10.10' }]);
    const script = buildReconcileRemoteScript(Buffer.from(cfg, 'utf-8').toString('base64'));
    const m = script.match(/printf %s '([^']+)'/);
    expect(m).not.toBeNull();
    const decoded = Buffer.from((m as RegExpMatchArray)[1], 'base64').toString('utf-8');
    expect(decoded).toBe(cfg);
  });
});
