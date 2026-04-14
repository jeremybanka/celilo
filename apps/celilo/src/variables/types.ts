/**
 * Variable types and interfaces for template resolution
 */

/**
 * Variable reference parsed from template
 * Example: $self:container_ip -> { type: 'self', path: 'container_ip', raw: '$self:container_ip' }
 */
export interface VariableReference {
  type: 'self' | 'system' | 'system_secret' | 'secret' | 'capability';
  path: string;
  raw: string;
}

/**
 * Resolution context - provides data sources for variable resolution
 */
export interface ResolutionContext {
  moduleId: string;
  selfConfig: Record<string, string>;
  systemConfig: Record<string, string>;
  systemSecrets: Record<string, string>;
  secrets: Record<string, string>;
  capabilities: Record<string, Record<string, unknown>>;
}

/**
 * Variable resolution result
 */
export interface ResolveSuccess {
  success: true;
  value: string;
}

export interface ResolveError {
  success: false;
  variable: string;
  error: string;
}

export type ResolveResult = ResolveSuccess | ResolveError;

/**
 * Template resolution result
 */
export interface TemplateResolveSuccess {
  success: true;
  content: string;
}

export interface TemplateResolveError {
  success: false;
  errors: Array<{
    variable: string;
    error: string;
  }>;
}

export type TemplateResolveResult = TemplateResolveSuccess | TemplateResolveError;
