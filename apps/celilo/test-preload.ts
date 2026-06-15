// Test preload: quiet celilo's chatty console output so test logs (CI and local)
// stay signal-only. celilo logs through console.{log,info,debug} across ~48
// source files; during tests that floods the output and buries real failures.
//
// We silence log/info/debug only. console.warn and console.error are left intact
// so genuine problems still surface, and bun's own pass/fail reporting is
// unaffected. Set CELILO_TEST_VERBOSE=1 to restore full output when debugging a
// specific test.
if (!process.env.CELILO_TEST_VERBOSE) {
  const noop = (..._args: unknown[]): void => {};
  console.log = noop;
  console.info = noop;
  console.debug = noop;
}
