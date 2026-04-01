import type { VariableReference } from './types';

/**
 * Regular expression to match variable references
 * Supports two syntaxes:
 * 1. ${type:path.to.value} - Explicit braces for concatenation (e.g., "${self:disk}G")
 * 2. $type:path.to.value - Simple syntax for standalone variables (e.g., "vmid = $self:vmid")
 *
 * Examples:
 * - $self:container_ip
 * - ${self:disk}G
 * - $capability:dns_registrar.primary_domain
 * - ${system:base_url}/api
 *
 * Path must start with letter or underscore, not digit
 */
const VARIABLE_PATTERN =
  /\$\{(self|system|system_secret|secret|capability):([a-zA-Z_][a-zA-Z0-9_.-]*)\}|\$(self|system|system_secret|secret|capability):([a-zA-Z_][a-zA-Z0-9_.-]*)/g;

/**
 * Parse template content to extract variable references
 *
 * Policy function (Rule 10.1) - parses only, no side effects
 *
 * @param content - Template content
 * @returns Array of variable references found in template
 */
export function parseVariables(content: string): VariableReference[] {
  const variables: VariableReference[] = [];
  const matches = content.matchAll(VARIABLE_PATTERN);

  for (const match of matches) {
    const [raw, bracedType, bracedPath, simpleType, simplePath] = match;

    // Check which syntax matched (braced vs simple)
    const type = bracedType || simpleType;
    const path = bracedPath || simplePath;

    if (type && path) {
      variables.push({
        type: type as VariableReference['type'],
        path,
        raw,
      });
    }
  }

  return variables;
}

/**
 * Check if a string contains any variable references
 *
 * @param content - String to check
 * @returns True if content contains variables
 */
export function hasVariables(content: string): boolean {
  // Create new regex without state to avoid issues with global flag
  // Matches both ${type:path} and $type:path
  const pattern = /\$\{?(self|system|system_secret|secret|capability):([a-zA-Z_][a-zA-Z0-9_.-]*)/;
  return pattern.test(content);
}

/**
 * Validate variable reference format
 *
 * @param variable - Variable string to validate
 * @returns True if format is valid
 */
export function isValidVariableFormat(variable: string): boolean {
  // Path must start with letter or underscore, not digit
  // Accepts both ${type:path} and $type:path
  const pattern =
    /^(?:\$\{(self|system|system_secret|secret|capability):[a-zA-Z_][a-zA-Z0-9_.-]*\}|\$(self|system|system_secret|secret|capability):[a-zA-Z_][a-zA-Z0-9_.-]*)$/;
  return pattern.test(variable);
}
