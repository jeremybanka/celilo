/**
 * Prompt Utilities
 * Beautiful interactive prompts using @clack/prompts
 */

import * as p from '@clack/prompts';

/**
 * Interactive prompt wrapper with conductor branding
 */
export async function conductorIntro(title: string): Promise<void> {
  p.intro(title);
}

export async function conductorOutro(message: string): Promise<void> {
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
  success: (message: string) => p.log.success(message),
  error: (message: string) => p.log.error(message),
  warn: (message: string) => p.log.warn(message),
  info: (message: string) => p.log.info(message),
  message: (message: string) => p.log.message(message),
};
