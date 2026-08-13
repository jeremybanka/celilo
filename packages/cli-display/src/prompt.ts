/**
 * Interactive terminal prompts — text, password, confirm, select, multiselect.
 *
 * These replace `@clack/prompts` (celilo#699). Two behaviours differ from it
 * deliberately, and both are the reason for the swap:
 *
 *  1. **Everything renders to stderr.** clack wrote its chrome to stdout, which
 *     merged the interaction with the command's result. That is why
 *     `src/test-utils/cli.ts` had to capture both streams to find an error
 *     message, and why a `│  ` prefix could land in the middle of a payload a
 *     caller was parsing. stdout is the data channel; stderr is everything else.
 *
 *  2. **A non-TTY stdin is refused, not read.** clack reads keypresses off
 *     stdin whether or not it is a terminal, so on a pipe the next newline
 *     submits the prompt at its default and the answer is indistinguishable
 *     from a considered human one. It also simply hangs when nothing arrives —
 *     `commands/module-remove.ts` carried a workaround for exactly that. Here a
 *     non-interactive caller gets `PromptUnavailableError` immediately.
 *
 * New interactive decisions should not call these at all: they belong on the
 * event-bus interview (see openspec/specs/headless-cli-interview/spec.md), which
 * is answerable headlessly. These exist to render a bus question on a terminal,
 * and to serve the legacy direct prompts that predate the interview.
 */

import { colors } from './colors';

/** Returned when the operator cancels (Ctrl-C or Escape). */
export const CANCEL: unique symbol = Symbol('cli-display.cancel');

export type Cancelled = typeof CANCEL;

export function isCancel(value: unknown): value is Cancelled {
  return value === CANCEL;
}

/**
 * Thrown when a prompt is reached with no terminal to render it on. Callers
 * that can proceed without an answer should check `isInteractive()` first;
 * the throw exists so that the ones that can't fail loudly instead of hanging.
 */
export class PromptUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PromptUnavailableError';
  }
}

/** True when there is both a keyboard to read from and a terminal to draw on. */
export function isInteractive(): boolean {
  return Boolean(process.stdin.isTTY && process.stderr.isTTY);
}

const out = () => process.stderr;

const SYMBOLS = {
  active: '◆',
  done: '◇',
  cancelled: '■',
  bar: '│',
  selected: '●',
  unselected: '○',
  checked: '◼',
  unchecked: '◻',
};

interface Key {
  name: string;
  ctrl: boolean;
  sequence: string;
}

/**
 * Split one stdin chunk into individual keystrokes.
 *
 * A read does NOT correspond to a keypress. Fast typing, a paste, and any
 * terminal doing local echo of a multi-character sequence all deliver several
 * keys in one chunk. Treating the chunk as a single key made a paste of
 * `homebridge\r` insert the carriage return as literal text instead of
 * submitting — caught by driving the prompt under a real PTY.
 *
 * Escape sequences (`\x1b[A`, `\x1b[3~`, `\x1bOF`) are consumed whole, up to
 * their terminating letter or `~`; everything else is one Unicode code point,
 * so a multi-byte character is not split down the middle.
 */
export function tokenize(input: string): string[] {
  const chars = [...input];
  const tokens: string[] = [];
  let i = 0;
  while (i < chars.length) {
    if (chars[i] === '\x1b' && (chars[i + 1] === '[' || chars[i + 1] === 'O')) {
      let end = i + 2;
      while (end < chars.length && !/[A-Za-z~]/.test(chars[end])) end++;
      tokens.push(chars.slice(i, end + 1).join(''));
      i = end + 1;
    } else {
      tokens.push(chars[i]);
      i++;
    }
  }
  return tokens;
}

function decodeKey(sequence: string): Key {
  if (sequence === '\x03') return { name: 'ctrl-c', ctrl: true, sequence };
  if (sequence === '\x04') return { name: 'ctrl-d', ctrl: true, sequence };
  if (sequence === '\x01') return { name: 'home', ctrl: true, sequence };
  if (sequence === '\x05') return { name: 'end', ctrl: true, sequence };
  if (sequence === '\r' || sequence === '\n') return { name: 'return', ctrl: false, sequence };
  if (sequence === '\x7f' || sequence === '\b') return { name: 'backspace', ctrl: false, sequence };
  if (sequence === '\t') return { name: 'tab', ctrl: false, sequence };
  if (sequence === '\x1b') return { name: 'escape', ctrl: false, sequence };

  if (sequence.startsWith('\x1b[') || sequence.startsWith('\x1bO')) {
    const code = sequence.slice(2);
    switch (code) {
      case 'A':
        return { name: 'up', ctrl: false, sequence };
      case 'B':
        return { name: 'down', ctrl: false, sequence };
      case 'C':
        return { name: 'right', ctrl: false, sequence };
      case 'D':
        return { name: 'left', ctrl: false, sequence };
      case 'H':
      case '1~':
        return { name: 'home', ctrl: false, sequence };
      case 'F':
      case '4~':
        return { name: 'end', ctrl: false, sequence };
      case '3~':
        return { name: 'delete', ctrl: false, sequence };
      default:
        return { name: 'unknown', ctrl: false, sequence };
    }
  }

  return { name: sequence, ctrl: false, sequence };
}

type KeyHandler = (key: Key) => 'continue' | 'submit' | 'cancel';

/**
 * Drive one prompt to completion: put stdin in raw mode, redraw `render()`
 * after every keypress, and resolve when `onKey` says the prompt is done.
 *
 * Redraw works by counting the lines of the previous frame and moving the
 * cursor back up over them, so every frame must be measured AFTER it is
 * written rather than assumed.
 */
async function runPrompt(
  label: string,
  render: (state: 'active' | 'done' | 'cancelled') => string,
  onKey: KeyHandler,
): Promise<'submit' | 'cancel'> {
  if (!isInteractive()) {
    throw new PromptUnavailableError(
      `Cannot prompt for "${label}": stdin is not a terminal. Provide the value via a flag or environment variable, or answer it over the event-bus interview (celilo events reply).`,
    );
  }

  const stream = out();
  const stdin = process.stdin;
  let linesDrawn = 0;

  const clearFrame = () => {
    if (linesDrawn === 0) return;
    let seq = '\r';
    for (let i = 0; i < linesDrawn; i++) {
      seq += '\x1b[2K';
      if (i < linesDrawn - 1) seq += '\x1b[A';
    }
    seq += '\r';
    stream.write(seq);
    linesDrawn = 0;
  };

  const draw = (state: 'active' | 'done' | 'cancelled') => {
    clearFrame();
    const frame = render(state);
    stream.write(frame);
    linesDrawn = frame.split('\n').length - 1;
  };

  stdin.setRawMode(true);
  stdin.resume();
  stream.write('\x1b[?25l'); // hide cursor

  const restore = () => {
    stream.write('\x1b[?25h');
    stdin.setRawMode(false);
    stdin.pause();
  };

  try {
    draw('active');

    return await new Promise<'submit' | 'cancel'>((resolve, reject) => {
      const onData = (chunk: Buffer) => {
        // One chunk can carry several keystrokes; the first that ends the
        // prompt wins and the rest of the chunk is discarded, so a paste with a
        // newline in the middle submits rather than typing past it.
        for (const token of tokenize(chunk.toString('utf8'))) {
          let verdict: ReturnType<KeyHandler>;
          try {
            verdict = onKey(decodeKey(token));
          } catch (err) {
            stdin.off('data', onData);
            reject(err);
            return;
          }

          if (verdict !== 'continue') {
            stdin.off('data', onData);
            draw(verdict === 'submit' ? 'done' : 'cancelled');
            resolve(verdict);
            return;
          }
        }
        draw('active');
      };

      stdin.on('data', onData);
    });
  } finally {
    restore();
  }
}

/** `◆ message` / `◇ message` / `■ message` header line for a prompt frame. */
function header(state: 'active' | 'done' | 'cancelled', message: string): string {
  if (state === 'done') return `${colors.green}${SYMBOLS.done}${colors.reset}  ${message}\n`;
  if (state === 'cancelled') {
    return `${colors.red}${SYMBOLS.cancelled}${colors.reset}  ${message}\n`;
  }
  return `${colors.cyan}${SYMBOLS.active}${colors.reset}  ${message}\n`;
}

const bar = () => `${colors.dim}${SYMBOLS.bar}${colors.reset}`;

export interface TextOptions {
  message: string;
  defaultValue?: string;
  placeholder?: string;
  validate?: (value: string | undefined) => string | Error | undefined;
}

/**
 * Single-line text input with cursor movement, an inline placeholder, and
 * submit-time validation that re-prompts rather than returning a bad value.
 */
export async function text(options: TextOptions): Promise<string | Cancelled> {
  let value = '';
  let cursor = 0;
  let error: string | undefined;

  const effective = () => (value === '' ? (options.defaultValue ?? '') : value);

  const render = (state: 'active' | 'done' | 'cancelled'): string => {
    let frame = header(state, options.message);

    // Echo the answer on the finished frame so it survives in scrollback —
    // an operator scrolling back through a long deploy can see what they said.
    if (state === 'done') return `${frame}${bar()}  ${colors.dim}${value}${colors.reset}\n`;
    if (state === 'cancelled') return `${frame}${bar()}\n`;

    if (value === '' && options.placeholder) {
      frame += `${bar()}  ${colors.dim}${options.placeholder}${colors.reset}\n`;
    } else {
      // Render the caret as an inverted cell so it is visible with the
      // terminal cursor hidden.
      const before = value.slice(0, cursor);
      const at = value[cursor] ?? ' ';
      const after = value.slice(cursor + 1);
      const caret = renderCaret(at);
      frame += `${bar()}  ${before}${caret}${after}\n`;
    }

    frame += error ? `${colors.yellow}▲${colors.reset}  ${error}\n` : `${bar()}\n`;
    return frame;
  };

  const verdict = await runPrompt(options.message, render, (key) => {
    switch (key.name) {
      case 'ctrl-c':
      case 'escape':
        return 'cancel';
      case 'return': {
        const candidate = effective();
        const problem = options.validate?.(candidate);
        if (problem) {
          error = problem instanceof Error ? problem.message : problem;
          return 'continue';
        }
        value = candidate;
        return 'submit';
      }
      case 'backspace':
        if (cursor > 0) {
          value = value.slice(0, cursor - 1) + value.slice(cursor);
          cursor--;
        }
        error = undefined;
        return 'continue';
      case 'delete':
        value = value.slice(0, cursor) + value.slice(cursor + 1);
        error = undefined;
        return 'continue';
      case 'left':
        if (cursor > 0) cursor--;
        return 'continue';
      case 'right':
        if (cursor < value.length) cursor++;
        return 'continue';
      case 'home':
        cursor = 0;
        return 'continue';
      case 'end':
        cursor = value.length;
        return 'continue';
      default: {
        if (key.ctrl || key.sequence.length === 0) return 'continue';
        // Ignore unrecognised escape sequences and control characters.
        if (key.sequence.charCodeAt(0) < 0x20) return 'continue';
        value = value.slice(0, cursor) + key.sequence + value.slice(cursor);
        cursor += key.sequence.length;
        error = undefined;
        return 'continue';
      }
    }
  });

  return verdict === 'cancel' ? CANCEL : value;
}

/**
 * The character under the cursor, drawn as an inverted cell.
 *
 * The terminal's own cursor is hidden for the duration of a prompt (the redraw
 * moves it around), so the caret has to be painted. Reverse video rather than a
 * colour: it stays visible under `NO_COLOR` and on a monochrome terminal.
 */
function renderCaret(char: string): string {
  return `${colors.reset}\x1b[7m${char}\x1b[27m`;
}

export interface PasswordOptions {
  message: string;
  validate?: (value: string | undefined) => string | Error | undefined;
}

/** Masked text input. Identical to `text` except nothing is echoed. */
export async function password(options: PasswordOptions): Promise<string | Cancelled> {
  let value = '';
  let error: string | undefined;

  const render = (state: 'active' | 'done' | 'cancelled'): string => {
    let frame = header(state, options.message);
    if (state !== 'active') return `${frame}${bar()}\n`;
    frame += `${bar()}  ${colors.dim}${'•'.repeat(value.length)}${colors.reset}\n`;
    frame += error ? `${colors.yellow}▲${colors.reset}  ${error}\n` : `${bar()}\n`;
    return frame;
  };

  const verdict = await runPrompt(options.message, render, (key) => {
    switch (key.name) {
      case 'ctrl-c':
      case 'escape':
        return 'cancel';
      case 'return': {
        const problem = options.validate?.(value);
        if (problem) {
          error = problem instanceof Error ? problem.message : problem;
          return 'continue';
        }
        return 'submit';
      }
      case 'backspace':
        value = value.slice(0, -1);
        error = undefined;
        return 'continue';
      default: {
        if (key.ctrl || key.sequence.length === 0) return 'continue';
        if (key.sequence.charCodeAt(0) < 0x20) return 'continue';
        value += key.sequence;
        error = undefined;
        return 'continue';
      }
    }
  });

  return verdict === 'cancel' ? CANCEL : value;
}

export interface ConfirmOptions {
  message: string;
  initialValue?: boolean;
}

/** Yes/no. Arrow keys or left/right to switch, `y`/`n` to answer directly. */
export async function confirm(options: ConfirmOptions): Promise<boolean | Cancelled> {
  let value = options.initialValue ?? true;

  const render = (state: 'active' | 'done' | 'cancelled'): string => {
    const frame = header(state, options.message);
    if (state !== 'active') {
      return `${frame}${bar()}  ${colors.dim}${value ? 'Yes' : 'No'}${colors.reset}\n${bar()}\n`;
    }
    const mark = (on: boolean, text_: string) =>
      on
        ? `${colors.green}${SYMBOLS.selected}${colors.reset} ${text_}`
        : `${colors.dim}${SYMBOLS.unselected} ${text_}${colors.reset}`;
    return `${frame}${bar()}  ${mark(value, 'Yes')} / ${mark(!value, 'No')}\n${bar()}\n`;
  };

  const verdict = await runPrompt(options.message, render, (key) => {
    switch (key.name) {
      case 'ctrl-c':
      case 'escape':
        return 'cancel';
      case 'return':
        return 'submit';
      case 'left':
      case 'right':
      case 'up':
      case 'down':
      case 'tab':
        value = !value;
        return 'continue';
      case 'y':
      case 'Y':
        value = true;
        return 'submit';
      case 'n':
      case 'N':
        value = false;
        return 'submit';
      default:
        return 'continue';
    }
  });

  return verdict === 'cancel' ? CANCEL : value;
}

export interface PromptOption<T> {
  value: T;
  label?: string;
  hint?: string;
}

export interface SelectOptions<T> {
  message: string;
  options: Array<PromptOption<T>>;
  initialValue?: T;
}

/** Pick exactly one option. Up/down to move, Enter to choose. */
export async function select<T>(options: SelectOptions<T>): Promise<T | Cancelled> {
  if (options.options.length === 0) {
    throw new Error(`select("${options.message}") was given no options to choose from`);
  }

  const initial = options.options.findIndex((o) => o.value === options.initialValue);
  let index = initial >= 0 ? initial : 0;

  const render = (state: 'active' | 'done' | 'cancelled'): string => {
    const chosen = options.options[index];
    const frame = header(state, options.message);
    if (state !== 'active') {
      const label = chosen.label ?? String(chosen.value);
      return `${frame}${bar()}  ${colors.dim}${label}${colors.reset}\n${bar()}\n`;
    }

    let body = '';
    for (let i = 0; i < options.options.length; i++) {
      const option = options.options[i];
      const label = option.label ?? String(option.value);
      const hint = option.hint ? ` ${colors.dim}(${option.hint})${colors.reset}` : '';
      body +=
        i === index
          ? `${bar()}  ${colors.green}${SYMBOLS.selected}${colors.reset} ${label}${hint}\n`
          : `${bar()}  ${colors.dim}${SYMBOLS.unselected} ${label}${colors.reset}${hint}\n`;
    }
    return `${frame}${body}${bar()}\n`;
  };

  const verdict = await runPrompt(options.message, render, (key) => {
    switch (key.name) {
      case 'ctrl-c':
      case 'escape':
        return 'cancel';
      case 'return':
        return 'submit';
      case 'up':
        index = (index - 1 + options.options.length) % options.options.length;
        return 'continue';
      case 'down':
      case 'tab':
        index = (index + 1) % options.options.length;
        return 'continue';
      default:
        return 'continue';
    }
  });

  return verdict === 'cancel' ? CANCEL : options.options[index].value;
}

export interface MultiselectOptions<T> {
  message: string;
  options: Array<PromptOption<T>>;
  required?: boolean;
  initialValues?: T[];
}

/** Pick zero or more. Space toggles, `a` toggles all, Enter submits. */
export async function multiselect<T>(options: MultiselectOptions<T>): Promise<T[] | Cancelled> {
  if (options.options.length === 0) {
    throw new Error(`multiselect("${options.message}") was given no options to choose from`);
  }

  let index = 0;
  let error: string | undefined;
  const chosen = new Set<number>();
  for (const initial of options.initialValues ?? []) {
    const at = options.options.findIndex((o) => o.value === initial);
    if (at >= 0) chosen.add(at);
  }

  const render = (state: 'active' | 'done' | 'cancelled'): string => {
    const frame = header(state, options.message);
    if (state !== 'active') {
      const labels = [...chosen]
        .sort((a, b) => a - b)
        .map((i) => options.options[i].label ?? String(options.options[i].value));
      const summary = labels.length > 0 ? labels.join(', ') : 'none';
      return `${frame}${bar()}  ${colors.dim}${summary}${colors.reset}\n${bar()}\n`;
    }

    let body = '';
    for (let i = 0; i < options.options.length; i++) {
      const option = options.options[i];
      const label = option.label ?? String(option.value);
      const hint = option.hint ? ` ${colors.dim}(${option.hint})${colors.reset}` : '';
      const box = chosen.has(i)
        ? `${colors.green}${SYMBOLS.checked}${colors.reset}`
        : `${colors.dim}${SYMBOLS.unchecked}${colors.reset}`;
      const cursor = i === index ? '' : colors.dim;
      const end = i === index ? '' : colors.reset;
      body += `${bar()}  ${box} ${cursor}${label}${end}${hint}\n`;
    }
    body += error
      ? `${colors.yellow}▲${colors.reset}  ${error}\n`
      : `${bar()}  ${colors.dim}space to toggle, a for all, enter to submit${colors.reset}\n`;
    return `${frame}${body}`;
  };

  const verdict = await runPrompt(options.message, render, (key) => {
    switch (key.name) {
      case 'ctrl-c':
      case 'escape':
        return 'cancel';
      case 'return':
        if (options.required && chosen.size === 0) {
          error = 'Select at least one option';
          return 'continue';
        }
        return 'submit';
      case 'up':
        index = (index - 1 + options.options.length) % options.options.length;
        return 'continue';
      case 'down':
      case 'tab':
        index = (index + 1) % options.options.length;
        return 'continue';
      case ' ':
        if (chosen.has(index)) chosen.delete(index);
        else chosen.add(index);
        error = undefined;
        return 'continue';
      case 'a':
      case 'A':
        if (chosen.size === options.options.length) chosen.clear();
        else for (let i = 0; i < options.options.length; i++) chosen.add(i);
        error = undefined;
        return 'continue';
      default:
        return 'continue';
    }
  });

  if (verdict === 'cancel') return CANCEL;
  return [...chosen].sort((a, b) => a - b).map((i) => options.options[i].value);
}
