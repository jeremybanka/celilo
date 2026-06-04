/**
 * Bus-mediated deploy interview. Replaces the terminal-only prompt
 * sites in `config-interview.ts` with `<bus-event-emit>` → wait for
 * a responder's reply. Responders include the terminal (when stdin
 * is a TTY), the `cele2e events respond` CLI, the Claude
 * `celilo-config-responder` subagent, etc.
 *
 * No timeouts: the deploy waits indefinitely for a responder. If
 * nothing answers, the operator sees the unanswered query via
 * `celilo events list-pending` and fixes the responder setup.
 *
 * See `infra/design/INTERACTIVE_DEPLOYS_VIA_BUS.md`.
 */

import { type Bus, defineEvents, openBus } from '@celilo/event-bus';
import { getEventBusPath } from '../config/paths';
import { ensureResponderForInterview } from './responder-probe';

const NO_SCHEMAS = defineEvents({});

export const EVENT_TYPES = {
  configRequired: (module: string, key: string) => `config.required.${module}.${key}`,
  secretRequired: (module: string, key: string) => `secret.required.${module}.${key}`,
  ensureRequired: (provider: string, ensureId: string) => `ensure.required.${provider}.${ensureId}`,
  aspectRequired: (module: string, role: string) => `aspect.required.${module}.${role}`,
} as const;

/**
 * Payload for `aspect.required.<module>.<role>`. Emitted when a deploy is
 * about to fan out a module's `base_module_aspect` but the operator has not
 * granted consent (no approval recorded, or the approved scope diverged). The
 * deploy WAITS for a responder to approve/deny instead of silently skipping —
 * see ISS-0027. The reply (`AspectConsentReply`) carries only the decision; the
 * deploy process records the approval (it holds module/version/scope), exactly
 * as `module import --accept-aspects` would.
 *
 * The scope (`ansible_role`, `zones`, `triggers`) is included so the responder
 * can show the operator what running the aspect means — informed consent,
 * mirroring the interactive import prompt.
 */
export interface AspectRequiredPayload {
  module: string;
  /** The aspect's `ansible_role` — doubles as the role segment of the type. */
  role: string;
  zones: string[];
  triggers: string[];
  /** The trigger currently firing (e.g. `on_install`). */
  trigger: string;
  /**
   * Why consent is needed: `no_approval` (never approved) or `scope_changed`
   * (approved before, but `applicable_zones`/`triggers` diverged → re-consent).
   */
  reason: 'no_approval' | 'scope_changed';
  description?: string;
}

export interface AspectConsentReply {
  consented: boolean;
}

/**
 * Payload for `config.required.<module>.<key>`. The deploy emits this
 * when a non-secret variable is missing AND has no default to fall
 * back on (defaults are applied at variable-resolution time before
 * the missing-config check fires, so by the time we get here, no
 * default exists).
 */
export interface ConfigRequiredPayload {
  module: string;
  key: string;
  type: 'string' | 'integer' | 'number' | 'boolean' | 'array' | 'object';
  required: boolean;
  description?: string;
  pattern?: string;
  options?: Array<{ value: string; label: string; hint?: string }>;
  /**
   * Set on re-emits after a previous reply failed validation. The
   * responder sees the prior error message and presumably does
   * better the next round.
   */
  previousError?: string;
  /** 1-indexed attempt counter. Bounds prevent infinite re-emit loops. */
  attempt?: number;
}

export interface ConfigReply {
  value: unknown;
}

/**
 * Payload for `secret.required.<module>.<key>`. The reply NEVER
 * carries the secret value — the responder calls
 * `celilo module secret set <module> <key> <value>` out-of-band (or
 * uses the in-process equivalent) to write the value into the
 * encrypted store, then replies with `{ acknowledged: true }`.
 *
 * Only fires for secrets WITHOUT a `generate:` block in the manifest
 * (auto-generated secrets bypass the interview entirely).
 *
 * `style` extends the design's payload so the responder knows whether
 * to single-prompt, double-confirm, or treat empty as auto-generate.
 * `generate` carries the format/length the responder needs for the
 * `generated_optional` fallback when the user submits an empty value.
 */
export interface SecretRequiredPayload {
  module: string;
  key: string;
  /**
   * `string-map` = Record<string, string>; the responder runs an
   * add-loop and serializes to JSON before storing, so the operator
   * never types braces or commas. See terminal-responder.ts for the UX.
   */
  type: 'string' | 'integer' | 'number' | 'string-map';
  required: boolean;
  description?: string;
  style?: 'user_provided' | 'user_password' | 'generated_optional';
  generate?: { format: string; length: number };
  /**
   * For `type: string-map` only — labels shown in the add-loop prompt.
   * Defaults to 'key' / 'value' when absent. namecheap uses
   * 'Domain' / 'Password'.
   */
  key_label?: string;
  value_label?: string;
  /**
   * For `type: string-map` only — optional regex applied to each
   * entered key/value. Mismatches are rejected at input time and the
   * prompt re-fires. Pair with the `_message` variants for a
   * plain-English explanation when the operator hits one.
   */
  key_pattern?: string;
  key_pattern_message?: string;
  value_pattern?: string;
  value_pattern_message?: string;
}

export interface SecretAck {
  acknowledged: true;
}

/**
 * Payload for `ensure.required.<provider>.<ensureId>`. One event per
 * ensure (with all `inputs[]` in the payload), since the ensure is
 * conceptually a single interview — the inputs relate to each other
 * via the consumer's recipe.
 */
export interface EnsureRequiredPayload {
  consumer: string;
  provider: string;
  ensureId: string;
  triggerValue: string;
  description?: string;
  /**
   * Only inputs that genuinely need user input are sent. The deploy
   * applies `append_to_array` inputs deterministically before/after
   * the bus interview (the value being appended is the trigger value
   * — known up-front — so no responder is needed).
   */
  inputs: Array<{
    target: string;
    kind: 'set_in_object';
    prompt: string;
    hint?: string;
    type: string;
    /**
     * Rendered key inside the object/secret the user-provided value
     * will be stored under. The deploy renders this from `input.key`
     * plus the trigger value before emitting, so the responder doesn't
     * need template-rendering knowledge.
     */
    objectKey: string;
  }>;
}

export interface EnsureReply {
  values: Record<string, unknown>;
  /**
   * Set when one or more `inputs[]` had `target: 'secret.*'` and the
   * responder set them out-of-band rather than including the value
   * in the reply payload.
   */
  acknowledged?: true;
}

/**
 * Emit a query event on the bus and wait for a responder to reply.
 *
 * No timeout — the deploy hangs until someone answers. The terminal-
 * responder (when running on a TTY) is one of the responders; other
 * responders include `celilo events respond` from another shell, the
 * `celilo-config-responder` Claude subagent, and an autoresponder
 * daemon (when one exists).
 *
 * `ownerBus` is the long-lived Bus instance the caller may already be
 * holding (e.g. for a TerminalResponder). When passed, the function
 * uses it; otherwise it opens + closes a short-lived bus per call.
 */
export async function busInterview<TReply>(
  type: string,
  payload: object,
  ownerBus?: Bus,
): Promise<TReply> {
  const ownsBus = !ownerBus;
  const bus: Bus = ownerBus ?? openBus({ dbPath: getEventBusPath(), events: NO_SCHEMAS });
  try {
    const replies = await bus.query(type as never, payload as never, {
      timeoutMs: 0, // wait forever — race semantics, no timeout
      pollIntervalMs: 250,
      expect: 'first',
    });
    if (replies.length === 0) {
      throw new Error(`bus-interview: ${type} returned no reply`);
    }
    return replies[0].payload as unknown as TReply;
  } finally {
    if (ownsBus) bus.close();
  }
}

/**
 * `busInterview` with a fail-fast guard for headless deploys (ISS-0025).
 *
 * Same contract as `busInterview`, but first calls
 * `ensureResponderForInterview` — so a non-TTY deploy with no responder
 * listening throws an actionable error instead of waiting forever. This is the
 * variant deploy-time interview sites (config / secret / ensure / aspect) use;
 * raw `busInterview` stays for callers that guarantee a responder (tests,
 * internal probes). The guard runs per prompt, so it also catches a responder
 * that dies mid-deploy, and it never fires for auto-derived / auto-generated
 * values (those never reach an interview query).
 */
export async function busInterviewGuarded<TReply>(
  type: string,
  payload: object,
  ownerBus?: Bus,
): Promise<TReply> {
  await ensureResponderForInterview(type);
  return busInterview<TReply>(type, payload, ownerBus);
}
