/**
 * Namecheap Credential Validation Hook (validate_config)
 *
 * Validates username/password by logging into Namecheap.
 * Uses shared browser session with cookie persistence and email verification.
 */

import type { HookContext } from '../../../backend/src/hooks/types';
import { createAuthenticatedSession } from './namecheap-browser';

export default async function validateCredentials(
  context: HookContext,
): Promise<Record<string, unknown>> {
  const session = await createAuthenticatedSession(context);

  // Login succeeded — session is authenticated
  await session.close();
  return {};
}
