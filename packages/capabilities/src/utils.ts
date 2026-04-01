/**
 * @conductor/capabilities - Utilities
 *
 * Shell escaping and other utilities available to module scripts.
 */

/**
 * Escapes a path or argument for safe shell usage.
 * Wraps in single quotes, escapes internal single quotes.
 */
export function shellEscape(path: string): string {
  if (!path) {
    throw new Error('Cannot escape empty or null path');
  }
  const escaped = path.replace(/'/g, "'\\''");
  return `'${escaped}'`;
}

/**
 * Escapes an array of paths for shell usage.
 */
export function shellEscapeArray(paths: string[]): string[] {
  return paths.map((p) => shellEscape(p));
}
