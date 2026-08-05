/**
 * §8.7 — negative tests for the security boundary.
 *
 * This is not where to be brief. The `sudoers` entry names the helper path with
 * no arguments and no wildcards, so every restriction on what runs as root
 * lives in `validate()` and `checkHelper()`. If those are wrong, the machine has
 * a permanent passwordless-root hole.
 *
 * So the tests here are mostly about what must be REFUSED.
 */

import { describe, expect, test } from 'bun:test';
import { HELPER_PATH, checkHelper, includesDropInDir, isSafeUsername, sudoersLine } from './guard';
import {
  type InstallStep,
  SUDOERS_STAGING,
  placementStepIndex,
  planInstall,
  renderPlan,
  runInstall,
  validationStepIndex,
} from './install';
import { type LiveState, READ_ONLY_VERBS, VERBS, mutates, validate } from './verbs';

const LIVE: LiveState = {
  services: ['Wi-Fi', 'Belkin USB-C LAN'],
  tunnels: ['wg-local', 'wg-remote'],
};

const ok = (verb: string, args: string[] = []) => validate(verb, args, LIVE);

describe('the verb set is closed', () => {
  test('it is exactly these five', () => {
    expect([...VERBS]).toEqual(['dns-set', 'vpn-up', 'vpn-down', 'pf-show', 'wg-show']);
  });

  test('anything else is refused', () => {
    for (const verb of ['exec', 'sh', 'pf-load', 'dns-get', 'DNS-SET', '', '../pf-show']) {
      expect(validate(verb, [], LIVE).ok).toBe(false);
    }
  });

  test('packet-filter MUTATION is not a verb, and pf-show is read-only', () => {
    // -f loads an arbitrary ruleset: passwordless root by another name.
    const result = ok('pf-show');
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.argv).toEqual(['/sbin/pfctl', '-si', '-sr']);
      expect(result.argv).not.toContain('-f');
      expect(result.argv).not.toContain('-e');
      expect(result.argv).not.toContain('-d');
    }
    expect(mutates('pf-show')).toBe(false);
    expect(READ_ONLY_VERBS).toContain('wg-show');
  });
});

describe('argument injection is refused, per verb', () => {
  const INJECTIONS = [
    '; rm -rf /',
    '&& id',
    '| sh',
    '$(id)',
    '`id`',
    '\n/sbin/pfctl -f /tmp/evil',
    '../../etc/passwd',
    "Wi-Fi'; id; '",
    '--flag',
    '-rf',
  ];

  test('dns-set rejects an injected service name', () => {
    for (const bad of INJECTIONS) {
      expect(validate('dns-set', [bad, '192.0.2.1'], LIVE).ok).toBe(false);
    }
  });

  test('dns-set rejects an injected address', () => {
    for (const bad of INJECTIONS) {
      expect(validate('dns-set', ['Wi-Fi', bad], LIVE).ok).toBe(false);
    }
  });

  test('vpn-up/down reject an injected tunnel name', () => {
    for (const bad of INJECTIONS) {
      expect(validate('vpn-up', [bad], LIVE).ok).toBe(false);
      expect(validate('vpn-down', [bad], LIVE).ok).toBe(false);
    }
  });

  test('read-only verbs reject ANY argument', () => {
    for (const bad of [...INJECTIONS, 'extra']) {
      expect(validate('pf-show', [bad], LIVE).ok).toBe(false);
      expect(validate('wg-show', [bad], LIVE).ok).toBe(false);
    }
  });

  test('a second tunnel argument is refused rather than ignored', () => {
    // Ignoring extra arguments is how a caller smuggles one past validation.
    expect(validate('vpn-up', ['wg-local', 'wg-remote'], LIVE).ok).toBe(false);
  });
});

describe('validation checks LIVE STATE, not just a pattern', () => {
  test('a well-formed service that does not exist is refused', () => {
    // The pattern accepts it. Only the live check catches it — and a verb
    // acting on a service nobody has reasoned about is a verb out of contract.
    const result = validate('dns-set', ['Ethernet', '192.0.2.1'], LIVE);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain('no such network service');
  });

  test('a well-formed tunnel that has no config file is refused', () => {
    const result = validate('vpn-up', ['wg-nope'], LIVE);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain('no such tunnel configuration');
  });

  test('a service with spaces is accepted when it really exists', () => {
    // macOS service names contain spaces, so the pattern cannot be tight —
    // which is exactly why the live check is not optional.
    expect(validate('dns-set', ['Belkin USB-C LAN', '192.0.2.1'], LIVE).ok).toBe(true);
  });
});

describe('dns-set addresses must be literals', () => {
  test("a hostname is refused — resolving one is not this verb's job", () => {
    expect(validate('dns-set', ['Wi-Fi', 'resolver.example'], LIVE).ok).toBe(false);
  });

  test('an out-of-range octet is refused', () => {
    expect(validate('dns-set', ['Wi-Fi', '999.0.2.1'], LIVE).ok).toBe(false);
  });

  test('IPv4 and IPv6 literals are accepted', () => {
    expect(validate('dns-set', ['Wi-Fi', '192.0.2.1', '198.51.100.1'], LIVE).ok).toBe(true);
    expect(validate('dns-set', ['Wi-Fi', '2001:db8::1'], LIVE).ok).toBe(true);
  });

  test('`Empty` is accepted only alone', () => {
    expect(validate('dns-set', ['Wi-Fi', 'Empty'], LIVE).ok).toBe(true);
    expect(validate('dns-set', ['Wi-Fi', 'Empty', '192.0.2.1'], LIVE).ok).toBe(false);
    expect(validate('dns-set', ['Wi-Fi', '192.0.2.1', 'Empty'], LIVE).ok).toBe(false);
  });

  test('no addresses at all is refused rather than treated as Empty', () => {
    expect(validate('dns-set', ['Wi-Fi'], LIVE).ok).toBe(false);
  });

  test('the argv is CONSTRUCTED, never concatenated from input', () => {
    const result = validate('dns-set', ['Wi-Fi', '192.0.2.1'], LIVE);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.argv).toEqual([
        '/usr/sbin/networksetup',
        '-setdnsservers',
        'Wi-Fi',
        '192.0.2.1',
      ]);
      // Absolute path: never resolved through $PATH.
      expect(result.argv[0]?.startsWith('/')).toBe(true);
    }
  });
});

describe('§8.6 — a helper the user could modify is refused', () => {
  test('a user-owned helper is a SECURITY FAULT, not a warning', () => {
    const result = checkHelper({ uid: 501, gid: 20, mode: 0o755 });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain('not root');
  });

  test('a group- or world-writable helper is refused', () => {
    expect(checkHelper({ uid: 0, gid: 0, mode: 0o775 }).ok).toBe(false);
    expect(checkHelper({ uid: 0, gid: 0, mode: 0o757 }).ok).toBe(false);
    expect(checkHelper({ uid: 0, gid: 0, mode: 0o777 }).ok).toBe(false);
  });

  test('a non-executable helper is refused', () => {
    expect(checkHelper({ uid: 0, gid: 0, mode: 0o644 }).ok).toBe(false);
  });

  test('an absent helper is refused, and says where it should be', () => {
    const result = checkHelper(null);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain(HELPER_PATH);
  });

  test('root-owned 0755 is accepted', () => {
    expect(checkHelper({ uid: 0, gid: 0, mode: 0o755 }).ok).toBe(true);
  });
});

describe('the sudoers entry', () => {
  test('names the helper path with NO arguments and NO wildcards', () => {
    const line = sudoersLine('pbanka');
    expect(line).toBe(`pbanka ALL=(root) NOPASSWD: ${HELPER_PATH}\n`);
    expect(line).not.toContain('*');
    expect(line.trim().endsWith(HELPER_PATH)).toBe(true);
  });

  test('it never names the ws binary — that path is user-writable', () => {
    // A NOPASSWD rule on `ws` would hand root to anything able to write it.
    expect(sudoersLine('pbanka')).not.toMatch(/\/ws$|\bws\b(?!-helper)/);
  });

  test('a username that could break out of the line is refused', () => {
    for (const bad of ['root ALL=(ALL) NOPASSWD: ALL', 'a b', 'a\nb', '', '-x', 'A'.repeat(40)]) {
      expect(isSafeUsername(bad)).toBe(false);
    }
    expect(isSafeUsername('pbanka')).toBe(true);
    expect(isSafeUsername('_celilo')).toBe(true);
  });

  test('the drop-in include is detected, not assumed', () => {
    // Unreadable without privilege, so it cannot be confirmed in advance —
    // and a file in a directory nothing reads is a helper that silently
    // never works.
    expect(includesDropInDir('@includedir /etc/sudoers.d')).toBe(true);
    // macOS's actual spelling. Demanding /etc/sudoers.d refused a correct
    // machine — observed live.
    expect(includesDropInDir('@includedir /private/etc/sudoers.d')).toBe(true);
    expect(includesDropInDir('#includedir /etc/sudoers.d')).toBe(true);
    expect(includesDropInDir('Defaults env_reset\n@includedir /etc/sudoers.d\n')).toBe(true);
    expect(includesDropInDir('Defaults env_reset')).toBe(false);
    expect(includesDropInDir('# @includedir /etc/sudoers.d.disabled')).toBe(false);
  });
});

describe('§8.8 — what must NOT route through the helper', () => {
  test('no packet-filter mutation verb exists', () => {
    for (const verb of VERBS) {
      const result = validate(verb, [], LIVE);
      if (!result.ok) continue;
      expect(result.argv.join(' ')).not.toMatch(/pfctl.*(-f|-e\b|-d\b|-F)/);
    }
  });

  test('scutil --nc toggling is not a verb — it needs no privilege', () => {
    for (const verb of VERBS) {
      const result = validate(verb, [], LIVE);
      if (result.ok) expect(result.argv.join(' ')).not.toContain('scutil');
    }
    expect(validate('nc-start', ['x'], LIVE).ok).toBe(false);
  });

  test('every accepted argv uses an absolute path', () => {
    const cases: Array<[string, string[]]> = [
      ['dns-set', ['Wi-Fi', 'Empty']],
      ['vpn-up', ['wg-local']],
      ['vpn-down', ['wg-local']],
      ['pf-show', []],
      ['wg-show', []],
    ];
    for (const [verb, args] of cases) {
      const result = validate(verb, args, LIVE);
      expect(result.ok).toBe(true);
      if (result.ok) expect(result.argv[0]?.startsWith('/')).toBe(true);
    }
  });
});

describe('the helper never invokes a shell', () => {
  test('no shell in any source file under helper/', async () => {
    const { readFileSync, readdirSync } = await import('node:fs');
    const { join } = await import('node:path');
    for (const entry of readdirSync(import.meta.dir)) {
      if (!entry.endsWith('.ts') || entry.endsWith('.test.ts')) continue;
      const code = readFileSync(join(import.meta.dir, entry), 'utf-8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/^\s*\/\/.*$/gm, '');
      // No shell, ever: no shell binary, no `shell: true`, no execSync.
      expect(code).not.toMatch(/['"]\/bin\/(sh|bash|zsh)['"]/);
      expect(code).not.toMatch(/shell:\s*true/);
      expect(code).not.toMatch(/\bexecSync\b/);

      // Every spawn takes an argument ARRAY. A template literal on a `cmd:` or
      // `argv:` line would mean a command assembled by interpolation, which is
      // the one construction that can be injected into. (Templates elsewhere —
      // error messages — are fine and are why a blanket backtick ban is wrong.)
      for (const spawn of code.matchAll(/Bun\.spawn(?:Sync)?\s*\(\s*\{([\s\S]{0,200})/g)) {
        expect(spawn[1]).toMatch(/cmd:\s*\[/);
      }
      for (const line of code.split('\n')) {
        if (/\b(cmd|argv):/.test(line)) expect(line).not.toContain('`');
      }
    }
  });
});

describe('§8.4 / §8.5 — the installer never risks locking you out of sudo', () => {
  const plan = planInstall('pbanka', '/tmp/build/ws-helper');

  test('the plan is produced', () => {
    expect(plan.ok).toBe(true);
  });

  test('VALIDATION happens BEFORE the entry reaches /etc/sudoers.d', () => {
    // This ordering is the whole safety property. A malformed sudoers file can
    // lock the operator out of sudo entirely, and sudo reads every file in that
    // directory — so nothing unvalidated may ever be placed there.
    if (!plan.ok) throw new Error('plan failed');
    const validate = validationStepIndex(plan.steps);
    const place = placementStepIndex(plan.steps);
    expect(validate).toBeGreaterThanOrEqual(0);
    expect(place).toBeGreaterThanOrEqual(0);
    expect(validate).toBeLessThan(place);
  });

  test('the candidate is staged OUTSIDE /etc/sudoers.d', () => {
    if (!plan.ok) throw new Error('plan failed');
    expect(SUDOERS_STAGING.startsWith('/etc/sudoers.d')).toBe(false);
    // No step before validation may WRITE into /etc/sudoers.d. Reading it (the
    // include check) is fine and is the point of step 1.
    const beforeValidation = plan.steps.slice(0, validationStepIndex(plan.steps));
    for (const step of beforeValidation) {
      if (!step.mutates) continue;
      expect(step.argv.join(' ')).not.toContain('/etc/sudoers.d');
    }
  });

  test('§8.5 — the drop-in include is CHECKED, and checked first', () => {
    if (!plan.ok) throw new Error('plan failed');
    expect(plan.steps[0]?.argv.join(' ')).toContain('/etc/sudoers');
    expect(plan.steps[0]?.mutates).toBe(false);
  });

  test('an unsafe username aborts before any step exists', () => {
    const bad = planInstall('root ALL=(ALL) NOPASSWD: ALL', '/tmp/ws-helper');
    expect(bad.ok).toBe(false);
  });

  test('the helper is installed root:wheel and not user-writable', () => {
    if (!plan.ok) throw new Error('plan failed');
    const place = plan.steps.find((s) => s.argv.includes(HELPER_PATH));
    expect(place?.argv).toContain('root');
    expect(place?.argv).toContain('wheel');
    expect(place?.argv).toContain('0755');
  });

  test('the plan states the residual risk instead of burying it', () => {
    const rendered = renderPlan(plan);
    expect(rendered).toContain('PERMANENT passwordless-root');
    expect(rendered).toContain(sudoersLine('pbanka').trim());
  });
});

describe('--commit aborts safely', () => {
  test('a failing include check reports that nothing was changed', async () => {
    const plan = planInstall('pbanka', '/tmp/ws-helper');
    if (!plan.ok) throw new Error('plan failed');
    // Only the first step runs, and it fails.
    const onlyIncludeCheck = { ...plan, steps: [plan.steps[0] as InstallStep] };
    const outcome = await runInstall({ ...onlyIncludeCheck, ok: true });
    if (outcome.ok) return; // this machine really does include the dir
    expect(outcome.reason).toContain('Nothing was changed');
    expect(outcome.performed).toHaveLength(1);
  });

  test('a rejected plan performs no steps at all', async () => {
    const outcome = await runInstall(planInstall('not a username', '/tmp/x'));
    expect(outcome.ok).toBe(false);
    expect(outcome.performed).toEqual([]);
  });
});

describe('the staged file is written by a tool that accepts a pipe', () => {
  test('nothing reads /dev/stdin via install(1)', () => {
    // install(1) requires a regular file and refuses a pipe with
    // "Inappropriate file type or format" (exit 71). The install aborted on
    // the operator's machine for exactly this.
    const plan = planInstall('pbanka', '/tmp/ws-helper');
    if (!plan.ok) throw new Error('plan failed');
    for (const step of plan.steps) {
      const argv = step.argv.join(' ');
      if (argv.includes('/dev/stdin')) expect(argv).not.toContain('install');
    }
  });

  test('the staged entry is restricted BEFORE it is validated or placed', () => {
    const plan = planInstall('pbanka', '/tmp/ws-helper');
    if (!plan.ok) throw new Error('plan failed');
    const chmod = plan.steps.findIndex((s) => s.argv.includes('0440'));
    expect(chmod).toBeGreaterThanOrEqual(0);
    expect(chmod).toBeLessThan(validationStepIndex(plan.steps));
    expect(chmod).toBeLessThan(placementStepIndex(plan.steps));
  });
});

describe('the installer verifies the OUTCOME, not the exit codes', () => {
  const plan = planInstall('pbanka', '/tmp/ws-helper');

  test('the staging step DECLARES that it needs stdin', () => {
    // Inferring it from argv meant switching the staging tool silently stopped
    // supplying stdin: tee wrote a ZERO-BYTE file, visudo validated it (an
    // empty sudoers file is valid), every step exited 0, and the installer
    // reported success over a rule that did not exist.
    if (!plan.ok) throw new Error('plan failed');
    const staging = plan.steps.filter((s) => s.stdin === true);
    expect(staging).toHaveLength(1);
    expect(staging[0]?.argv.join(' ')).toContain(SUDOERS_STAGING);
  });

  test('an emptiness check runs BEFORE validation — visudo cannot catch it', () => {
    if (!plan.ok) throw new Error('plan failed');
    const emptyCheck = plan.steps.findIndex((s) => s.argv.includes('-s'));
    expect(emptyCheck).toBeGreaterThanOrEqual(0);
    expect(emptyCheck).toBeLessThan(validationStepIndex(plan.steps));
  });

  test('no step infers stdin from an argv literal any more', () => {
    if (!plan.ok) throw new Error('plan failed');
    for (const step of plan.steps) {
      expect(step.argv.join(' ')).not.toContain('/dev/stdin');
    }
  });
});

describe('every binary the plan invokes is an absolute path that exists', () => {
  test('paths are absolute', () => {
    const plan = planInstall('pbanka', '/tmp/ws-helper');
    if (!plan.ok) throw new Error('plan failed');
    for (const step of plan.steps) {
      expect(step.argv[0]?.startsWith('/')).toBe(true);
    }
  });

  test('and they exist on this platform', async () => {
    // `/usr/bin/test` does not exist on macOS — it is `/bin/test`. A wrong path
    // throws out of Bun.spawn mid-plan rather than failing a step, so the
    // installer died with a stack trace after already touching the filesystem.
    const { existsSync } = await import('node:fs');
    const plan = planInstall('pbanka', '/tmp/ws-helper');
    if (!plan.ok) throw new Error('plan failed');
    const missing = plan.steps.map((s) => s.argv[0] ?? '').filter((p) => !existsSync(p));
    expect(missing).toEqual([]);
  });
});
