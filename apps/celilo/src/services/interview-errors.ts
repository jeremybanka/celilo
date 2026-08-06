/**
 * The one error type that means "this interview question could not be
 * answered". Its own module so `responder-probe` (no responder listening) and
 * `bus-interview` (a responder replied that it couldn't decide) can both throw
 * it without importing each other.
 *
 * Callers catch this to distinguish an *unanswered* question from an answered
 * one — the distinction `module update` conflated when it reported a breaking
 * update as "operator declined" that no operator had ever seen.
 */
export class InterviewUnansweredError extends Error {
  constructor(
    /** The interview event type that went unanswered, e.g. `interview.required.<scope>.<key>`. */
    readonly queryType: string,
    message: string,
  ) {
    super(message);
    this.name = 'InterviewUnansweredError';
  }
}
