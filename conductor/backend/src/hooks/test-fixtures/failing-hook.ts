/**
 * Test fixture: hook script that throws an error
 */
export default async function failingHook() {
  throw new Error('Hook execution failed: simulated error');
}
