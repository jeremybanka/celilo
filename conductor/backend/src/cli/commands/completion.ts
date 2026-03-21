/**
 * Completion Command
 * Generate shell completion scripts for bash/zsh
 */

import { generateBashCompletion, generateZshCompletion } from '../completion';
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
    const shell = args[0] || 'bash';

    if (shell === 'bash') {
      const script = generateBashCompletion();
      return {
        success: true,
        message: script,
      };
    }

    if (shell === 'zsh') {
      const script = generateZshCompletion();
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
  conductor completion zsh > /usr/local/share/zsh/site-functions/_conductor
  # OR for user install:
  conductor completion zsh >> ~/.zshrc
`,
    };
  } catch (error) {
    return {
      success: false,
      error: `Failed to generate completion script: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}
