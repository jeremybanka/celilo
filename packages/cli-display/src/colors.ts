/**
 * ANSI colour constants, gated on whether the destination can render them.
 *
 * These used to be unconditional escape sequences, which meant every consumer
 * emitted colour into pipes, files and protocol-mode streams as well as
 * terminals. Callers then had to strip it back out downstream — see celilo#698,
 * where the documented way to read `celilo events tail` was to pipe it through
 * `sed 's/\x1b\[[0-9;]*m//g'` first.
 *
 * Resolution order (first match wins):
 *   1. `NO_COLOR` set to anything non-empty  → off   (https://no-color.org)
 *   2. `FORCE_COLOR` set to anything but `0` → on
 *   3. stderr is a TTY                       → on
 *
 * stderr, not stdout, is the reference stream: interactive chrome (prompts,
 * progress, diagnostics) goes to stderr so that stdout stays a clean data
 * channel. `celilo module list --json > out.json` on a terminal should still
 * render its progress in colour, and `celilo … | jq` should still colour the
 * prompt the operator is answering.
 */

/**
 * Whether ANSI colour should be emitted. Evaluated per call rather than cached
 * so a test (or a caller that reassigns a stream) sees the current state.
 */
export function colorEnabled(): boolean {
  const noColor = process.env.NO_COLOR;
  if (noColor !== undefined && noColor !== '') return false;

  const forceColor = process.env.FORCE_COLOR;
  if (forceColor !== undefined && forceColor !== '' && forceColor !== '0') return true;

  return Boolean(process.stderr.isTTY);
}

/** Wrap `text` in `code` when colour is enabled, otherwise return it untouched. */
export function paint(code: string, text: string): string {
  return colorEnabled() ? `${code}${text}\x1b[0m` : text;
}

const seq = (code: string) => (colorEnabled() ? code : '');

/*
 * Exported as getters so the gate is consulted at use-time. They were plain
 * string constants, and every existing `${dim}…${reset}` interpolation keeps
 * working unchanged — it just interpolates '' when colour is off.
 */
export const colors = {
  get bold() {
    return seq('\x1b[1m');
  },
  get dim() {
    return seq('\x1b[2m');
  },
  get green() {
    return seq('\x1b[32m');
  },
  get red() {
    return seq('\x1b[31m');
  },
  get yellow() {
    return seq('\x1b[33m');
  },
  get cyan() {
    return seq('\x1b[36m');
  },
  get reset() {
    return seq('\x1b[0m');
  },
};

/*
 * Cursor control is NOT gated on colour: `NO_COLOR` asks for no colour, not for
 * a non-interactive renderer, and the redraw logic breaks if these vanish
 * mid-frame. Callers that must not emit them check `isInteractive()` instead.
 */
export const CLEAR_LINE = '\x1b[2K\r';
export const MOVE_UP = '\x1b[A';
