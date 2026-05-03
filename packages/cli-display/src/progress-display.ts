import { CLEAR_LINE, MOVE_UP, dim, green, red, reset } from './colors';

export type DisplayMode = 'render' | 'protocol' | 'auto';

export interface DisplayWriter {
  write(s: string): void;
  isTTY?: boolean;
  rows?: number;
  /**
   * Terminal column width. Used to truncate long sub-event messages so
   * they don't wrap to a second visual row — wrapping breaks the
   * MOVE_UP+CLEAR_LINE collapse-on-finalize logic, which counts
   * logical lines, not visual rows. `process.stdout.columns` is the
   * usual provider on Node/Bun.
   */
  columns?: number;
}

// 8-dot Braille rotation: each frame has 7 of 8 dots in a 2×4 rectangle filled,
// with the gap walking around the perimeter. Reads as a clear spinning ring of
// dots in any monospace font that has the Unicode Braille block.
const SPINNER_FRAMES = ['⣾', '⣽', '⣻', '⢿', '⡿', '⣟', '⣯', '⣷'];
const SPINNER_TICK_MS = 100;
// Visible-column where a depth-0 spinner glyph sits on the pending line:
// "  " (2) + " 217s" (5, padStart(4)+s) + "  " (2) = 9 columns precede it.
// Nested steps add 2 columns of indent per depth level.
const SPINNER_COLUMN_BASE = 10;
const INDENT_PER_LEVEL = 2;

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
  /** Sub-events written under this step since it became pending. */
  subEventCount: number;
  /** Stack depth at the time this step was pushed (0 = outermost). */
  depth: number;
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

  /**
   * Stack of currently-pending steps, outermost first. The top of the
   * stack is the deepest pending step (where the spinner ticks and where
   * subEvent lines nest under).
   */
  private pendingStack: PendingStep[] = [];
  private testStart: number;
  private expectedDuration: number | undefined;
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
    this.pendingStack = [];
    this.testStart = testStart;
    this.expectedDuration = expectedDuration;
    this.testFailing = false;
  }

  markTestFailing(): void {
    this.testFailing = true;
  }

  /** Read access for callers that need to know whether anything is pending. */
  get hasPending(): boolean {
    return this.pendingStack.length > 0;
  }

  private get top(): PendingStep | null {
    return this.pendingStack[this.pendingStack.length - 1] ?? null;
  }

  private time(): string {
    const elapsed = Math.floor((Date.now() - this.testStart) / 1000);
    return formatCountdown(elapsed, this.expectedDuration);
  }

  private write(s: string): void {
    this.out.write(s);
  }

  /**
   * Truncate a message so its rendered prefix + body fits within the
   * terminal's column width. Wrapping breaks the MOVE_UP+CLEAR_LINE
   * collapse-on-finalize logic — that counts *logical* lines emitted,
   * but a wrapped logical line takes 2+ *visual* rows on screen, so
   * MOVE_UP undershoots and the residue stays visible. Truncating
   * before write keeps everything on a single visual row.
   *
   * No-op when:
   *   - The writer has no `columns` (e.g. piped output, or older
   *     custom writer that didn't pass it through).
   *   - The message already fits.
   *
   * The truncation strips ANSI color escapes from the length count
   * (they don't take visible columns) and appends a single-char
   * ellipsis when something was cut, so the truncation is visible.
   *
   * `prefixCols` is the visible-column width of whatever the caller
   * is about to write before this message (time gutter + indent).
   */
  private fitToWidth(message: string, prefixCols: number): string {
    const cols = this.out.columns;
    if (!cols || cols <= 0) return message;
    const visibleLen = message.replace(/\x1b\[[0-9;]*m/g, '').length;
    if (prefixCols + visibleLen <= cols) return message;
    // Reserve 1 col for the ellipsis. Avoid <= 0 budget on extremely
    // narrow terminals — still emit at least 1 visible char.
    const budget = Math.max(1, cols - prefixCols - 1);
    // Naive char-slice — we'd lose ANSI sequences mid-stream and risk
    // emitting a stray fragment. The messages cli-display receives
    // for sub-events are typically plain text (logger output); if
    // colored content shows up here in the future this becomes a TODO
    // to walk ANSI-aware. For now, strip escapes from the truncation.
    const stripped = message.replace(/\x1b\[[0-9;]*m/g, '');
    return `${stripped.slice(0, budget)}…`;
  }

  /** Indent string for a sub-event written under a step at the given depth. */
  private subEventIndent(depth: number): string {
    // Header at depth N is at column 10 + N*2; sub-events sit two columns
    // further right than that (under the message text, not the glyph).
    return `  ${'  '.repeat(depth)}`;
  }

  /** Indent string for a step header (or done line) at the given depth. */
  private headerIndent(depth: number): string {
    return '  '.repeat(depth);
  }

  /**
   * Begin a new step. If a step is already pending, that step is
   * finalized first (peer transition — the current top is "done"
   * before the new one begins). Use pushStep() instead when the new
   * step is logically nested *inside* the current one.
   */
  startStep(doingMsg: string, doneMsg: string): void {
    if (this.resolvedMode === 'protocol') {
      this.pendingStack.push({
        doingMsg,
        doneMsg,
        startTime: Date.now(),
        subEventCount: 0,
        depth: this.pendingStack.length,
      });
      this.write(`[progress:start] ${doingMsg} | ${doneMsg}\n`);
      return;
    }

    if (this.top) {
      if (this.testFailing) {
        this.finalizeFailed(this.top.doingMsg);
      } else {
        this.finalizeTopStep();
      }
    }
    this.pushStepInternal(doingMsg, doneMsg);
  }

  /**
   * Push a new step *inside* the current pending step. Used for
   * structurally-nested work (e.g. capability calls inside a hook). The
   * parent step stays pending; doneStep() / failStep() pop the child
   * back off, leaving the parent in place.
   */
  pushStep(doingMsg: string, doneMsg: string): void {
    if (this.resolvedMode === 'protocol') {
      this.pendingStack.push({
        doingMsg,
        doneMsg,
        startTime: Date.now(),
        subEventCount: 0,
        depth: this.pendingStack.length,
      });
      this.write(`[progress:push] ${doingMsg} | ${doneMsg}\n`);
      return;
    }
    this.pushStepInternal(doingMsg, doneMsg);
  }

  /** Render-mode helper: write a header line and push a new step. */
  private pushStepInternal(doingMsg: string, doneMsg: string): void {
    // Stop the spinner on the old top — the new top will get one.
    this.stopSpinner();

    const depth = this.pendingStack.length;
    const newStep: PendingStep = {
      doingMsg,
      doneMsg,
      startTime: Date.now(),
      subEventCount: 0,
      depth,
    };
    this.pendingStack.push(newStep);

    // The header line we're about to write counts as a sub-event of the
    // parent (it'll be erased when the parent finalizes).
    if (depth > 0) {
      this.pendingStack[depth - 1].subEventCount++;
    }

    this.spinnerFrame = 0;
    const indent = this.headerIndent(depth);
    this.write(`  ${this.time()}  ${indent}${dim}${SPINNER_FRAMES[0]}${reset} ${doingMsg}\n`);
    this.startSpinner();
  }

  /** Pop the top pending step (success). Optionally override its done msg. */
  doneStep(overrideMessage?: string): void {
    if (this.resolvedMode === 'protocol') {
      this.write(`[progress:done]${overrideMessage ? ` ${overrideMessage}` : ''}\n`);
      this.pendingStack.pop();
      return;
    }
    this.finalizeTopStep(overrideMessage);
  }

  /** Pop the top pending step (failure) and write a ✗ line. */
  failStep(message: string): void {
    if (this.resolvedMode === 'protocol') {
      this.write(`[progress:fail] ${message}\n`);
      this.pendingStack.pop();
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
    // Flush every pending step before writing a top-level instant event,
    // so the event lands at column 0 (no nested indent under a step that's
    // about to be replaced anyway).
    while (this.top) this.finalizeTopStep();
    // Prefix layout: 2 leading spaces + time gutter (5: "  Xs " padded) + 2 separator = 9.
    const fit = this.fitToWidth(message, 9);
    this.write(`  ${this.time()}  ${fit}\n`);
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
    // Sub-events nest under whatever step is currently on top of the
    // stack. With no pending step, fall back to top-level indent so
    // orphan sub-events don't render visibly nested under nothing.
    const depth = this.pendingStack.length;
    const indent = this.subEventIndent(depth);
    // Prefix: 2 leading + time gutter (5) + indent (2 + 2*depth) = 9 + 2*depth.
    const prefixCols = 9 + 2 * depth;
    const fit = this.fitToWidth(message, prefixCols);
    this.write(`  ${this.time()}${indent}${fit}\n`);
    if (this.top) this.top.subEventCount++;
  }

  flush(): void {
    if (this.resolvedMode === 'protocol') {
      while (this.pendingStack.length > 0) {
        this.write('[progress:done]\n');
        this.pendingStack.pop();
      }
      return;
    }
    while (this.top) this.finalizeTopStep();
  }

  /**
   * Drop the top pending step without printing a done/fail line. Used
   * when the caller (e.g. cross-module ensure interview) needs a clean
   * canvas for whatever it renders next.
   */
  abandon(): void {
    if (!this.top) return;
    this.stopSpinner();
    if (this.resolvedMode === 'protocol') {
      this.pendingStack.pop();
      return;
    }
    if (this.interactive) {
      const top = this.top;
      const linesToErase = top.subEventCount + 1;
      for (let i = 0; i < linesToErase; i++) this.write(`${MOVE_UP}${CLEAR_LINE}`);
    }
    this.pendingStack.pop();
    // The header we just erased had counted as a sub-event of the
    // parent — undo that increment so finalizing the parent later
    // erases the right number of lines.
    const parent = this.top;
    if (parent && parent.subEventCount > 0) parent.subEventCount--;
    this.startSpinner();
  }

  abandonFailed(): void {
    if (!this.top) return;
    if (this.resolvedMode === 'protocol') {
      this.write(`[progress:fail] ${this.top.doingMsg}\n`);
      this.pendingStack.pop();
      return;
    }
    this.finalizeFailed(this.top.doingMsg);
  }

  /**
   * Pop the top step and replace its sub-events + header line with a
   * single "✔ doneMsg" line at the same depth. In interactive mode this
   * uses MOVE_UP+CLEAR_LINE to physically collapse; in non-interactive
   * render mode we just append the done line so the sub-events remain
   * visible in scrollback.
   */
  private finalizeTopStep(overrideMessage?: string): void {
    const top = this.top;
    if (!top) return;
    this.stopSpinner();

    if (overrideMessage) top.doneMsg = overrideMessage;

    if (this.interactive) {
      const linesToErase = top.subEventCount + 1;
      for (let i = 0; i < linesToErase; i++) this.write(`${MOVE_UP}${CLEAR_LINE}`);
    }

    const indent = this.headerIndent(top.depth);
    this.write(`  ${this.time()}  ${indent}${green}✔${reset} ${top.doneMsg}\n`);
    this.pendingStack.pop();

    // The new line we wrote replaces the old header in the parent's
    // visible-line count. The parent's subEventCount was incremented
    // when we pushed this child; that count remains accurate (one
    // header → one done line, both count as parent sub-events).
    this.startSpinner();
  }

  private finalizeFailed(message: string): void {
    // On failure, keep the sub-events visible — they're the user's best
    // context for diagnosing what broke. Append "✗ msg" after them and
    // pop the step.
    const top = this.top;
    if (!top) return;
    this.stopSpinner();
    const indent = this.headerIndent(top.depth);
    this.write(`  ${this.time()}  ${indent}${red}✗${reset} ${message}\n`);
    this.pendingStack.pop();
    this.startSpinner();
  }

  private startSpinner(): void {
    if (!this.interactive || !this.top) return;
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
   * Redraw the spinner glyph at the top step's header, then restore the
   * cursor to its previous position. Uses DECSC/DECRC (ESC 7 / ESC 8)
   * save/restore, supported by macOS Terminal, iTerm2, Alacritty, and
   * modern xterms. We never throw out of the timer callback — a write
   * error or off-screen spinner just stops the animation cleanly.
   */
  private tickSpinner(): void {
    const top = this.top;
    if (!top || !this.interactive) {
      this.stopSpinner();
      return;
    }
    this.spinnerFrame = (this.spinnerFrame + 1) % SPINNER_FRAMES.length;
    const linesUp = top.subEventCount + 1;
    // If the top header has scrolled off the visible viewport, our
    // MOVE_UP would land on the wrong row and corrupt other output.
    // Skip drawing this frame; the next finalize will collapse cleanly.
    const rows = this.out.rows;
    if (rows && linesUp >= rows) return;

    try {
      const glyph = SPINNER_FRAMES[this.spinnerFrame];
      const col = SPINNER_COLUMN_BASE + top.depth * INDENT_PER_LEVEL;
      this.write(`\x1b7\x1b[${linesUp}A\x1b[${col}G${dim}${glyph}${reset}\x1b8`);
    } catch {
      // Stream closed or otherwise unwritable — stop animating so we
      // don't keep throwing.
      this.stopSpinner();
    }
  }
}
