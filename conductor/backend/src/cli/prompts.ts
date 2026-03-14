/**
 * Prompt Utilities
 * Beautiful interactive prompts using @clack/prompts
 */

import * as p from '@clack/prompts';
import pc from 'picocolors';

/**
 * Interactive prompt wrapper with conductor branding
 */
export async function conductorIntro(title: string): Promise<void> {
	console.clear();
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
	validate?: (value: string) => string | void;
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
 * Prompt for password/secret input
 */
export async function promptPassword(options: {
	message: string;
	validate?: (value: string) => string | void;
}): Promise<string> {
	const result = await p.password({
		message: options.message,
		validate: options.validate,
	});

	if (p.isCancel(result)) {
		p.cancel('Operation cancelled');
		process.exit(0);
	}

	return result as string;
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
 * Prompt for selection from list
 */
export async function promptSelect<T extends string>(options: {
	message: string;
	options: Array<{ value: T; label: string; hint?: string }>;
}): Promise<T> {
	const result = await p.select({
		message: options.message,
		options: options.options,
	});

	if (p.isCancel(result)) {
		p.cancel('Operation cancelled');
		process.exit(0);
	}

	return result as T;
}

/**
 * Show multi-select menu
 */
export async function promptMultiSelect<T extends string>(options: {
	message: string;
	options: Array<{ value: T; label: string; hint?: string }>;
	required?: boolean;
}): Promise<T[]> {
	const result = await p.multiselect({
		message: options.message,
		options: options.options,
		required: options.required,
	});

	if (p.isCancel(result)) {
		p.cancel('Operation cancelled');
		process.exit(0);
	}

	return result as T[];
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
