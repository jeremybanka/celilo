import { dim, green, red, reset } from './colors';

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
  /**
   * Buffered sub-event lines (already-formatted, ending in `\n`) that
   * we'd write to scrollback if this step fails. On success they're
   * dropped — the user only sees the ✔ line, no noise from the body
   * of the step. Interactive mode only; non-interactive emits sub-
   * events directly so this stays empty.
   */
  subEventBuffer: string[];
  /**
   * Most recent sub-event message (raw, no formatting) — shown in the
   * footer alongside the in-progress header so the user has live
   * visibility into what the step is doing right now. Cleared between
   * sub-events as new ones arrive.
   */
  latestSubEvent: string | null;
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
  /**
   * Footer-row state. In interactive mode, the in-progress header for
   * the deepest pending step is rendered as a "footer" — written
   * without a trailing `\n`, kept on the current cursor row, rewritten
   * via `\r` on each spinner tick, and cleared+redrawn when something
   * else needs to write to scrollback.
   *
   * This is what keeps in-progress headers OUT of scrollback. Plain
   * `MOVE_UP+CLEAR_LINE` collapse-on-finalize doesn't help on
   * terminals that capture the byte stream into scrollback regardless
   * of cursor escapes (Ghostty, iTerm in some configs, etc.) — once
   * the in-progress line has been emitted with `\n`, it lives in
   * history. The footer-row pattern just never emits the `\n`.
   *
   * `null` when no step is pending.
   */
  private currentFooter: string | null = null;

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
    this.clearFooter();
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

  /**
   * Compute the footer text for the deepest pending step. Returns null
   * when nothing's pending. Always called fresh from this.top so the
   * time gutter and spinner glyph reflect "right now".
   */
  private renderFooter(): string | null {
    if (!this.interactive) return null;
    const top = this.top;
    if (!top) return null;
    const indent = this.headerIndent(top.depth);
    const glyph = SPINNER_FRAMES[this.spinnerFrame];
    const prefixCols = 9 + 2 * top.depth;
    const fit = this.fitToWidth(top.doingMsg, prefixCols);
    const head = `  ${this.time()}  ${indent}${dim}${glyph}${reset} ${fit}`;
    if (!top.latestSubEvent) return head;
    // Append the latest sub-event inline as a dim suffix so the user
    // gets a "what's happening right now" peek without it ending up in
    // scrollback. Truncate so the combined head + suffix fits the
    // terminal width.
    const headVisibleLen = head.replace(/\x1b\[[0-9;]*m/g, '').length;
    const cols = this.out.columns ?? 0;
    if (cols <= 0) return head;
    const suffixBudget = cols - headVisibleLen - 4; // 4: " — " + 1 ellipsis slack
    if (suffixBudget < 8) return head;
    const sub = top.latestSubEvent.replace(/\x1b\[[0-9;]*m/g, '');
    const trimmed = sub.length <= suffixBudget ? sub : `${sub.slice(0, suffixBudget - 1)}…`;
    return `${head}  ${dim}— ${trimmed}${reset}`;
  }

  /**
   * Clear whatever footer is currently on the cursor's row and leave
   * the cursor at column 0. Caller can immediately write a new line
   * with `\n` (which will scroll the cleared footer position out and
   * leave the cursor at the next row, ready for a fresh footer).
   */
  private clearFooter(): void {
    if (this.currentFooter !== null) {
      try {
        this.write('\r\x1b[2K');
      } catch {
        /* stream closed, ignore */
      }
      this.currentFooter = null;
    }
  }

  /**
   * Write a fresh footer at the cursor's current position. No `\n` —
   * cursor ends at the end of the footer text, on the same row.
   * Subsequent calls overwrite via `\r`.
   */
  private drawFooter(): void {
    const footer = this.renderFooter();
    if (footer === null) return;
    try {
      this.write(footer);
      this.currentFooter = footer;
    } catch {
      /* stream closed, ignore */
    }
  }

  /**
   * Wrap a "write a normal line that should appear in scrollback" so
   * the footer is cleared first, the new line is emitted (with its
   * own `\n`), then the footer is redrawn at the new bottom-row
   * position. In non-interactive mode this is just `write(line)`.
   *
   * `line` MUST end in `\n`. Caller is responsible for that.
   */
  private writeAboveFooter(line: string): void {
    if (this.interactive) {
      this.clearFooter();
      this.write(line);
      this.drawFooter();
    } else {
      this.write(line);
    }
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
        subEventBuffer: [],
        latestSubEvent: null,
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
        subEventBuffer: [],
        latestSubEvent: null,
      });
      this.write(`[progress:push] ${doingMsg} | ${doneMsg}\n`);
      return;
    }
    this.pushStepInternal(doingMsg, doneMsg);
  }

  /** Render-mode helper: push a new step and reflect it in the footer. */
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
      subEventBuffer: [],
      latestSubEvent: null,
    };
    this.pendingStack.push(newStep);

    this.spinnerFrame = 0;
    // Footer-row pattern: clear whatever footer was there for the
    // previous top, draw the new top's footer in its place. No `\n`
    // means scrollback never sees this in-progress header.
    this.clearFooter();
    this.drawFooter();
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
    this.writeAboveFooter(`  ${this.time()}  ${fit}\n`);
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
    const formatted = `  ${this.time()}${indent}${fit}\n`;
    const top = this.top;
    if (this.interactive && top) {
      // Buffer instead of writing to scrollback. On success the buffer
      // is dropped (clean ✔ line, no noise). On failure it gets flushed
      // so the operator sees the diagnostic context that led up to the
      // failure. Footer carries the live "what's happening" peek via
      // latestSubEvent.
      top.subEventBuffer.push(formatted);
      top.latestSubEvent = message;
      top.subEventCount++;
      this.clearFooter();
      this.drawFooter();
      return;
    }
    // Non-interactive (piped output, protocol mode already returned
    // above) or orphan sub-event with no pending step: emit directly.
    this.writeAboveFooter(formatted);
    if (top) top.subEventCount++;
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
    // After all pending steps are finalized, the footer should already
    // be null (no top → no footer rendered). Clear defensively in case
    // a stray footer is hanging around, then ensure the cursor lands
    // on a clean line so the calling shell's prompt doesn't clobber
    // anything we wrote.
    if (this.currentFooter !== null) {
      this.clearFooter();
      this.write('\n');
    }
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
    // Footer-row pattern: the in-progress header was never written to
    // scrollback (only the footer carried it). Clear the footer, pop
    // the step, redraw the footer for whatever the new top is.
    this.clearFooter();
    this.pendingStack.pop();
    this.drawFooter();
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
   * Pop the top step and emit its "✔ doneMsg" line. With the footer-row
   * pattern, the in-progress header was never written to scrollback —
   * it lived only in `currentFooter`. We clear the footer, write the
   * done line, pop the step (so `this.top` reflects the new top, if
   * any), then redraw the footer for that new top.
   *
   * Ordering matters: pop must happen between the line write and the
   * footer redraw, otherwise we'd redraw the footer with the just-
   * finalized step's text.
   */
  private finalizeTopStep(overrideMessage?: string): void {
    const top = this.top;
    if (!top) return;
    this.stopSpinner();

    if (overrideMessage) top.doneMsg = overrideMessage;

    const indent = this.headerIndent(top.depth);
    const doneLine = `  ${this.time()}  ${indent}${green}✔${reset} ${top.doneMsg}\n`;
    if (this.interactive) {
      this.clearFooter();
      this.write(doneLine);
      this.pendingStack.pop();
      this.drawFooter();
    } else {
      this.write(doneLine);
      this.pendingStack.pop();
    }

    this.startSpinner();
  }

  private finalizeFailed(message: string): void {
    // On failure, flush buffered sub-events into scrollback so the
    // operator sees the diagnostic context that led up to the failure,
    // then append a "✗ msg" line and pop. Same ordering constraint as
    // finalizeTopStep — pop happens between writing the fail line and
    // redrawing the footer.
    const top = this.top;
    if (!top) return;
    this.stopSpinner();
    const indent = this.headerIndent(top.depth);
    const failLine = `  ${this.time()}  ${indent}${red}✗${reset} ${message}\n`;
    if (this.interactive) {
      this.clearFooter();
      for (const line of top.subEventBuffer) this.write(line);
      this.write(failLine);
      this.pendingStack.pop();
      this.drawFooter();
    } else {
      this.write(failLine);
      this.pendingStack.pop();
    }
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
    // Footer-row pattern: the in-progress header lives ON THE CURRENT
    // ROW (no `\n`). Redraw it in place via `\r` + clear + write,
    // updating the spinner glyph and the time gutter (which has
    // ticked forward). No need for cursor save/restore or MOVE_UP —
    // we're already on the footer row.
    try {
      this.clearFooter();
      this.drawFooter();
    } catch {
      this.stopSpinner();
    }
  }
}
