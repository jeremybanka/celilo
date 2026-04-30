import { CLEAR_LINE, MOVE_UP, dim, green, red, reset } from './colors';

export type DisplayMode = 'render' | 'protocol' | 'auto';

export interface DisplayWriter {
  write(s: string): void;
  isTTY?: boolean;
  rows?: number;
}

// 8-dot Braille rotation: each frame has 7 of 8 dots in a 2×4 rectangle filled,
// with the gap walking around the perimeter. Reads as a clear spinning ring of
// dots in any monospace font that has the Unicode Braille block.
const SPINNER_FRAMES = ['⣾', '⣽', '⣻', '⢿', '⡿', '⣟', '⣯', '⣷'];
const SPINNER_TICK_MS = 100;
// Visible-column where the spinner glyph sits on the pending line:
// "  " (2) + " 217s" (5, padStart(4)+s) + "  " (2) = 9 columns precede it.
const SPINNER_COLUMN = 10;

export interface ProgressDisplayOptions {
  mode?: DisplayMode;
  expectedDuration?: number;
  startTime?: number;
  out?: DisplayWriter;
}

interface PendingStep {
  doingMsg: string;
  doneMsg: string;
  startTime: number;
}

function formatCountdown(elapsedSecs: number, expectedSecs: number | undefined): string {
  if (!expectedSecs) return `${dim}${String(elapsedSecs).padStart(4)}s${reset}`;
  const remaining = expectedSecs - elapsedSecs;
  if (remaining >= 0) return `${dim}${String(remaining).padStart(4)}s${reset}`;
  return `${red}${String(remaining).padStart(4)}s${reset}`;
}

export class ProgressDisplay {
  private readonly out: DisplayWriter;
  private readonly resolvedMode: 'render' | 'protocol';
  private readonly interactive: boolean;

  private pending: PendingStep | null = null;
  private testStart: number;
  private expectedDuration: number | undefined;
  private subEventCount = 0;
  private testFailing = false;
  private spinnerInterval: ReturnType<typeof setInterval> | null = null;
  private spinnerFrame = 0;

  constructor(opts: ProgressDisplayOptions = {}) {
    this.out = opts.out ?? process.stdout;
    const mode = opts.mode ?? 'auto';
    this.resolvedMode = mode === 'auto' ? (this.out.isTTY ? 'render' : 'protocol') : mode;
    this.interactive = this.resolvedMode === 'render' && !!this.out.isTTY;
    this.testStart = opts.startTime ?? Date.now();
    this.expectedDuration = opts.expectedDuration;
  }

  reset(testStart: number, expectedDuration?: number): void {
    this.stopSpinner();
    this.pending = null;
    this.testStart = testStart;
    this.expectedDuration = expectedDuration;
    this.subEventCount = 0;
    this.testFailing = false;
  }

  markTestFailing(): void {
    this.testFailing = true;
  }

  private time(): string {
    const elapsed = Math.floor((Date.now() - this.testStart) / 1000);
    return formatCountdown(elapsed, this.expectedDuration);
  }

  private write(s: string): void {
    this.out.write(s);
  }

  startStep(doingMsg: string, doneMsg: string): void {
    if (this.resolvedMode === 'protocol') {
      this.pending = { doingMsg, doneMsg, startTime: Date.now() };
      this.write(`[progress:start] ${doingMsg} | ${doneMsg}\n`);
      return;
    }

    if (this.pending && this.testFailing) {
      this.finalizeFailed(this.pending.doingMsg);
    } else {
      this.finalizePending();
    }
    this.pending = { doingMsg, doneMsg, startTime: Date.now() };
    this.subEventCount = 0;
    this.spinnerFrame = 0;
    this.write(`  ${this.time()}  ${dim}${SPINNER_FRAMES[0]}${reset} ${doingMsg}\n`);
    this.startSpinner();
  }

  doneStep(overrideMessage?: string): void {
    if (this.resolvedMode === 'protocol') {
      this.write(`[progress:done]${overrideMessage ? ` ${overrideMessage}` : ''}\n`);
      this.pending = null;
      return;
    }
    if (this.pending && overrideMessage) {
      this.pending.doneMsg = overrideMessage;
    }
    this.finalizePending();
  }

  failStep(message: string): void {
    if (this.resolvedMode === 'protocol') {
      this.write(`[progress:fail] ${message}\n`);
      this.pending = null;
      return;
    }
    this.finalizeFailed(message);
  }

  instantEvent(message: string): void {
    if (message.includes('\n')) {
      // First line emits as the instantEvent itself; remaining lines
      // become indented sub-events under it.
      const [first, ...rest] = message.split('\n');
      this.instantEvent(first);
      for (const line of rest) {
        if (line.length > 0) this.subEvent(line);
      }
      return;
    }

    if (this.resolvedMode === 'protocol') {
      this.write(`[progress] ${message}\n`);
      return;
    }
    this.finalizePending();
    this.write(`  ${this.time()}  ${message}\n`);
  }

  subEvent(message: string): void {
    // A multiline message (e.g. `log.success` called with embedded \n)
    // would otherwise emit only the first line with a time gutter and
    // dump the remainder raw, breaking column alignment. Split and
    // recurse so every line gets its own prefix.
    if (message.includes('\n')) {
      for (const line of message.split('\n')) {
        if (line.length > 0) this.subEvent(line);
      }
      return;
    }

    if (this.resolvedMode === 'protocol') {
      this.write(`[progress:sub] ${message}\n`);
      return;
    }
    // Always append. We used to MOVE_UP+CLEAR_LINE the pending "… doing"
    // line on every sub-event so it stayed at the bottom, but that
    // produced a repeating "… Deploying software" pattern in any
    // terminal that captured the byte stream verbatim (scroll-back,
    // tee, recordings) and made the output unpleasant to scan. The
    // pending "…" now stays where startStep put it; sub-events flow
    // below it; finalizePending prints "✔ done" as a new line.
    //
    // When no pending step is active, fall back to top-level indent so
    // orphan sub-events don't render as visibly-nested with no header
    // to nest under. (finalizePending only erases sub-events while a
    // pending step exists, so without this the orphans pile up.)
    const indent = this.pending ? '    ' : '  ';
    this.write(`  ${this.time()}${indent}${message}\n`);
    if (this.pending) this.subEventCount++;
  }

  flush(): void {
    if (this.resolvedMode === 'protocol') {
      if (this.pending) {
        this.write('[progress:done]\n');
        this.pending = null;
      }
      return;
    }
    this.finalizePending();
  }

  abandon(): void {
    if (!this.pending) return;
    this.stopSpinner();
    if (this.resolvedMode === 'protocol') {
      this.pending = null;
      return;
    }
    // In interactive mode, erase the "…" line and any sub-events so the
    // caller (e.g. cross-module ensure interview) gets a clean canvas
    // for whatever it needs to render next. Non-interactive: leave the
    // sub-events visible — they're useful context if this is being
    // captured to a log.
    if (this.interactive) {
      const linesToErase = this.subEventCount + 1;
      for (let i = 0; i < linesToErase; i++) this.write(`${MOVE_UP}${CLEAR_LINE}`);
    }
    this.pending = null;
    this.subEventCount = 0;
  }

  abandonFailed(): void {
    if (!this.pending) return;
    if (this.resolvedMode === 'protocol') {
      this.write(`[progress:fail] ${this.pending.doingMsg}\n`);
      this.pending = null;
      return;
    }
    this.finalizeFailed(this.pending.doingMsg);
  }

  /**
   * Collapse the pending step on completion. In interactive mode, erase
   * every sub-event we appended since startStep AND the "…" line, then
   * print "✔ done" in the line where "…" used to be. The user sees a
   * single "✔ doneMsg" replacing the whole pending block — the cele2e
   * collapse-on-success effect.
   *
   * In non-interactive render mode (e.g. CI logs, pipes), just append
   * "✔ done" at the end so the sub-events stay visible.
   *
   * Note: subEvent itself does NOT use cursor magic — only finalize-on-
   * done. That keeps the output clean during the step (no per-event
   * flicker) and only collapses once at the end.
   */
  private finalizePending(): void {
    if (!this.pending) return;
    this.stopSpinner();
    if (this.interactive) {
      const linesToErase = this.subEventCount + 1;
      for (let i = 0; i < linesToErase; i++) this.write(`${MOVE_UP}${CLEAR_LINE}`);
    }
    this.write(`  ${this.time()}  ${green}✔${reset} ${this.pending.doneMsg}\n`);
    this.pending = null;
    this.subEventCount = 0;
  }

  private finalizeFailed(message: string): void {
    // On failure, keep the sub-events visible — they're the user's
    // best context for diagnosing what broke. Just append "✗ msg"
    // after them. (doneStep/finalizePending still collapses on
    // success because successful sub-events are noise.)
    this.stopSpinner();
    this.write(`  ${this.time()}  ${red}✗${reset} ${message}\n`);
    this.pending = null;
    this.subEventCount = 0;
  }

  private startSpinner(): void {
    if (!this.interactive) return;
    this.stopSpinner();
    const id = setInterval(() => this.tickSpinner(), SPINNER_TICK_MS);
    // unref() so the timer never blocks process exit. Bun and Node both
    // support it; guard for any exotic timer implementation just in case.
    const maybeUnref = (id as unknown as { unref?: () => void }).unref;
    if (typeof maybeUnref === 'function') {
      maybeUnref.call(id);
    }
    this.spinnerInterval = id;
  }

  private stopSpinner(): void {
    if (this.spinnerInterval) {
      clearInterval(this.spinnerInterval);
      this.spinnerInterval = null;
    }
  }

  /**
   * Redraw the spinner glyph at column 10 of the pending line, then
   * restore the cursor to its previous position. Uses DECSC/DECRC
   * (ESC 7 / ESC 8) save/restore, supported by macOS Terminal, iTerm2,
   * Alacritty, and modern xterms. We never throw out of the timer
   * callback — a write error or off-screen spinner just stops the
   * animation cleanly.
   */
  private tickSpinner(): void {
    if (!this.pending || !this.interactive) {
      this.stopSpinner();
      return;
    }
    this.spinnerFrame = (this.spinnerFrame + 1) % SPINNER_FRAMES.length;
    const linesUp = this.subEventCount + 1;
    // If the pending line has scrolled off the visible viewport, our
    // MOVE_UP would land on the wrong row and corrupt other output.
    // Skip drawing this frame; the next finalize will collapse cleanly.
    const rows = this.out.rows;
    if (rows && linesUp >= rows) return;

    try {
      const glyph = SPINNER_FRAMES[this.spinnerFrame];
      this.write(`\x1b7\x1b[${linesUp}A\x1b[${SPINNER_COLUMN}G${dim}${glyph}${reset}\x1b8`);
    } catch {
      // Stream closed or otherwise unwritable — stop animating so we
      // don't keep throwing.
      this.stopSpinner();
    }
  }
}
