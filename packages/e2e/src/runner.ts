#!/usr/bin/env bun
/**
 * E2E Test Runner
 *
 * Replaces the bash e2e-run script with a native TypeScript runner.
 * Runs each test file sequentially, parses progress signals, tracks
 * historical timing, and detects false passes (0 assertions).
 *
 * Usage:
 *   bun packages/e2e/src/runner.ts                    # run all tests
 *   bun packages/e2e/src/runner.ts smoke caddy        # run matching tests
 *   E2E_TEST_DIR=./e2e bun packages/e2e/src/runner.ts # explicit test dir
 */

import { spawn, execSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';

// ─── Config ──────────────────────────────────────────────────────────

const PKG_DIR = resolve(import.meta.dir, '..');
const testDir = process.env.E2E_TEST_DIR || process.cwd();
const testsPath = join(testDir, 'tests');
const timingFile = join(testDir, '.e2e-timing.json');
const patterns = process.argv.slice(2);

// ─── Colors ──────────────────────────────────────────────────────────

const c = {
  bold: '\x1b[1m',
  dim: '\x1b[2m',
  green: '\x1b[32m',
  red: '\x1b[31m',
  cyan: '\x1b[36m',
  reset: '\x1b[0m',
};

// ─── Timing History ──────────────────────────────────────────────────

type TimingHistory = Record<string, number>;

function loadTiming(): TimingHistory {
  try {
    return JSON.parse(readFileSync(timingFile, 'utf-8'));
  } catch {
    return {};
  }
}

function saveTiming(history: TimingHistory): void {
  writeFileSync(timingFile, JSON.stringify(history, Object.keys(history).sort(), 2) + '\n');
}

function formatDuration(secs: number): string {
  if (secs >= 60) return `${Math.floor(secs / 60)}m${secs % 60}s`;
  return `${secs}s`;
}

// ─── Progress Parsing ────────────────────────────────────────────────

function parseProgress(line: string): string | null {
  // Primary protocol: [progress] messages
  const progressMatch = line.match(/\[progress\] (.*)/);
  if (progressMatch) return progressMatch[1];

  // Celilo CLI signals
  const deployMatch = line.match(/Module '([^']+)' deployed successfully/);
  if (deployMatch) return `✔ ${deployMatch[1]} deployed`;

  const importMatch = line.match(/Successfully imported module: (\S+)/);
  if (importMatch) return `✔ ${importMatch[1]} imported`;

  if (line.includes('Deploying software')) return 'running Ansible';
  if (line.includes('Infrastructure selected')) return 'infrastructure selected';
  if (line.includes('Terraform skipped')) return 'terraform skipped (existing machine)';
  if (line.includes('terraform init') || line.includes('Terraform init')) return 'terraform init';
  if (line.includes('terraform apply') || line.includes('Terraform apply')) return 'terraform apply';

  const retryMatch = line.match(/RETRYING.*?(\d+) retries left/);
  if (retryMatch) return `waiting for health check (${retryMatch[1]} retries left)`;

  // Error detection
  if (line.includes('Error:') && !line.includes('bun test') && !line.includes('ipv4: Address already')) {
    const err = line.replace(/.*Error: /, '').slice(0, 70);
    return `✗ ${err}`;
  }

  return null;
}

// ─── Error Extraction ────────────────────────────────────────────────

/**
 * Extract a useful failure message from bun:test output.
 *
 * bun:test prints assertion errors like:
 *   error: expect(received).toContain(expected)
 *   Expected substring: "Caddy reverse proxy is running"
 *   Received string:    ""
 *
 * Or CeliloCommandError:
 *   error: celilo module deploy caddy --no-interactive failed (exit 1):
 *   ...last 500 chars of stdout...
 *
 * We want to capture enough context to diagnose without reading the log.
 */
function extractFailureMessage(lines: string[], exitCode: number): string {
  // Find the first "error:" line (bun:test assertion format)
  const errorIdx = lines.findIndex(
    (l) => l.startsWith('error:') && !l.includes('bun test'),
  );

  if (errorIdx >= 0) {
    // Grab the error line plus the next few context lines
    const context = lines
      .slice(errorIdx, errorIdx + 5)
      .map((l) => l.trim())
      .filter((l) => l.length > 0 && !l.startsWith('at '));
    return context.join('\n    ');
  }

  // Look for CeliloCommandError or other Error: patterns
  const celiloError = lines.find((l) => l.includes('CeliloCommandError') || l.includes('celilo') && l.includes('failed'));
  if (celiloError) return celiloError.slice(0, 120);

  // Look for timeout
  const timeout = lines.find((l) => l.includes('Timeout') || l.includes('timed out'));
  if (timeout) return timeout.slice(0, 120);

  return `exit code ${exitCode}`;
}

// ─── Test Execution ──────────────────────────────────────────────────

interface TestResult {
  name: string;
  status: 'pass' | 'fail' | 'suspicious';
  duration: number;
  error?: string;
  expectCount?: number;
}

async function runTest(
  file: string,
  name: string,
  expectedDuration: number | undefined,
  logDir: string,
): Promise<TestResult> {
  const start = Date.now();
  const logFile = join(logDir, 'output.log');
  let logFd: number | undefined;

  try {
    logFd = Bun.openInEditor ? undefined : undefined; // placeholder
  } catch {}

  return new Promise<TestResult>((resolveTest) => {
    const proc = spawn('bun', ['test', '--timeout', '300000', file], {
      cwd: PKG_DIR,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env },
    });

    let stdout = '';
    let stderr = '';
    const lines: string[] = [];

    function processChunk(chunk: Buffer) {
      const text = chunk.toString();
      stdout += text;

      // Split into lines, handling partial lines
      const parts = text.split('\n');
      for (const part of parts) {
        const trimmed = part.trim();
        if (!trimmed) continue;

        lines.push(trimmed);
        const step = parseProgress(trimmed);
        if (step) {
          const elapsed = Math.floor((Date.now() - start) / 1000);
          if (expectedDuration) {
            process.stdout.write(
              `  ${c.dim}${String(elapsed).padStart(3)}s${c.reset} / ${c.dim}~${expectedDuration}s${c.reset}  ${step}\n`,
            );
          } else {
            process.stdout.write(`  ${c.dim}${String(elapsed).padStart(3)}s${c.reset}  ${step}\n`);
          }
        }
      }
    }

    proc.stdout.on('data', processChunk);
    proc.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
      processChunk(chunk);
    });

    proc.on('close', (code) => {
      const duration = Math.floor((Date.now() - start) / 1000);

      // Write full output to log
      writeFileSync(logFile, stdout + '\n---STDERR---\n' + stderr);

      // Extract assertion count: "N expect() calls"
      const expectMatch = stdout.match(/(\d+) expect\(\) calls/);
      const expectCount = expectMatch ? parseInt(expectMatch[1], 10) : undefined;

      if (code === 0) {
        if (expectCount === 0) {
          resolveTest({
            name,
            status: 'suspicious',
            duration,
            expectCount,
            error: '0 assertions — test likely exited before reaching assertions',
          });
        } else {
          resolveTest({ name, status: 'pass', duration, expectCount });
        }
      } else {
        const error = extractFailureMessage(lines, code ?? 1);
        resolveTest({ name, status: 'fail', duration, expectCount, error });
      }
    });
  });
}

// ─── Shared Infrastructure ───────────────────────────────────────────

function dockerComposeShared(cmd: string): string {
  try {
    return execSync(
      `docker compose -f docker-compose.shared.yml -p celilo-e2e-shared ${cmd}`,
      { cwd: PKG_DIR, encoding: 'utf-8', stdio: ['pipe', 'pipe', 'pipe'], timeout: 60_000 },
    ).trim();
  } catch {
    return '';
  }
}

function isSharedInfraHealthy(): boolean {
  const containers = dockerComposeShared('ps -q');
  if (!containers) return false;
  const dns = dockerComposeShared(
    'exec -T comcast-resolver dig @127.0.0.1 iamtheinternet.org NS +short +timeout=2',
  );
  return dns.length > 0;
}

function stopSharedInfra(): void {
  dockerComposeShared('down --volumes --remove-orphans');
  try {
    execSync('docker network prune -f', { stdio: 'pipe', timeout: 10_000 });
  } catch {}
}

// ─── Main ────────────────────────────────────────────────────────────

async function main() {
  if (!existsSync(testsPath)) {
    console.error(`${c.red}No tests/ directory found at ${testsPath}${c.reset}`);
    console.error('Set E2E_TEST_DIR to the directory containing your tests/ folder.');
    process.exit(1);
  }

  // Discover test files
  let testFiles = readdirSync(testsPath)
    .filter((f) => f.endsWith('.test.ts'))
    .sort()
    .map((f) => join(testsPath, f));

  if (patterns.length > 0) {
    testFiles = testFiles.filter((f) => {
      const name = basename(f, '.test.ts');
      return patterns.some((p) => name.includes(p));
    });
  }

  if (testFiles.length === 0) {
    console.error(`${c.red}No test files matched${c.reset}`);
    process.exit(1);
  }

  const history = loadTiming();
  const testNames = testFiles.map((f) => basename(f, '.test.ts'));

  // Suite ETA
  const suiteExpected = testNames.reduce((sum, n) => sum + (history[n] || 0), 0);
  const hasHistory = testNames.some((n) => history[n]);

  console.log();
  console.log(`${c.bold}╔══════════════════════════════════════════════════════════════╗${c.reset}`);
  console.log(`${c.bold}║  Celilo E2E Tests                                          ║${c.reset}`);
  if (hasHistory) {
    console.log(
      `${c.bold}║  ${testFiles.length} test(s) queued — expected ~${formatDuration(suiteExpected).padEnd(25)}║${c.reset}`,
    );
  } else {
    console.log(
      `${c.bold}║  ${testFiles.length} test(s) queued — no timing history                  ║${c.reset}`,
    );
  }
  console.log(`${c.bold}╚══════════════════════════════════════════════════════════════╝${c.reset}`);
  console.log();

  // Shared infra check
  console.log(`${c.bold}Shared Infrastructure${c.reset}`);
  if (isSharedInfraHealthy()) {
    console.log(`  ${c.green}✔ already running (DNS healthy)${c.reset}`);
  } else {
    console.log(`  ${c.dim}Will start on first test...${c.reset}`);
  }
  console.log();

  const suiteStart = Date.now();
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const resultsDir = join(testDir, 'results', timestamp);
  mkdirSync(resultsDir, { recursive: true });

  let passed = 0;
  let failed = 0;
  const results: TestResult[] = [];

  // Handle Ctrl+C
  let interrupted = false;
  process.on('SIGINT', () => {
    if (interrupted) process.exit(130);
    interrupted = true;
    console.log(`\n${c.red}Interrupted. Stopping shared infrastructure...${c.reset}`);
    stopSharedInfra();
    saveTiming(history);
    process.exit(130);
  });

  for (let i = 0; i < testFiles.length; i++) {
    if (interrupted) break;

    const file = testFiles[i];
    const name = testNames[i];
    const logDir = join(resultsDir, name);
    mkdirSync(logDir, { recursive: true });

    const expected = history[name];

    // Remaining ETA
    const remainingNames = testNames.slice(i);
    const remainingExpected = remainingNames.reduce((sum, n) => sum + (history[n] || 0), 0);
    const hasRemainingHistory = remainingNames.some((n) => history[n]);

    let header = `${c.bold}[${i + 1}/${testFiles.length}] ${name}${c.reset}`;
    if (expected) {
      header += ` ${c.dim}(expect ~${formatDuration(expected)})${c.reset}`;
    } else {
      header += ` ${c.dim}(no history)${c.reset}`;
    }
    if (i > 0 && hasRemainingHistory) {
      header += ` ${c.dim}— ~${formatDuration(remainingExpected)} remaining${c.reset}`;
    }
    console.log(header);

    const result = await runTest(file, name, expected, logDir);
    results.push(result);

    // Update timing
    history[name] = result.duration;

    // Report
    if (result.status === 'pass') {
      console.log(`  ${c.green}✔ passed (${result.duration}s)${c.reset}`);
      passed++;
    } else if (result.status === 'suspicious') {
      console.log(`  ${c.red}✗ suspicious pass — 0 assertions (${result.duration}s)${c.reset}`);
      console.log(`  ${c.red}  └─ ${result.error}${c.reset}`);
      failed++;
    } else {
      console.log(`  ${c.red}✗ failed (${result.duration}s)${c.reset}`);
      if (result.error) {
        console.log(`  ${c.red}  └─ ${result.error}${c.reset}`);
      }
      failed++;
    }
    console.log();

    // Write per-test result
    writeFileSync(
      join(logDir, 'result.json'),
      JSON.stringify({ status: result.status, duration: result.duration, error: result.error }),
    );

    // Docker cleanup between tests
    try {
      execSync('docker network prune -f', { stdio: 'pipe', timeout: 10_000 });
    } catch {}
  }

  // Save timing + teardown
  saveTiming(history);

  console.log(`${c.dim}Stopping shared infrastructure...${c.reset}`);
  stopSharedInfra();

  const suiteDuration = Math.floor((Date.now() - suiteStart) / 1000);
  const suiteMin = Math.floor(suiteDuration / 60);
  const suiteSec = suiteDuration % 60;

  console.log();
  console.log(`${c.bold}╔══════════════════════════════════════════════════════════════╗${c.reset}`);
  console.log(
    `${c.bold}║  Results: ${c.green}${passed} passed${c.reset}${c.bold}, ${c.red}${failed} failed${c.reset}${c.bold} — ${suiteMin}m ${suiteSec}s total${' '.repeat(15)}║${c.reset}`,
  );
  console.log(`${c.bold}╠══════════════════════════════════════════════════════════════╣${c.reset}`);

  for (const r of results) {
    const icon = r.status === 'pass' ? '✓' : '✗';
    const color = r.status === 'pass' ? c.green : c.red;
    console.log(
      `${c.bold}║${c.reset}  ${color}${icon}${c.reset} ${r.name.padEnd(28)} ${c.dim}${(r.duration + 's').padStart(6)}${c.reset}`,
    );
    if (r.error) {
      console.log(`${c.bold}║${c.reset}    ${c.red}└─ ${r.error}${c.reset}`);
    }
  }

  console.log(`${c.bold}╚══════════════════════════════════════════════════════════════╝${c.reset}`);
  console.log();
  console.log(`${c.dim}Full logs: ${resultsDir}${c.reset}`);

  // Write summary
  writeFileSync(
    join(resultsDir, 'summary.json'),
    JSON.stringify({ timestamp, total: testFiles.length, passed, failed, duration: suiteDuration }, null, 2),
  );

  // Ensure gitignore entries
  const gitignore = join(testDir, '.gitignore');
  const gitignoreContent = existsSync(gitignore) ? readFileSync(gitignore, 'utf-8') : '';
  const additions: string[] = [];
  if (!gitignoreContent.includes('results/')) additions.push('results/');
  if (!gitignoreContent.includes('.e2e-timing.json')) additions.push('.e2e-timing.json');
  if (additions.length > 0) {
    writeFileSync(gitignore, gitignoreContent.trimEnd() + '\n' + additions.join('\n') + '\n');
  }

  process.exit(failed > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
