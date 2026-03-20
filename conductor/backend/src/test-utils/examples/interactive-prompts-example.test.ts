/**
 * Interactive Prompts Examples
 *
 * This file demonstrates how to use the interactive prompt API for testing
 * CLI commands that require user input.
 *
 * Note: These examples are illustrative and skipped. The conductor CLI has
 * interactive prompts (e.g., `conductor system init`), but these specific test
 * scenarios don't match actual CLI commands yet.
 */

import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { CLIContext } from '../cli-context';

describe.skip('Interactive Prompts Examples (Illustrative)', () => {
  let cli: CLIContext;

  beforeEach(async () => {
    cli = await CLIContext.create('src/cli/index.ts');
  });

  afterEach(async () => {
    await cli.dispose();
  });

  test('Example: Responding to a single prompt', async () => {
    // Imagine a command that asks "Enter hostname: "

    // Start the command (it will block waiting for input)
    const commandPromise = cli.run('plugin configure homebridge');

    // Wait for the prompt and respond
    await cli.on(/Enter hostname:/).respond('iot.local\n');

    // Wait for command to complete
    const result = await commandPromise;
    expect(result.exitCode).toBe(0);
  });

  test('Example: Responding to multiple prompts', async () => {
    // Imagine a wizard-style command with multiple prompts

    const commandPromise = cli.run('system init --interactive');

    // Respond to each prompt in sequence
    await cli.on(/Enter primary domain:/).respond('example.com\n');
    await cli.on(/Enter admin email:/).respond('admin@example.com\n');
    await cli.on(/Confirm settings/).respond('yes\n');

    const result = await commandPromise;
    expect(result.exitCode).toBe(0);
  });

  test('Example: Conditional responses based on output', async () => {
    // Start command
    const commandPromise = cli.run('plugin deploy homebridge');

    // Wait for output to appear
    await cli.expectOutput(/Ready to deploy/);

    // Check if warning appears
    await cli
      .expectOutput(/WARNING/, { timeout: 1000 })
      .then(async () => {
        // Warning appeared, respond 'yes' to confirm
        await cli.sendKeys('yes\n');
      })
      .catch(() => {
        // No warning, just proceed
        cli.sendKeys('y\n');
      });

    const result = await commandPromise;
    expect(result.exitCode).toBe(0);
  });

  test('Example: Testing error handling in prompts', async () => {
    // Test that command validates input

    const commandPromise = cli.run('machine add');

    // Provide invalid hostname first
    await cli.on(/Enter hostname:/).respond('invalid hostname!\n');

    // Should show error message
    await cli.expectOutput(/Invalid hostname format/);

    // Provide valid hostname
    await cli.on(/Enter hostname:/).respond('valid-hostname\n');

    const result = await commandPromise;
    expect(result.exitCode).toBe(0);
  });

  test('Example: Timeout waiting for prompt', async () => {
    // Test that we handle unexpected command behavior

    const commandPromise = cli.run('some-command');

    // If prompt never appears, timeout should occur
    await expect(cli.expectOutput(/Prompt that never appears/, { timeout: 1000 })).rejects.toThrow(
      /Timeout waiting for pattern/,
    );

    // Command might still be running, so wait for it
    await commandPromise;
  });

  test('Example: Using ResponseBuilder for cleaner syntax', async () => {
    // The ResponseBuilder provides a fluent API

    const commandPromise = cli.run('plugin add homebridge --interactive');

    // Clean, readable syntax for prompt/response pairs
    await cli.on(/Enter bridge name:/).respond('Home Bridge\n');
    await cli.on(/Enter bridge PIN:/).respond('031-45-154\n');
    await cli.on(/Enter bridge port:/).respond('51826\n');

    const result = await commandPromise;
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('Plugin added successfully');
  });

  test('Example: Complex interactive wizard', async () => {
    // Demonstrate handling a complex multi-step wizard

    const commandPromise = cli.run('system setup wizard');

    // Step 1: Network configuration
    await cli.expectOutput(/=== Network Configuration ===/);
    await cli.on(/Enter subnet/).respond('192.168.0.0/24\n');
    await cli.on(/Enter gateway/).respond('192.168.0.1\n');

    // Step 2: DNS configuration
    await cli.expectOutput(/=== DNS Configuration ===/);
    await cli.on(/Primary DNS/).respond('8.8.8.8\n');
    await cli.on(/Secondary DNS/).respond('1.1.1.1\n');

    // Step 3: Confirmation
    await cli.expectOutput(/=== Review Settings ===/);
    await cli.expectOutput(/Network: 192.168.0.0\/24/);
    await cli.on(/Confirm/).respond('yes\n');

    const result = await commandPromise;
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('Setup complete');
  });

  test('Example: Interactive mode with verbose logging', async () => {
    // Enable verbose mode to see all I/O
    cli.setVerbose(true);

    const commandPromise = cli.run('debug interactive-test');

    // With verbose mode, all prompts and responses are logged
    await cli.on(/Enter value:/).respond('test\n');

    const result = await commandPromise;
    expect(result.exitCode).toBe(0);
  });
});

/**
 * Current Status: Phase 4 Complete
 *
 * The interactive prompt API is fully implemented and tested:
 * - ✅ outputBuffer populated with all CLI output
 * - ✅ expectOutput() waits for patterns to appear
 * - ✅ sendKeys() sends input to process stdin
 * - ✅ ResponseBuilder provides fluent .on().respond() API
 * - ✅ All unit tests passing (133 tests)
 *
 * The API is ready to use for testing interactive commands. The conductor CLI
 * has interactive commands (e.g., `conductor system init`, `conductor plugin generate`
 * with missing config), but these specific examples are illustrative test scenarios.
 */
