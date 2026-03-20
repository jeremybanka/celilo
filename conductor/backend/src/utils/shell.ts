/**
 * Shell escaping utilities for safe command execution.
 *
 * These utilities ensure paths and arguments with spaces, quotes, and special
 * characters are properly escaped when passed to shell commands via execSync.
 *
 * Why this is critical:
 * - macOS default directories contain spaces (e.g., "Application Support")
 * - Unquoted paths break shell commands mysteriously
 * - Security: prevents command injection from malicious paths
 */

/**
 * Escapes a single path or argument for safe shell usage.
 *
 * Handles:
 * - Spaces
 * - Single quotes (')
 * - Double quotes (")
 * - Special shell characters ($, `, !, etc.)
 *
 * Strategy:
 * - Wrap in single quotes (safest for most characters)
 * - Escape any single quotes inside by replacing ' with '\''
 *
 * @param path - Path or argument to escape
 * @returns Shell-escaped string safe for command execution
 *
 * @example
 * ```typescript
 * // Path with spaces
 * shellEscape('/Users/user/Application Support')
 * // Returns: '/Users/user/Application Support'
 *
 * // Path with single quote
 * shellEscape("/Users/user/Bob's Files")
 * // Returns: '/Users/user/Bob'\''s Files'
 *
 * // Use in execSync
 * execSync(`cd ${shellEscape(pluginPath)} && npm install`);
 * ```
 */
export function shellEscape(path: string): string {
  if (!path) {
    throw new Error('Cannot escape empty or null path');
  }

  // Single-quote escaping strategy:
  // 1. Wrap entire string in single quotes
  // 2. Any single quotes inside are escaped as: '\''
  //    - Close the quoted string with '
  //    - Add an escaped single quote \'
  //    - Open a new quoted string with '
  //
  // Example: Bob's -> 'Bob'\''s'
  const escaped = path.replace(/'/g, "'\\''");

  return `'${escaped}'`;
}

/**
 * Escapes an array of paths for shell usage.
 *
 * @param paths - Array of paths to escape
 * @returns Array of shell-escaped strings
 *
 * @example
 * ```typescript
 * const paths = ['/tmp/test', '/Users/user/My Files'];
 * const escaped = shellEscapeArray(paths);
 * // Returns: ["'/tmp/test'", "'/Users/user/My Files'"]
 *
 * // Use in command
 * execSync(`cp ${escaped.join(' ')} /dest/`);
 * ```
 */
export function shellEscapeArray(paths: string[]): string[] {
  return paths.map((p) => shellEscape(p));
}

/**
 * Checks if a path contains characters that require escaping.
 *
 * This is primarily for logging/debugging - you should ALWAYS escape paths
 * regardless of this check for security and reliability.
 *
 * @param path - Path to check
 * @returns True if path contains special characters
 *
 * @example
 * ```typescript
 * needsEscaping('/tmp/test')              // false
 * needsEscaping('/tmp/test plugin')       // true (space)
 * needsEscaping('/tmp/Bob\'s Files')      // true (quote)
 * needsEscaping('/tmp/test$var')          // true (special char)
 * ```
 */
export function needsEscaping(path: string): boolean {
  // Characters that require escaping in shell:
  // - Spaces
  // - Quotes (single and double)
  // - Shell special characters: $ ` ! & | ; < > ( ) [ ] { } * ? ~ #
  // - Backslash
  const specialChars = /[ '"$`!&|;<>()[\]{}*?~#\\]/;

  return specialChars.test(path);
}

/**
 * Validates a path before escaping (throws on clearly invalid inputs).
 *
 * Note: This does NOT validate that the path exists or is accessible,
 * only that it's not obviously malicious or invalid.
 *
 * @param path - Path to validate
 * @throws {Error} If path is clearly invalid or suspicious
 *
 * @example
 * ```typescript
 * validatePath('/tmp/test')           // OK
 * validatePath('')                    // throws: empty path
 * validatePath('../../../etc/passwd') // OK (relative paths allowed)
 * ```
 */
export function validatePath(path: string): void {
  if (!path || path.trim().length === 0) {
    throw new Error('Path cannot be empty or whitespace-only');
  }

  // Check for null bytes (security risk)
  if (path.includes('\0')) {
    throw new Error('Path cannot contain null bytes');
  }

  // Check for extremely long paths (likely an error)
  if (path.length > 4096) {
    throw new Error('Path exceeds maximum length (4096 characters)');
  }
}

/**
 * Safe shell escape with validation.
 *
 * Convenience function that validates then escapes a path.
 *
 * @param path - Path to validate and escape
 * @returns Shell-escaped string
 * @throws {Error} If path is invalid
 *
 * @example
 * ```typescript
 * safeShellEscape('/tmp/My Files')  // Returns: '/tmp/My Files'
 * safeShellEscape('')               // Throws: Path cannot be empty
 * ```
 */
export function safeShellEscape(path: string): string {
  validatePath(path);
  return shellEscape(path);
}
