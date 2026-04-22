#!/usr/bin/env bun
/**
 * cele2e — E2E test CLI for Celilo-deployed applications.
 *
 * Usage:
 *   cele2e run [pattern] [--keep] [--reuse] [--live] [--published]
 *   cele2e up [--caddy|--full-stack|--infrastructure|--custom '<json>']
 *   cele2e down [--keep] [--all]
 *   cele2e build-infra [module-dir...] [--save]
 *   cele2e clear-timing
 *   cele2e version
 *   cele2e shell [container]
 *   cele2e status
 *   cele2e load
 *   cele2e scaffold <test-name>
 */

import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runBuild } from './build';
import { runScaffold } from './scaffold';
import { generateBashCompletion, generateZshCompletion, getCompletions } from './completion';

const PKG_DIR = resolve(import.meta.dir, '../..');
const BIN_DIR = join(PKG_DIR, 'bin');

/** Walk up from PKG_DIR to find the monorepo root (has apps/celilo + modules/). */
function findInfraRoot(): string | undefined {
  let dir = PKG_DIR;
  for (let i = 0; i < 6; i++) {
    if (existsSync(join(dir, 'apps', 'celilo')) && existsSync(join(dir, 'modules'))) {
      return dir;
    }
    const parent = resolve(dir, '..');
    if (parent === dir) break;
    dir = parent;
  }
  return undefined;
}

function detectTestDir(): string {
  if (process.env.E2E_TEST_DIR) return process.env.E2E_TEST_DIR;
  const cwd = process.cwd();
  // Check e2e/tests/ first — more specific than a generic tests/ directory
  if (existsSync(join(cwd, 'e2e', 'tests'))) return join(cwd, 'e2e');
  if (existsSync(join(cwd, 'tests'))) return cwd;
  return cwd;
}

function runScript(script: string, args: string[], env?: Record<string, string>): never {
  const result = spawnSync(join(BIN_DIR, script), args, {
    stdio: 'inherit',
    env: { ...process.env, ...env },
  });
  process.exit(result.status ?? 1);
}

function printHelp(): void {
  console.log(`
cele2e — E2E test CLI for Celilo-deployed applications

Usage:
  cele2e <command> [options]

Commands:
  run [pattern]     Run e2e tests (pattern filters by test file name)
  up [preset]       Start interactive test network
  down              Tear down running network
  build-infra [dirs...] Rebuild Docker images and package all modules as .netapps
  clear-timing      Clear saved timing history used for test ETAs
  version           Show cele2e version
  shell [container] Shell into a running container (default: management)
  status            Show network status and DNS health
  load              Load cached Docker images from tarball
  scaffold <name>   Generate a new test file from template
  completion <shell> Generate shell completion script (zsh|bash)

Options for \`run\`:
  --keep            Keep network running after tests
  --reuse           Reuse existing network if running
  --live            Use live (non-simulated) internet
  --published       Use published .netapp packages

Options for \`up\`:
  --caddy           Start with caddy machine in DMZ
  --full-stack      Start with caddy, IDP, and DB machines
  --custom <json>   Custom machine spec JSON

Options for \`down\`:
  --keep            Stop containers but preserve volumes
  --all             Also stop competing module containers

Options for \`build-infra\`:
  --save            Save Docker images to tarball after build
  --skip-modules    Skip .netapp packaging (only rebuild Docker images)

Examples:
  cele2e run                        # run all tests
  cele2e run deploy                 # run tests matching "deploy"
  cele2e run --reuse deploy         # reuse existing network
  cele2e up --full-stack            # interactive full-stack environment
  cele2e shell caddy                # debug running caddy container
  cele2e build-infra                # rebuild Docker images + repackage all modules
  cele2e build-infra --skip-modules # rebuild Docker images only (faster)
  cele2e scaffold lunacycle-auth    # create tests/lunacycle-auth.test.ts
  cele2e completion zsh             # print zsh completion script
`);
}

const [, , command, ...args] = process.argv;
const testDir = detectTestDir();

// Handle --get-completions before routing (used by shell completion scripts)
if (command === '--get-completions') {
  const words = args.slice(0, -1);
  const current = Number.parseInt(args[args.length - 1] || '0', 10);
  const suggestions = getCompletions(words, current);
  process.stdout.write(`${suggestions.join('\n')}\n`);
  process.exit(0);
}

switch (command) {
  case 'run': {
    const allModules = args.includes('--all-modules');

    // Check if any non-flag arg is a module path (has manifest.yml)
    const modulePath = args
      .filter((a) => !a.startsWith('--'))
      .find((a) => existsSync(join(resolve(a), 'manifest.yml')));

    if (modulePath) {
      const absModulePath = resolve(modulePath);
      runScript('e2e-run', args.filter((a) => a !== modulePath), {
        E2E_TEST_DIR: testDir,
        E2E_MODULE_DIR: absModulePath,
      });
    } else if (allModules) {
      const infraRoot = findInfraRoot();
      if (!infraRoot) {
        console.error('Cannot find infra root for --all-modules. Run from the infra repo.');
        process.exit(1);
      }
      const modulesDir = join(infraRoot, 'modules');
      const e2eModules = readdirSync(modulesDir).filter(
        (d) => existsSync(join(modulesDir, d, 'manifest.yml')) && existsSync(join(modulesDir, d, 'e2e')),
      );
      if (e2eModules.length === 0) {
        console.log('No modules with e2e/ directories found.');
        break;
      }
      console.log(`Running e2e tests for ${e2eModules.length} module(s): ${e2eModules.join(', ')}`);
      const runnerArgs = args.filter((a) => a !== '--all-modules');
      let anyFailed = false;
      for (const mod of e2eModules) {
        const result = spawnSync(join(BIN_DIR, 'e2e-run'), runnerArgs, {
          stdio: 'inherit',
          env: { ...process.env, E2E_TEST_DIR: testDir, E2E_MODULE_DIR: join(modulesDir, mod) },
        });
        if ((result.status ?? 1) !== 0) anyFailed = true;
      }
      process.exit(anyFailed ? 1 : 0);
    } else {
      runScript('e2e-run', args, { E2E_TEST_DIR: testDir });
    }
    break;
  }

  case 'up':
    runScript('e2e-up', args);

  case 'down':
    runScript('e2e-down', args, { E2E_TEST_DIR: testDir });

  case 'shell':
    runScript('e2e-shell', args);

  case 'status': {
    const persistentFile = join(testDir, '.e2e-persistent.json');
    let projectName: string | undefined;
    if (existsSync(persistentFile)) {
      try {
        const data = JSON.parse(readFileSync(persistentFile, 'utf-8'));
        projectName = data.projectName;
        console.log('=== Persistent Test Network ===');
        console.log(`  Project:  ${data.projectName}`);
        console.log(`  Test:     ${data.testFile}`);
        console.log(`  Created:  ${data.createdAt}`);
        console.log(`  Reuse:    cele2e run --reuse`);
        console.log(`  Tear down: cele2e down`);
        console.log('');
      } catch { /* ignore parse errors */ }
    }
    runScript('e2e-status', args, projectName ? { CELILO_E2E_PROJECT: projectName } : undefined);
  }

  case 'load':
    runScript('e2e-load', args);

  case 'build-infra': {
    const save = args.includes('--save');
    const skipModules = args.includes('--skip-modules');
    const moduleDirs = args.filter((a) => !a.startsWith('--'));
    runBuild({ pkgDir: PKG_DIR, moduleDirs, save, skipModules });
    break;
  }

  case 'clear-timing': {
    const timingFile = join(testDir, '.e2e-timing.json');
    if (existsSync(timingFile)) {
      rmSync(timingFile);
      console.log(`Cleared timing data: ${timingFile}`);
    } else {
      console.log(`No timing data found at ${timingFile}`);
    }
    break;
  }

  case 'scaffold': {
    const name = args[0];
    if (!name) {
      console.error('Error: scaffold requires a test name\n  cele2e scaffold <name>');
      process.exit(1);
    }
    runScaffold({ testDir, name });
    break;
  }

  case 'version': {
    const pkg = await import('../../package.json', { with: { type: 'json' } });
    console.log(`cele2e v${pkg.default.version}`);
    break;
  }

  case 'completion': {
    const shell = args[0];
    if (shell === 'zsh') {
      process.stdout.write(generateZshCompletion());
    } else if (shell === 'bash') {
      process.stdout.write(generateBashCompletion());
    } else {
      console.error('Usage: cele2e completion <zsh|bash>');
      process.exit(1);
    }
    break;
  }

  case undefined:
  case '--help':
  case '-h':
  case 'help':
    printHelp();
    break;

  default:
    console.error(`Unknown command: ${command}\n`);
    printHelp();
    process.exit(1);
}
