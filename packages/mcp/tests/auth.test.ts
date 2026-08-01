import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { RO_GRANTS, RW_GRANTS, formatSetupReport, grantLine, setupAuth } from '../src/auth';
import { loadConfig } from '../src/config';
import { isReadOnlyPath } from '../src/tools-from-registry';

// D7 / Slice 5: the apt-upgrade tool is mutating, so it must route through the
// RW principal only — the RO grant set must never include its op.
test('celilo_apt_upgrade is a write op (RW-only): RO cannot invoke it', () => {
  expect(isReadOnlyPath(['apt-upgrade'])).toBe(false);
  expect(RO_GRANTS).not.toContain('apt-upgrade');
});

// The module journal is a READ-ONLY diagnostic (fix-signal-inbound-delivery,
// Decision 5). It must route on the RO principal — a diagnostic reachable only
// via the RW key is one an operator won't reach for mid-incident.
test('celilo_module_journal is a read op (RO-routable)', () => {
  expect(isReadOnlyPath(['module', 'journal'])).toBe(true);
  expect(RO_GRANTS).toContain('module:journal');
});

let dir: string;
let keyDir: string;
let configPath: string;

/** Fake keygen: write a plausible pub/priv pair so setupAuth can read the pub. */
const fakeKeyGen = (keyPath: string, comment: string) => {
  mkdirSync(dirname(keyPath), { recursive: true });
  writeFileSync(keyPath, 'PRIVATE');
  writeFileSync(`${keyPath}.pub`, `ssh-ed25519 AAAAfakebase64 ${comment}\n`);
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'celilo-mcp-auth-'));
  keyDir = join(dir, 'ssh');
  configPath = join(dir, 'config.json');
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

test('enrolls both principals with the right grants', () => {
  const report = setupAuth({ keyDir, configPath, generateKey: fakeKeyGen });
  const [ro, rw] = report.principals;

  expect(ro.name).toBe('celilo-mcp-ro');
  expect(ro.grants).toEqual(RO_GRANTS);
  expect(ro.generated).toBe(true);

  expect(rw.name).toBe('celilo-mcp-rw');
  expect(rw.grants).toEqual(RW_GRANTS);
});

test('grant line is the exact `celilo api grant` command', () => {
  const report = setupAuth({ keyDir, configPath, generateKey: fakeKeyGen });
  const roLine = grantLine(report.principals[0]);
  expect(roLine).toBe(
    `celilo api grant celilo-mcp-ro --key ${join(keyDir, 'celilo-mcp-ro')}.pub --can ${RO_GRANTS.join(',')}`,
  );
  expect(grantLine(report.principals[1])).toContain('--can *');
});

test('persists key paths into config when server/defaultUser are set', () => {
  writeFileSync(configPath, JSON.stringify({ server: 'celilo-mgr', defaultUser: 'peba' }));
  setupAuth({ keyDir, configPath, generateKey: fakeKeyGen });

  const config = loadConfig(configPath);
  expect(config.roKeyPath).toBe(join(keyDir, 'celilo-mcp-ro'));
  expect(config.rwKeyPath).toBe(join(keyDir, 'celilo-mcp-rw'));
});

test('does not overwrite an existing key (generated=false)', () => {
  fakeKeyGen(join(keyDir, 'celilo-mcp-ro'), 'celilo-mcp-ro');
  let calls = 0;
  const report = setupAuth({
    keyDir,
    configPath,
    generateKey: (p, c) => {
      calls++;
      fakeKeyGen(p, c);
    },
  });
  expect(report.principals[0].generated).toBe(false);
  expect(calls).toBe(1); // only the rw key was generated
});

test('formatted report includes both grant lines and the authorized-keys install step', () => {
  const report = setupAuth({ keyDir, configPath, generateKey: fakeKeyGen });
  const text = formatSetupReport(report);
  expect(text).toContain('celilo api grant celilo-mcp-ro');
  expect(text).toContain('celilo api grant celilo-mcp-rw');
  expect(text).toContain('celilo api authorized-keys');
});
