/**
 * §6.4 — the surfaces cannot disagree.
 *
 * Structured output, the rendered report and the TUI all derive from one
 * evaluation. This test is the gate on that: it fails if any surface starts
 * computing its own view of findings, suppression or the verdict.
 *
 * The failure it exists to prevent is quiet — a renderer that filters
 * suppressed findings out, or a TUI that recomputes "the thing to fix" its own
 * way, produces two tools that disagree about the same machine and no error
 * anywhere.
 */

import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Finding } from './findings';
import { finding, findingKey } from './findings';
import { applySuppression, rootCause } from './ladder';

const SRC = import.meta.dir;
const source = (name: string): string => readFileSync(join(SRC, name), 'utf-8');

const FINDINGS: Finding[] = [
  finding({
    rung: 'gateway',
    key: findingKey('gateway', '192.0.2.1', 'reachable'),
    severity: 'fault',
    title: 'gateway down',
  }),
  finding({
    rung: 'resolution',
    key: findingKey('resolution', '192.0.2.151', 'answers'),
    severity: 'fault',
    title: 'resolver dead',
  }),
  finding({
    rung: 'posture',
    key: findingKey('posture', 'application-firewall', 'state'),
    severity: 'info',
    title: 'firewall on',
  }),
];

describe('one evaluation, several views', () => {
  test('suppression and root cause are computed once, in the ladder', () => {
    const suppressed = applySuppression(FINDINGS);
    const root = rootCause(suppressed);
    expect(root?.rung).toBe('gateway');
    expect(suppressed.find((f) => f.rung === 'resolution')?.suppressedBy).toBe(root?.key);
    expect(suppressed.find((f) => f.rung === 'posture')?.suppressedBy).toBeNull();
  });

  test('every finding survives into the report — suppression hides nothing', () => {
    expect(applySuppression(FINDINGS)).toHaveLength(FINDINGS.length);
  });

  test('the TUI derives from runReport, and does not re-derive suppression', () => {
    const tui = source('watch.tsx');
    expect(tui).toMatch(/runReport\(\)/);
    // It reads the fields; it must not recompute them.
    expect(tui).toMatch(/report\.rootCause/);
    expect(tui).not.toMatch(/applySuppression\s*\(/);
    expect(tui).not.toMatch(/\brootCause\s*\(/);
  });

  test('the TUI does not filter findings out of the list', () => {
    // Rendering `report.findings` wholesale is what keeps it in step with
    // --json. A `.filter(` over findings here is how the two surfaces drift.
    const tui = source('watch.tsx');
    expect(tui).toMatch(/report\.findings\.map\(/);
    // The LIST must be an unfiltered map. Counting warns for the header is a
    // different thing, so the ban is on a filtered list, not on filter itself.
    expect(tui).not.toMatch(/report\.findings\.filter\([^)]*\)\.map\(/);
  });

  test('the rendered report reads the same fields as --json', () => {
    const index = source('index.ts');
    // Both come out of the same `report` object; the renderer takes a Report.
    expect(index).toMatch(/function render\(report: Report\)/);
    expect(index).toMatch(/JSON\.stringify\(report/);
    // And the renderer must not recompute the root cause for itself.
    expect(index).toMatch(/report\.rootCause/);
  });

  test('the JSON surface carries suppression state and evidence', () => {
    // A consumer that cannot see WHY something was suppressed, or the depth
    // evidence behind a verdict, is reading a different tool.
    const [f] = applySuppression(FINDINGS).slice(1);
    const round = JSON.parse(JSON.stringify(f)) as Finding;
    expect(round).toHaveProperty('suppressedBy');
    expect(round).toHaveProperty('rung');
    expect(round).toHaveProperty('key');
    expect(round).toHaveProperty('severity');
    expect(round).toHaveProperty('actionable');
  });

  test('`ws watch` loads Ink lazily so the static surfaces do not pay for it', () => {
    const index = source('index.ts');
    expect(index).toMatch(/await import\(['"]\.\/watch['"]\)/);
    expect(index).not.toMatch(/^import .* from ['"]\.\/watch['"]/m);
  });
});

describe('both surfaces mark remediable findings the same way', () => {
  test('each list row renders the shared marker', () => {
    expect(source('watch.tsx')).toMatch(/actionMarker\(report\.actions\[f\.key\]\)/);
    expect(source('index.ts')).toMatch(/actionMarker\(report\.actions\[f\.key\]\)/);
  });

  test('neither surface defines its own glyphs', () => {
    // One definition, or they drift and the same finding reads differently
    // depending on which surface you happen to be looking at.
    for (const file of ['watch.tsx', 'index.ts']) {
      const src = source(file).replace(/\/\*[\s\S]*?\*\//g, '');
      expect(src).not.toMatch(/['"`]↯['"`]/);
      expect(src).not.toMatch(/['"`]✎['"`]/);
    }
  });
});

describe('the menu bar is a third view, not a third opinion', () => {
  test('it recomputes neither suppression nor the root cause', () => {
    const src = source('menubar.ts');
    expect(src).toMatch(/report\.rootCause/);
    expect(src).not.toMatch(/applySuppression\s*\(/);
    expect(src).not.toMatch(/\brootCause\s*\(/);
    expect(src).not.toMatch(/\bactionFor\s*\(/);
  });

  test('it renders the finding list unfiltered', () => {
    const src = source('menubar.ts');
    expect(src).toMatch(/for \(const f of report\.findings\)/);
    expect(src).not.toMatch(/report\.findings\.filter\(/);
  });

  test('it defines no glyphs of its own', () => {
    const src = source('menubar.ts').replace(/\/\*[\s\S]*?\*\//g, '');
    for (const glyph of ['↯', '✎', '●', '◐']) {
      expect(src).not.toContain(`'${glyph}'`);
    }
  });

  test('clickability is decided by isFireable, not re-derived', () => {
    // If the menu decided for itself what was safe to click, §9.3's line would
    // exist in two places and could disagree — with root on the other side.
    const src = source('menubar.ts');
    expect(src).toMatch(/isFireable\(/);
    expect(src).not.toMatch(/\.inverse\s*!==\s*null/);
  });

  test('remediate reuses performAction rather than invoking the helper itself', () => {
    // The inverse must be persisted before the mutation, and the mutation
    // refused if that write fails. A second code path would not have that.
    const index = source('index.ts');
    expect(index).toMatch(/performAction\(/);
    const remediateBlock = index.slice(index.indexOf("includes('remediate')"));
    expect(remediateBlock.slice(0, 1200)).not.toMatch(/HELPER_PATH|ws-helper/);
  });
});
