/**
 * Non-interactive terminal chrome: section headers, notes, and log lines.
 *
 * All of it goes to **stderr**, which is the substantive change from the
 * `@clack/prompts` originals (celilo#699). Diagnostics on stdout meant a
 * caller could not tell a result from a running commentary about producing it:
 * `src/test-utils/cli.ts` had to merge both streams to find an error message,
 * and `line.startsWith('<module-id> ')` over `celilo module list` silently
 * matched nothing because every line arrived behind a `│  ` prefix. Commands
 * write their result to stdout; everything here is stderr.
 *
 * The box-drawing prefix is gone with it. A log line is `<glyph> <message>`,
 * so a consumer that wants the message can take the line.
 */

import { getActiveDisplay } from './active-display';
import { colors } from './colors';

const out = () => process.stderr;

function emit(line: string): void {
  out().write(`${line}\n`);
}

/** Opening banner for a multi-step command. */
export function intro(title: string): void {
  emit(`\n${colors.cyan}${colors.bold}${title}${colors.reset}`);
}

/** Closing banner for a multi-step command. */
export function outro(message: string): void {
  emit(`${colors.green}${message}${colors.reset}\n`);
}

/** Abort banner, for a cancelled prompt or interrupted run. */
export function cancel(message: string): void {
  emit(`${colors.red}✖${colors.reset} ${message}`);
}

/**
 * A block of related lines under an optional title. Indented rather than
 * boxed — a box's side rails are what made copy-pasting output produce
 * something that no longer parsed.
 */
export function note(message: string, title?: string): void {
  if (title) emit(`${colors.bold}${title}${colors.reset}`);
  for (const line of message.split('\n')) {
    emit(`  ${line}`);
  }
}

/**
 * Log helpers. When a `ProgressDisplay` is active they route into it so the
 * two renderers don't fight over the cursor; otherwise they write a plain
 * glyph-prefixed line to stderr.
 */
/** Route `line` into the active display if there is one; otherwise write it. */
function routed(line: string, viaDisplay: (display: ActiveDisplay, line: string) => void): void {
  const display = getActiveDisplay();
  if (display) {
    viaDisplay(display, line);
    return;
  }
  emit(line);
}

type ActiveDisplay = NonNullable<ReturnType<typeof getActiveDisplay>>;

const asSubEvent = (display: ActiveDisplay, line: string) => display.subEvent(line);
const asInstantEvent = (display: ActiveDisplay, line: string) => display.instantEvent(line);

export const log = {
  success(message: string): void {
    routed(`${colors.green}✔${colors.reset} ${message}`, asSubEvent);
  },
  error(message: string): void {
    routed(`${colors.red}✗${colors.reset} ${message}`, asSubEvent);
  },
  warn(message: string): void {
    routed(`${colors.yellow}⚠${colors.reset} ${message}`, asSubEvent);
  },
  info(message: string): void {
    // instantEvent, not subEvent: info lines are standalone notices rather
    // than commentary nested under the running step.
    const display = getActiveDisplay();
    if (display) {
      asInstantEvent(display, message);
      return;
    }
    emit(`${colors.cyan}i${colors.reset} ${message}`);
  },
  message(message: string): void {
    routed(message, asSubEvent);
  },
  step(message: string): void {
    const display = getActiveDisplay();
    if (display) {
      asSubEvent(display, message);
      return;
    }
    emit(`${colors.cyan}▸${colors.reset} ${message}`);
  },
};
