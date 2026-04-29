/**
 * Prompt Utilities
 * Beautiful interactive prompts using @clack/prompts
 */

import type { ProgressDisplay } from '@celilo/cli-display';
import * as p from '@clack/prompts';

let activeDisplay: ProgressDisplay | null = null;

/**
 * When set, log.* calls route through the ProgressDisplay instead of @clack/prompts.
 * Callers (e.g. module deploy) set this for the duration of a long-running operation
 * so all the sub-services they call emit through one coherent display.
 */
export function setActiveDisplay(display: ProgressDisplay | null): void {
  activeDisplay = display;
}

export function getActiveDisplay(): ProgressDisplay | null {
  return activeDisplay;
}

/**
 * Interactive prompt wrapper with celilo branding
 */
export async function celiloIntro(title: string): Promise<void> {
  p.intro(title);
}

export async function celiloOutro(message: string): Promise<void> {
  p.outro(message);
}

/**
 * Prompt for text input with validation and help text
 *
 * Displays:
 * - Question/prompt message
 * - Input field with placeholder
 * - Help text below (muted) - like @clack/prompts screenshot
 * - Validation errors inline
 */
export async function promptText(options: {
  message: string;
  defaultValue?: string;
  placeholder?: string;
  validate?: (value: string | undefined) => string | Error | undefined;
}): Promise<string> {
  const result = await p.text({
    message: options.message,
    defaultValue: options.defaultValue,
    placeholder: options.placeholder,
    validate: options.validate,
  });

  if (p.isCancel(result)) {
    p.cancel('Operation cancelled');
    process.exit(0);
  }

  return result as string;
}

/**
 * Prompt for password/secret input with confirmation.
 * Asks the user to enter the value twice and verifies they match.
 */
export async function promptPassword(options: {
  message: string;
  validate?: (value: string | undefined) => string | Error | undefined;
}): Promise<string> {
  while (true) {
    const result = await p.password({
      message: options.message,
      validate: options.validate,
    });

    if (p.isCancel(result)) {
      p.cancel('Operation cancelled');
      process.exit(0);
    }

    const confirm = await p.password({
      message: `Confirm ${options.message}`,
    });

    if (p.isCancel(confirm)) {
      p.cancel('Operation cancelled');
      process.exit(0);
    }

    if (result === confirm) {
      return result as string;
    }

    p.log.warning('Passwords do not match. Please try again.');
  }
}

/**
 * Prompt for confirmation
 */
export async function promptConfirm(options: {
  message: string;
  initialValue?: boolean;
}): Promise<boolean> {
  const result = await p.confirm({
    message: options.message,
    initialValue: options.initialValue,
  });

  if (p.isCancel(result)) {
    p.cancel('Operation cancelled');
    process.exit(0);
  }

  return result as boolean;
}

/**
 * Show note/information box
 */
export function showNote(message: string, title?: string): void {
  p.note(message, title);
}

/**
 * Show log messages
 */
export const log = {
  success: (message: string) => {
    if (activeDisplay) return activeDisplay.subEvent(`\x1b[32m✓\x1b[0m ${message}`);
    p.log.success(message);
  },
  error: (message: string) => {
    if (activeDisplay) return activeDisplay.subEvent(`\x1b[31m✗\x1b[0m ${message}`);
    p.log.error(message);
  },
  warn: (message: string) => {
    if (activeDisplay) return activeDisplay.subEvent(`\x1b[33m⚠\x1b[0m ${message}`);
    p.log.warn(message);
  },
  info: (message: string) => {
    if (activeDisplay) return activeDisplay.instantEvent(message);
    p.log.info(message);
  },
  message: (message: string) => {
    if (activeDisplay) return activeDisplay.subEvent(message);
    p.log.message(message);
  },
};
