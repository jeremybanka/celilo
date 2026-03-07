/**
 * Environment Configuration
 *
 * Validates and exports typed environment variables using Zod.
 * Fails fast on startup if required environment variables are missing or invalid.
 */

import { z } from 'zod';

/**
 * Environment variable schema
 */
const envSchema = z.object({
  // Database configuration
  CONDUCTOR_DB_PATH: z.string().default('./conductor.db'),

  // Security
  CONDUCTOR_MASTER_KEY_PATH: z.string().default('./master.key'),

  // Data directory
  CONDUCTOR_DATA_DIR: z.string().default('./data'),

  // Environment
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),

  // Optional: Server port (for future API server)
  PORT: z.string().regex(/^\d+$/).transform(Number).default('3000'),
});

/**
 * Validated environment variables
 *
 * This will throw a detailed error on startup if validation fails,
 * preventing the app from running with invalid configuration.
 */
export const env = envSchema.parse(process.env);

/**
 * Type-safe environment variable access
 */
export type Env = z.infer<typeof envSchema>;
