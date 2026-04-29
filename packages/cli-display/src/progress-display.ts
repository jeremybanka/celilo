import { CLEAR_LINE, MOVE_UP, dim, green, red, reset } from './colors';

export type DisplayMode = 'render' | 'protocol' | 'auto';

export interface DisplayWriter {
  write(s: string): void;
  isTTY?: boolean;
}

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

  constructor(opts: ProgressDisplayOptions = {}) {
    this.out = opts.out ?? process.stdout;
    const mode = opts.mode ?? 'auto';
    this.resolvedMode = mode === 'auto' ? (this.out.isTTY ? 'render' : 'protocol') : mode;
    this.interactive = this.resolvedMode === 'render' && !!this.out.isTTY;
    this.testStart = opts.startTime ?? Date.now();
    this.expectedDuration = opts.expectedDuration;
  }

  reset(testStart: number, expectedDuration?: number): void {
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
    this.write(`  ${this.time()}  ${dim}…${reset} ${doingMsg}\n`);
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
    if (this.interactive && this.pending) {
      this.write(`${MOVE_UP}${CLEAR_LINE}`);
      this.write(`  ${this.time()}    ${message}\n`);
      this.write(`  ${this.time()}  ${dim}…${reset} ${this.pending.doingMsg}\n`);
      this.subEventCount++;
    } else {
      this.write(`  ${this.time()}    ${message}\n`);
      if (this.pending) this.subEventCount++;
    }
  }

  flush(): void {
    if (this.resolvedMode === 'protocol') {
      if (this.pending) {
        this.write(`[progress:done]\n`);
        this.pending = null;
      }
      return;
    }
    this.finalizePending();
  }

  abandon(): void {
    if (!this.pending) return;
    if (this.resolvedMode === 'protocol') {
      this.pending = null;
      return;
    }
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

  private finalizePending(): void {
    if (!this.pending) return;
    if (this.interactive) {
      const linesToErase = this.subEventCount + 1;
      for (let i = 0; i < linesToErase; i++) this.write(`${MOVE_UP}${CLEAR_LINE}`);
    }
    this.write(`  ${this.time()}  ${green}✔${reset} ${this.pending.doneMsg}\n`);
    this.pending = null;
    this.subEventCount = 0;
  }

  private finalizeFailed(message: string): void {
    if (this.interactive && this.pending) {
      const linesToErase = this.subEventCount + 1;
      for (let i = 0; i < linesToErase; i++) this.write(`${MOVE_UP}${CLEAR_LINE}`);
    }
    this.write(`  ${this.time()}  ${red}✗${reset} ${message}\n`);
    this.pending = null;
    this.subEventCount = 0;
  }
}
