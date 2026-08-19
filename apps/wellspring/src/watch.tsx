/**
 * §6.3 — `ws watch`.
 *
 * Interaction patterns are **copied** from celilo's audit TUI, not imported:
 * `useInput` with `q`/Ctrl-C to quit, `r` to re-run, arrows to move, Escape to
 * back out. Importing it would put a runtime `@celilo/*` dependency into a
 * binary whose entire premise is working when nothing else does.
 *
 * The two keys that matter are lazygit's, not the audit TUI's:
 *
 *   space  — INSPECT. Drill into the selected finding's evidence, and back out.
 *   enter  — ACT. Arm the selected remediation; a second `enter` confirms it.
 *
 * Splitting them that way is what makes the confirm gate feel like a gate
 * rather than a speed bump: the key that shows you things never changes
 * anything, and the key that changes things does nothing on its own.
 *
 * The view derives from the same `runReport()` every other surface uses, so it
 * cannot drift from `--json` or the static report.
 */

import { Box, Text, useApp, useInput } from 'ink';
import type { ReactElement } from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ACTION_LEGEND,
  actionMarker,
  asCommand,
  isFireable,
  performAction,
  undoPath,
} from './actions';
import { Deadline, run } from './exec';
import type { Finding } from './findings';
import { gaugeLine } from './gauge';
import { type Report, type ReportOptions, runReport } from './index';
import { defaultStorePath } from './store';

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

/**
 * The one I/O seam. `runReport` reads the machine and probes the network, so a
 * test of the key grammar would otherwise be a test of the operator's Wi-Fi.
 */
export interface WatchProps {
  evaluate?: (options: ReportOptions) => Promise<Report>;
}

export function WatchTui({ evaluate = runReport }: WatchProps = {}): ReactElement {
  const { exit } = useApp();
  const [report, setReport] = useState<Report | null>(null);
  const [running, setRunning] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [cursor, setCursor] = useState(0);
  const [detail, setDetail] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [tick, setTick] = useState(0);
  const [active, setActive] = useState<string[]>([]);
  const [skipped, setSkipped] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [actionResult, setActionResult] = useState<string | null>(null);
  const deadlineRef = useRef<Deadline | null>(null);

  const probe = useCallback(() => {
    setRunning(true);
    setElapsed(0);
    setActive([]);
    setSkipped(false);
    setError(null);
    const deadline = Deadline.in(30_000);
    deadlineRef.current = deadline;
    evaluate({
      deadline,
      onProgress: ({ rung, phase }) =>
        setActive((current) =>
          phase === 'start' ? [...current, rung] : current.filter((r) => r !== rung),
        ),
    })
      .then((r) => {
        setReport(r);
        // Keep the cursor in range across re-probes; the finding set can shrink.
        setCursor((c) => Math.min(c, Math.max(0, r.findings.length - 1)));
      })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)))
      .finally(() => setRunning(false));
  }, [evaluate]);

  // Probe once on mount, and ONLY on mount. `probe` is deliberately not a
  // dependency here: re-probing whenever its identity changed would re-run the
  // whole ladder on every render for a caller that passed an inline `evaluate`.
  useEffect(probe, []);

  // A broken network means every probe runs to its timeout, so a first run can
  // take most of the budget. With no feedback that is indistinguishable from a
  // hang — reported as one. Tick the elapsed seconds so it is visibly working.
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => {
      setTick((t) => t + 1);
      setElapsed((e) => e + 0.1);
    }, 100);
    return () => clearInterval(timer);
  }, [running]);

  const selected = report?.findings[cursor];
  const selectedAction = selected ? (report?.actions[selected.key] ?? null) : null;

  useInput((input, key) => {
    if (input === 'q' || (key.ctrl && input === 'c')) {
      exit();
      return;
    }
    // The confirm gate. A mutation that runs as root does not happen on a
    // single keystroke, and the prompt states the inverse that will be
    // recorded — so the operator agrees to the way back, not just the change.
    //
    // lazygit's grammar: the SECOND `enter` is the confirmation. `y` still
    // works because a confirm prompt that refuses the obvious key is a small
    // cruelty, and `esc`/`n` back out.
    if (confirming) {
      if (key.return || input === 'y' || input === 'Y') {
        setConfirming(false);
        const fire = selectedAction;
        if (fire && isFireable(fire)) {
          setActionResult('working…');
          performAction(fire, run, undoPath(defaultStorePath()), Date.now())
            .then((outcome) => {
              setActionResult(
                outcome.ok
                  ? `done — undo with \`ws undo\`: ${outcome.entry.inverse.describe}`
                  : `NOT performed: ${outcome.reason}`,
              );
              if (outcome.ok) probe();
            })
            .catch((e: unknown) => setActionResult(String(e)));
        }
        return;
      }
      if (input === 'n' || input === 'N' || key.escape) {
        setConfirming(false);
        setActionResult(null);
      }
      return;
    }
    // `space` drilled in, so `space` backs out too — same key, both directions.
    if (detail) {
      if (key.escape || input === ' ') setDetail(false);
      return;
    }
    if (input === 'r' || input === 'R') {
      probe();
      return;
    }
    // esc while probing: cut the budget short. Pending probes clamp to zero and
    // in-flight ones are killed through the deadline's abort signal, so the
    // report assembles from whatever completed.
    //
    // The in-flight half used to be missing, and this comment used to claim
    // they "were already bounded" — true, but bounded by the timeout they were
    // handed when they spawned, not by the esc. So esc did nothing at all to
    // the slow probe you pressed it for.
    if (key.escape && running) {
      deadlineRef.current?.expire();
      setSkipped(true);
      return;
    }
    // lazygit's split: `space` INSPECTS, `enter` ACTS. Nothing in this TUI
    // mutates anything until an `enter` has been pressed twice, and the screen
    // between the two states the inverse it will record first.
    if (input === ' ') {
      setDetail(true);
      return;
    }
    if (key.return) {
      if (!selectedAction) {
        // `enter` is the act key, and this finding has nothing to act on.
        // Saying so beats a dead keystroke the operator reads as a freeze.
        setActionResult('nothing to remediate here — space for the evidence');
        return;
      }
      setActionResult(null);
      if (isFireable(selectedAction)) {
        setConfirming(true);
      } else {
        // §9.3: no recorded way back, so no one-keypress path. It is printed.
        setActionResult(`no recorded inverse — run it yourself:\n  ${asCommand(selectedAction)}`);
      }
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
    return (
      <Box flexDirection="column">
        <Text>
          {gaugeLine(tick, active, elapsed * 1000, deadlineRef.current?.remainingMs() ?? 0)}
        </Text>
        <Text dimColor>
          {skipped
            ? 'skipping remaining probes — assembling the report from what completed'
            : 'esc skip slow probes · q quit'}
        </Text>
      </Box>
    );
  }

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
        <Text dimColor>space back · q quit</Text>
      </Box>
    );
  }

  if (confirming && selectedAction) {
    return (
      <Box flexDirection="column">
        <Text bold color="yellow">
          Run this as root?
        </Text>
        <Text> </Text>
        <Text>{selectedAction.describe}</Text>
        <Text dimColor> {asCommand(selectedAction)}</Text>
        <Text> </Text>
        <Text color="green">
          Way back, recorded BEFORE it runs: {selectedAction.inverse?.describe} (`ws undo`)
        </Text>
        <Text> </Text>
        <Text dimColor>enter confirm · esc cancel</Text>
      </Box>
    );
  }

  return (
    <Box flexDirection="column">
      <Text bold>wellspring</Text>
      {running ? (
        <Text>
          {gaugeLine(tick, active, elapsed * 1000, deadlineRef.current?.remainingMs() ?? 0)}
        </Text>
      ) : null}
      {report.rootCause ? (
        <Text color="red">
          FIX FIRST [{report.rootCause.rung}] {report.rootCause.title}
        </Text>
      ) : report.findings.some((f) => f.severity === 'warn') ? (
        <Text color="yellow">
          No failing rung — but {report.findings.filter((f) => f.severity === 'warn').length}{' '}
          thing(s) could not be established
        </Text>
      ) : (
        <Text color="green">No failing rung.</Text>
      )}
      <Text> </Text>
      {report.findings.map((f, i) => (
        <Text key={f.key} color={severityColor(f)} inverse={i === cursor}>
          {i === cursor ? '>' : ' '} {actionMarker(report.actions[f.key])}{' '}
          {f.suppressedBy ? '·' : MARK[f.severity]} [{f.rung}] {f.title}
          {f.suppressedBy ? ' (suppressed)' : ''}
        </Text>
      ))}
      <Text> </Text>
      {actionResult ? <Text color="cyan">{actionResult}</Text> : null}
      <Text dimColor>{ACTION_LEGEND}</Text>
      <Text dimColor>
        ↑↓ move · space evidence{selectedAction ? ' · enter remediate' : ''} · r re-probe
        {running ? ' · esc skip slow probes' : ''} · q quit
      </Text>
    </Box>
  );
}

export async function renderWatch(): Promise<void> {
  const { render } = await import('ink');
  const { waitUntilExit } = render(<WatchTui />);
  await waitUntilExit();
}
