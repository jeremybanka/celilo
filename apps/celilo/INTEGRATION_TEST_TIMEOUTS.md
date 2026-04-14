# Integration Test Timeout Protection

## Overview

The integration test suite includes timeout protection to prevent hanging tests from blocking the entire test run. Each command has a configurable timeout, and if a command exceeds this timeout, it is automatically killed and marked as failed.

## Configuration

**Default timeout**: 60 seconds (`DEFAULT_COMMAND_TIMEOUT` constant)

This timeout applies to all test commands unless explicitly overridden.

## How It Works

1. Each `runCommand()` call automatically enforces the timeout
2. When a command exceeds the timeout:
   - The command is killed (SIGTERM)
   - Test is marked as FAILED with "TIMEOUT" indicator
   - Error message shows the timeout duration
   - **Tests continue running** - the hang doesn't block subsequent tests

## Example Output

```
✗ FAIL (TIMEOUT): bun run src/cli/index.ts module generate caddy
  Command exceeded timeout of 60000ms
  This test was killed to prevent hanging the entire suite
```

## Custom Timeouts

For commands that legitimately need more time (e.g., complex builds), you can override the timeout:

```typescript
// Use default 60s timeout
runCommand(`${CLI} module generate homebridge`);

// Custom 5-minute timeout for complex build
runCommand(`${CLI} module build complex-module`, true, 300000);
```

## Benefits

1. **Faster feedback** - Know immediately which test is problematic
2. **Continued execution** - Don't lose results from tests that would have passed
3. **Developer productivity** - No more waiting for hung tests or killing the entire suite
4. **Clear diagnostics** - Timeout errors are clearly marked and explained

## Adjusting Timeouts

If you find commands regularly timing out, you can:

1. **Global adjustment**: Change `DEFAULT_COMMAND_TIMEOUT` constant
2. **Per-command override**: Pass custom timeout to `runCommand()`
3. **Investigate performance**: Commands shouldn't take 60+ seconds in normal operation

## Debugging Timeout Failures

When a test times out:

1. Run the command manually: `bun run src/cli/index.ts <command>`
2. Check if it hangs interactively or completes
3. Look for:
   - Infinite loops
   - Waiting for user input (use `--auto-generate-secrets`, etc.)
   - Deadlocks in async code
   - Network requests without timeouts
   - File system operations on missing paths

## Related

- See `test-integration.ts` for implementation
- Timeout handling uses Node.js `execSync` timeout option
- Timeout errors have error code `ETIMEDOUT`
