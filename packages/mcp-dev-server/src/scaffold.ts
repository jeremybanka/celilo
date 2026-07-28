/**
 * scaffold_module — the one piece of genuinely new logic.
 *
 * celilo has no `celilo module new`; authors hand-copy an existing module. This
 * generates a minimal, capability-wired module skeleton that passes
 * `celilo module check`'s manifest-schema gate out of the box, following the
 * post-#318 conventions: smoke/e2e tests live in `tests/` (NOT an `e2e/` dir),
 * and test-environment concerns — if ever needed — go in a manifest `e2e:` block.
 *
 * Each hook is generated in the TESTABLE injectable-deps shape real modules use
 * (an exported `<id><Hook>(deps)` fn + a thin `defineHook` wrapper), and ships
 * with a `bun test` unit test alongside it — that test needs none of the (still-
 * deferred) cele2e harness. A `tests/<id>.e2e.test.ts` cele2e stub is also
 * emitted (skipped) so the module has the real end-to-end shape to flesh out.
 *
 * v1 scaffolds the common case: an app on a host that CONSUMES capabilities.
 * Only hooks whose contract allows a `void`/HealthCheckOutput return are
 * generated (so the stub compiles); output-bearing hooks (on_backup/on_restore)
 * are left to the author.
 */

import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { CAPABILITY_CONTRACT_VERSIONS } from '@celilo/capabilities';
import { isKnownCapability } from './capabilities';

const ZONES = ['internal', 'dmz', 'app', 'secure', 'secure-mgmt', 'external'] as const;
type Zone = (typeof ZONES)[number];

/** Hooks whose v1 contract permits a `void`/HealthCheckOutput return (so a stub compiles). */
const VOID_RETURN_HOOKS = new Set([
  'container_created',
  'on_install',
  'on_uninstall',
  'health_check',
  'validate_config',
  'on_system_event',
  'reconcile_routes',
  'refresh_registrations',
  'on_upstream_publish',
]);

const KEBAB = /^[a-z0-9]+(-[a-z0-9]+)*$/;

export interface ScaffoldOptions {
  id: string;
  /** Where to create the module dir. Defaults to `./<id>` under cwd. */
  targetDir?: string;
  name?: string;
  description?: string;
  zone?: string;
  /** Capabilities the module CONSUMES. */
  requires?: string[];
  /** Capabilities the module PROVIDES (emits the manifest block; author writes the factory). */
  provides?: string[];
  /** Lifecycle hooks to stub. Defaults to on_install + health_check. */
  hooks?: string[];
  /** Skip requires.system — a hostless module that only runs a hook (like namecheap). */
  hostless?: boolean;
  force?: boolean;
}

export interface ScaffoldResult {
  moduleDir: string;
  written: string[];
  nextSteps: string[];
}

/** kebab → PascalCase (my-app → MyApp). */
function pascal(id: string): string {
  return id
    .split('-')
    .map((p) => p.charAt(0).toUpperCase() + p.slice(1))
    .join('');
}

/** kebab → camelCase (my-app → myApp). */
function camel(id: string): string {
  const p = pascal(id);
  return p.charAt(0).toLowerCase() + p.slice(1);
}

/** snake hook → PascalCase (on_install → OnInstall). */
function pascalHook(hook: string): string {
  return hook
    .split('_')
    .map((p) => p.charAt(0).toUpperCase() + p.slice(1))
    .join('');
}

/** capability name → its exported interface type (public_web → PublicWebCapability). */
function capType(name: string): string {
  return `${name
    .split('_')
    .map((p) => p.charAt(0).toUpperCase() + p.slice(1))
    .join('')}Capability`;
}

function capVersion(name: string): string {
  return (CAPABILITY_CONTRACT_VERSIONS as Record<string, string>)[name] ?? '1.0.0';
}

function capBlock(names: string[]): string {
  if (names.length === 0) return '  capabilities: []';
  const items = names.map((n) => `    - name: ${n}\n      version: ${capVersion(n)}`).join('\n');
  return `  capabilities:\n${items}`;
}

function tuple(names: string[]): string {
  return `[${names.map((n) => `'${n}'`).join(', ')}]`;
}

/** A biome-clean `import type` line: identifiers sorted, wrapped past lineWidth 100. */
function typeImport(idents: string[], from: string): string {
  const sorted = [...idents].sort();
  const single = `import type { ${sorted.join(', ')} } from '${from}';`;
  if (single.length <= 100) return single;
  return `import type {\n${sorted.map((i) => `  ${i},`).join('\n')}\n} from '${from}';`;
}

function manifestYml(o: ScaffoldOptions & { id: string }): string {
  const name = o.name ?? o.id;
  const zone = (o.zone ?? 'app') as Zone;
  const requires = o.requires ?? [];
  const provides = o.provides ?? [];
  const hooks = o.hooks ?? ['on_install', 'health_check'];

  const systemBlock = o.hostless
    ? ''
    : `  system:\n    cpu: 1\n    memory: 1024\n    disk: 10\n    zone: ${zone}\n`;

  const providesBlock =
    provides.length > 0
      ? `\nprovides:\n  capabilities:\n${provides
          .map(
            (n) =>
              `    - name: ${n}\n      version: ${capVersion(n)}\n      data: {}  # TODO: fill via your capability factory — see describe_capability`,
          )
          .join('\n')}\n`
      : '';

  const hooksBlock = hooks
    .map((h) => `  ${h}:\n    script: ./scripts/${h}.ts\n    timeout: 60000`)
    .join('\n');

  return `# yaml-language-server: $schema=../../schemas/module-manifest.schema.json
celilo_contract: "1.0"
id: ${o.id}
name: ${name}
version: 0.1.0
description: >-
  ${o.description ?? `TODO: describe the ${name} module.`}

requires:
${capBlock(requires)}
${systemBlock}${providesBlock}
variables:
  owns: []

secrets:
  declares: []

hooks:
${hooksBlock}
`;
}

function typesDts(id: string): string {
  const Config = `${pascal(id)}Config`;
  return `// Config shape for the ${id} module (mirror manifest.yml \`variables.owns\`).
// Normally generated by \`celilo module types generate\`; edit until you run that.
export type ${Config} = {
  // TODO: declare module-owned config fields here.
  [key: string]: unknown;
};
`;
}

/** A mock DeployedSystem literal for the generated tests. */
function systemLiteral(id: string, zone: string): string {
  return `[
  {
    name: 'main',
    hostname: '${id}',
    ipv4_address: '10.0.20.5',
    zone: '${zone}',
    infrastructure: { type: 'container_service' },
  },
]`;
}

// ---------- health_check (returns HealthCheckOutput) ----------

function healthCheckScript(id: string): string {
  const Config = `${pascal(id)}Config`;
  const Fn = `${camel(id)}HealthCheck`;
  const Deps = `${pascal(id)}HealthCheckDeps`;
  return `import { defineHook, execRunner, probe } from '@celilo/capabilities';
${typeImport(['DeployedSystem', 'HealthCheckOutput', 'HookLogger', 'Runner'], '@celilo/capabilities')}
import type { ${Config} } from '../celilo/types';

export interface ${Deps} {
  config: ${Config};
  systems: DeployedSystem[];
  logger: HookLogger;
  /** Overridable so the unit test can inject a mock runner. */
  run?: Runner;
}

/**
 * health_check for ${id}. Split into an exported fn (unit-testable with an
 * injected Runner) + a thin defineHook wrapper. Use the \`probe\` primitive —
 * never hand-built ssh. See guide://primitives and describe_hook('health_check').
 */
export async function ${Fn}(deps: ${Deps}): Promise<HealthCheckOutput> {
  const { systems, logger } = deps;
  const run = deps.run ?? execRunner;
  const self = systems[0];
  if (!self) throw new Error('No system for ${id} — check the deploy');
  // TODO: probe the real thing your module runs (a systemd unit, an http endpoint).
  const result = probe(self, { kind: 'systemd', unit: '${id}.service' }, run);
  logger.info(\`${id} health: \${result.detail}\`);
  return {
    status: result.healthy ? 'healthy' : 'unhealthy',
    checks: [{ name: '${id}', status: result.healthy ? 'pass' : 'fail', message: result.detail }],
  };
}

export default defineHook<${Config}, [], [], 'health_check'>({
  hook: 'health_check',
  requires: [],
  optional: [],
  handler: async ({ config, systems, logger }) => ${Fn}({ config, systems, logger }),
});
`;
}

function healthCheckTest(id: string, zone: string): string {
  const Config = `${pascal(id)}Config`;
  const Fn = `${camel(id)}HealthCheck`;
  return `import { describe, expect, test } from 'bun:test';
import { createMockRunner, createSilentLogger } from '@celilo/capabilities';
${typeImport(['DeployedSystem'], '@celilo/capabilities')}
import type { ${Config} } from '../celilo/types';
import { ${Fn} } from './health_check';

const systems: DeployedSystem[] = ${systemLiteral(id, zone)};
const config = {} as ${Config};

describe('${Fn}', () => {
  test('throws when there is no system', async () => {
    const mock = createMockRunner([]);
    await expect(
      ${Fn}({ config, systems: [], logger: createSilentLogger(), run: mock.run }),
    ).rejects.toThrow(/No system/);
  });

  test('reports healthy when the unit is active', async () => {
    const mock = createMockRunner([
      { match: /is-active/, result: { ok: true, stdout: 'active', stderr: '' } },
    ]);
    const out = await ${Fn}({ config, systems, logger: createSilentLogger(), run: mock.run });
    expect(out.status).toBe('healthy');
    expect(out.checks[0]?.status).toBe('pass');
  });

  test('reports unhealthy when the unit is not active', async () => {
    const mock = createMockRunner([
      { match: /is-active/, result: { ok: true, stdout: 'inactive', stderr: '' } },
    ]);
    const out = await ${Fn}({ config, systems, logger: createSilentLogger(), run: mock.run });
    expect(out.status).toBe('unhealthy');
  });
});
`;
}

// ---------- generic void hooks (on_install, on_uninstall, …) ----------

function voidHookScript(id: string, hook: string, requires: string[]): string {
  const Config = `${pascal(id)}Config`;
  const Fn = `${camel(id)}${pascalHook(hook)}`;
  const Deps = `${pascal(id)}${pascalHook(hook)}Deps`;
  const hasCaps = requires.length > 0;
  const firstCap = requires[0];

  const typeImports = ['DeployedSystem', 'HookLogger', ...requires.map(capType)];
  const capsField = hasCaps
    ? `\n  capabilities: { ${requires.map((c) => `${c}: ${capType(c)}`).join('; ')} };`
    : '';
  const guard = firstCap
    ? `\n  if (!capabilities.${firstCap}) {\n    throw new Error('${firstCap} capability not available — deploy its provider module first');\n  }`
    : '';
  const destructure = hasCaps ? '{ systems, logger, capabilities }' : '{ systems, logger }';
  const pass = hasCaps
    ? '{ config, systems, logger, capabilities }'
    : '{ config, systems, logger }';

  return `import { defineHook } from '@celilo/capabilities';
${typeImport(typeImports, '@celilo/capabilities')}
import type { ${Config} } from '../celilo/types';

export interface ${Deps} {
  config: ${Config};
  systems: DeployedSystem[];
  logger: HookLogger;${capsField}
}

/**
 * ${hook} for ${id}. Split into an exported fn (unit-testable with injected deps)
 * + a thin defineHook wrapper. Reach machines ONLY through the @celilo/capabilities
 * primitives (probe/serviceCtl/runAppCommand/applyRenderedConfig/…) — never
 * hand-built ssh. See guide://primitives and describe_hook('${hook}').
 */
export async function ${Fn}(deps: ${Deps}): Promise<void> {
  const ${destructure} = deps;
  const self = systems[0];
  if (!self) throw new Error('No system for ${id} — check the deploy');${guard}
  // TODO: implement ${hook}.
  logger.info(\`${id}: ${hook} on \${self.hostname}\`);
}

export default defineHook<${Config}, ${tuple(requires)}, [], '${hook}'>({
  hook: '${hook}',
  requires: ${tuple(requires)},
  optional: [],
  handler: async (${pass}) => ${Fn}(${pass}),
});
`;
}

function voidHookTest(id: string, hook: string, requires: string[], zone: string): string {
  const Config = `${pascal(id)}Config`;
  const Fn = `${camel(id)}${pascalHook(hook)}`;
  const hasCaps = requires.length > 0;
  const firstCap = requires[0];
  const capTypeImports = requires.map(capType);
  const typeImports = ['DeployedSystem', ...capTypeImports];
  const capsType = `{ ${requires.map((c) => `${c}: ${capType(c)}`).join('; ')} }`;
  const present = `{ ${requires.map((c) => `${c}: {} as ${capType(c)}`).join(', ')} }`;
  const capsArgPresent = hasCaps ? `, capabilities: ${present}` : '';
  const capsArgEmpty = hasCaps ? `, capabilities: {} as ${capsType}` : '';

  const missingTest = firstCap
    ? `
  test('throws when ${firstCap} is missing', async () => {
    await expect(
      ${Fn}({ config, systems, logger: createSilentLogger()${capsArgEmpty} }),
    ).rejects.toThrow(/${firstCap} capability not available/);
  });
`
    : '';

  return `import { describe, expect, test } from 'bun:test';
import { createSilentLogger } from '@celilo/capabilities';
${typeImport(typeImports, '@celilo/capabilities')}
import type { ${Config} } from '../celilo/types';
import { ${Fn} } from './${hook}';

const systems: DeployedSystem[] = ${systemLiteral(id, zone)};
const config = {} as ${Config};

describe('${Fn}', () => {
  test('throws when there is no system', async () => {
    await expect(
      ${Fn}({ config, systems: [], logger: createSilentLogger()${capsArgPresent} }),
    ).rejects.toThrow(/No system/);
  });
${missingTest}
  test('runs against a system and logs', async () => {
    const logger = createSilentLogger();
    await ${Fn}({ config, systems, logger${capsArgPresent} });
    expect(logger.messages.length).toBeGreaterThan(0);
  });
});
`;
}

function hookScript(id: string, hook: string, requires: string[]): string {
  return hook === 'health_check' ? healthCheckScript(id) : voidHookScript(id, hook, requires);
}

function hookTest(id: string, hook: string, requires: string[], zone: string): string {
  return hook === 'health_check'
    ? healthCheckTest(id, zone)
    : voidHookTest(id, hook, requires, zone);
}

// ---------- cele2e end-to-end stub (deferred harness) ----------

function e2eStub(id: string, zone: string): string {
  return `/**
 * cele2e end-to-end test for ${id} (STUB — flesh this out).
 *
 * This is the fidelity that proves the module "Just Works" before a real fleet:
 * a REAL deploy of ${id} inside cele2e's simulated internet. It runs via
 * \`cele2e run ${id}.e2e\` (Docker), NOT plain \`bun test\` — so the suite is
 * \`describe.skip\`'d to keep \`bun test\` green until you wire it up.
 *
 * NOTE: the @celilo/e2e consumer surface is being stabilized
 * (see openspec/changes/cele2e-consumer-tool/proposal.md). Once you can \`bun add @celilo/e2e\` and
 * \`cele2e run\` from your repo, uncomment the harness import, remove \`.skip\`,
 * and fill in the deploy + assertions.
 */
import { describe, expect, test } from 'bun:test';
// import { network } from '@celilo/e2e';
// import type { NetworkHandle } from '@celilo/e2e/types';

describe.skip('${id} e2e (cele2e)', () => {
  test('deploys ${id} and serves it', async () => {
    // const net = await network()
    //   .topology('direct-internet')
    //   .${zone}({ '${id}': '10.0.10.10' })
    //   .start();
    // await net.deployFirewall({ zones: ['${zone}'] });
    // await net.celilo('module import <path-to-this-module>');
    // // set required config (e.g. a domain), then:
    // await net.celilo('module deploy ${id}');
    // // assert the real outcome — e.g. the service responds, DNAT is installed:
    // const res = await net.exec('fw-main', 'iptables -t nat -L PREROUTING -n');
    // expect(res.stdout).toContain('DNAT');
    // await net.stop();
    expect(true).toBe(true); // placeholder until the harness is wired up
  });
});
`;
}

function scriptsPackageJson(id: string): string {
  return `${JSON.stringify(
    {
      name: `${id}-celilo-hooks`,
      private: true,
      dependencies: { '@celilo/capabilities': '^0.6.0' },
    },
    null,
    2,
  )}\n`;
}

/** Generate a capability-wired, TESTED module skeleton. Throws on bad input or an existing dir. */
export function scaffoldModule(opts: ScaffoldOptions): ScaffoldResult {
  if (!opts.id || !KEBAB.test(opts.id)) {
    throw new Error(`id must be kebab-case (got ${JSON.stringify(opts.id)})`);
  }
  if (opts.zone && !(ZONES as readonly string[]).includes(opts.zone)) {
    throw new Error(`zone must be one of ${ZONES.join(', ')} (got ${opts.zone})`);
  }
  const requires = opts.requires ?? [];
  const provides = opts.provides ?? [];
  for (const c of [...requires, ...provides]) {
    if (!isKnownCapability(c)) throw new Error(`unknown capability: ${c} (try list_capabilities)`);
  }
  const hooks = opts.hooks ?? ['on_install', 'health_check'];
  for (const h of hooks) {
    if (!VOID_RETURN_HOOKS.has(h)) {
      throw new Error(
        `v1 scaffold supports only void-return hooks (${[...VOID_RETURN_HOOKS].join(', ')}); ` +
          `'${h}' has required outputs — add it by hand (see describe_hook('${h}')).`,
      );
    }
  }
  const zone = opts.zone ?? 'app';

  const moduleDir = resolve(opts.targetDir ?? join(process.cwd(), opts.id));
  if (existsSync(moduleDir) && !opts.force) {
    throw new Error(`${moduleDir} already exists (pass force:true to overwrite files)`);
  }

  const written: string[] = [];
  const write = (rel: string, content: string): void => {
    const path = join(moduleDir, rel);
    mkdirSync(join(path, '..'), { recursive: true });
    writeFileSync(path, content);
    written.push(rel);
  };

  write('manifest.yml', manifestYml({ ...opts, id: opts.id }));
  write('celilo/types.d.ts', typesDts(opts.id));
  write('scripts/package.json', scriptsPackageJson(opts.id));
  for (const h of hooks) {
    write(`scripts/${h}.ts`, hookScript(opts.id, h, requires));
    write(`scripts/${h}.test.ts`, hookTest(opts.id, h, requires, zone));
  }
  // tests/ holds the cele2e end-to-end stub (post-#318: modules ship no e2e/ dir).
  write(`tests/${opts.id}.e2e.test.ts`, e2eStub(opts.id, zone));

  const nextSteps = [
    `cd ${moduleDir}`,
    'Install hook deps: (cd scripts && bun install), then `bun test` — the generated unit tests should pass.',
    'Fill in the hook bodies (capability calls + primitives), keeping the unit tests green.',
    'Format to your project style (in the celilo monorepo: `biome check --write .`).',
    provides.length > 0
      ? 'Implement your capability factory for the provides block (describe_capability shows the contract).'
      : 'Add config fields to manifest.yml variables.owns as needed.',
    `Flesh out tests/${opts.id}.e2e.test.ts and run it with cele2e when your fleet is ready.`,
    'Run validate_manifest on this directory until it passes.',
  ];
  return { moduleDir, written, nextSteps };
}
