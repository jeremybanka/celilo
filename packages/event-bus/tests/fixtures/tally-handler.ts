/**
 * Appends one line per execution to $TALLY_FILE, then acks by exiting 0.
 * Used by dispatcher-exclusion.test.ts to count how many times a single
 * delivery actually ran — the file is the only witness that survives the
 * dispatchers racing each other.
 */
import { appendFileSync } from 'node:fs';

const tally = process.env.TALLY_FILE;
if (!tally) {
  console.error('TALLY_FILE not set');
  process.exit(1);
}
appendFileSync(tally, `${process.env.EVENT_ID}/${process.env.SUBSCRIBER_ID}\n`);
