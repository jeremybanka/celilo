/**
 * Emit a progress signal that the e2e-run test runner displays.
 *
 * Usage in tests:
 *   import { progress } from '@celilo/e2e';
 *   progress('deploying caddy');
 *   progress.done('caddy deployed');
 *   progress.fail('caddy health check timed out');
 */
export function progress(message: string): void {
  console.log(`[progress] ${message}`);
}

progress.done = (message: string): void => {
  console.log(`[progress] ✔ ${message}`);
};

progress.fail = (message: string): void => {
  console.log(`[progress] ✗ ${message}`);
};
