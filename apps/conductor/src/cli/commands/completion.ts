/**
 * Completion Command
 * Generate shell completion scripts for bash/zsh
 */

import { COMMANDS } from '../command-registry';
import { generateBashCompletion } from '../completion';
import { generateRichZshCompletion } from '../generate-zsh-completion';
import { conductorIntro } from '../prompts';
import type { CommandResult } from '../types';

/**
 * Handle completion command
 *
 * @param args - Command arguments: [shell]
 * @param flags - Command flags
 */
export async function handleCompletion(
  args: string[],
  _flags: Record<string, boolean | string> = {},
): Promise<CommandResult> {
  try {
    const shell = args[0];

    if (!shell) {
      conductorIntro('Shell Completion');

      return {
        success: false,
        error: `Shell argument required.

Usage:
  conductor completion bash    Generate bash completion script
  conductor completion zsh     Generate zsh completion script

Install zsh completions:
  conductor completion zsh > ~/.zsh/completions/_conductor
  exec zsh
`,
      };
    }

    if (shell === 'bash') {
      const script = generateBashCompletion();
      return {
        success: true,
        message: script,
      };
    }

    if (shell === 'zsh') {
      const script = generateRichZshCompletion(COMMANDS);
      return {
        success: true,
        message: script,
      };
    }

    conductorIntro('Shell Completion');

    return {
      success: false,
      error: `Unknown shell: ${shell}

Supported shells:
  bash  Generate bash completion script
  zsh   Generate zsh completion script

Usage:
  # Bash
  conductor completion bash > /etc/bash_completion.d/conductor
  # OR for user install:
  conductor completion bash >> ~/.bashrc

  # Zsh
  conductor completion zsh > ~/.zsh/completions/_conductor
  # OR for user install:
  conductor completion zsh > /usr/local/share/zsh/site-functions/_conductor
`,
    };
  } catch (error) {
    return {
      success: false,
      error: `Failed to generate completion script: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}
