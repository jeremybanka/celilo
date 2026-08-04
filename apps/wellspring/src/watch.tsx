/**
 * §6.3 — `ws watch`.
 *
 * Interaction patterns are **copied** from celilo's audit TUI, not imported:
 * `useInput` with `q`/Ctrl-C to quit, `r` to re-run, arrows to move, Enter to
 * drill in, Escape to back out. Importing it would put a runtime `@celilo/*`
 * dependency into a binary whose entire premise is working when nothing else
 * does.
 *
 * The view derives from the same `runReport()` every other surface uses, so it
 * cannot drift from `--json` or the static report.
 */

import { Box, Text, useApp, useInput } from 'ink';
import type { ReactElement } from 'react';
import { useCallback, useEffect, useState } from 'react';
import type { Finding } from './findings';
import { type Report, runReport } from './index';

const MARK: Record<Finding['severity'], string> = { fault: '✗', warn: '!', info: '·' };
const COLOR: Record<Finding['severity'], string> = {
  fault: 'red',
  warn: 'yellow',
  info: 'gray',
};

/** Suppressed findings render dim: still listed, but not what to act on. */
function severityColor(f: Finding): string {
  return f.suppressedBy ? 'gray' : COLOR[f.severity];
}

export function WatchTui(): ReactElement {
  const { exit } = useApp();
  const [report, setReport] = useState<Report | null>(null);
  const [running, setRunning] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [cursor, setCursor] = useState(0);
  const [detail, setDetail] = useState(false);

  const probe = useCallback(() => {
    setRunning(true);
    setError(null);
    runReport()
      .then((r) => {
        setReport(r);
        // Keep the cursor in range across re-probes; the finding set can shrink.
        setCursor((c) => Math.min(c, Math.max(0, r.findings.length - 1)));
      })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)))
      .finally(() => setRunning(false));
  }, []);

  useEffect(probe, [probe]);

  useInput((input, key) => {
    if (input === 'q' || (key.ctrl && input === 'c')) {
      exit();
      return;
    }
    if (detail) {
      if (key.escape || key.return) setDetail(false);
      return;
    }
    if (input === 'r' || input === 'R') {
      probe();
      return;
    }
    if (key.return) {
      setDetail(true);
      return;
    }
    const count = report?.findings.length ?? 0;
    if (count === 0) return;
    if (key.downArrow || input === 'j') setCursor((c) => Math.min(count - 1, c + 1));
    if (key.upArrow || input === 'k') setCursor((c) => Math.max(0, c - 1));
  });

  if (error) {
    return (
      <Box flexDirection="column">
        <Text color="red">wellspring failed to run: {error}</Text>
        <Text dimColor>r re-run · q quit</Text>
      </Box>
    );
  }

  if (!report) {
    return <Text>probing…</Text>;
  }

  const selected = report.findings[cursor];

  if (detail && selected) {
    return (
      <Box flexDirection="column">
        <Text bold color={severityColor(selected)}>
          [{selected.rung}] {selected.title}
        </Text>
        <Text> </Text>
        {selected.detail ? <Text>{selected.detail}</Text> : null}
        {selected.depths ? (
          <>
            <Text> </Text>
            <Text bold>evidence by depth</Text>
            {[selected.depths.l3, selected.depths.l4, selected.depths.l7].map((d) => (
              <Text key={d.depth} color={d.outcome === 'ok' ? 'green' : 'red'}>
                {'  '}
                {d.depth.toUpperCase()} {d.outcome} — {d.detail}
                {d.latencyMs === undefined ? '' : ` (${d.latencyMs}ms)`}
              </Text>
            ))}
            <Text dimColor> verdict: {selected.depths.verdict}</Text>
          </>
        ) : null}
        {selected.suppressedBy ? (
          <>
            <Text> </Text>
            <Text color="yellow">Suppressed — explained by {selected.suppressedBy}</Text>
          </>
        ) : null}
        {selected.remediation ? (
          <>
            <Text> </Text>
            <Text color="cyan">→ {selected.remediation}</Text>
          </>
        ) : null}
        <Text> </Text>
        <Text dimColor>{selected.key}</Text>
        <Text dimColor>esc back · q quit</Text>
      </Box>
    );
  }

  return (
    <Box flexDirection="column">
      <Text bold>wellspring{running ? ' — probing…' : ''}</Text>
      {report.rootCause ? (
        <Text color="red">
          FIX FIRST [{report.rootCause.rung}] {report.rootCause.title}
        </Text>
      ) : (
        <Text color="green">No failing rung.</Text>
      )}
      <Text dimColor>fleet rung not built — unknown, not green</Text>
      <Text> </Text>
      {report.findings.map((f, i) => (
        <Text key={f.key} color={severityColor(f)} inverse={i === cursor}>
          {i === cursor ? '>' : ' '} {f.suppressedBy ? '·' : MARK[f.severity]} [{f.rung}] {f.title}
          {f.suppressedBy ? ' (suppressed)' : ''}
        </Text>
      ))}
      <Text> </Text>
      <Text dimColor>↑↓ move · enter evidence · r re-probe · q quit</Text>
    </Box>
  );
}

export async function renderWatch(): Promise<void> {
  const { render } = await import('ink');
  const { waitUntilExit } = render(<WatchTui />);
  await waitUntilExit();
}
