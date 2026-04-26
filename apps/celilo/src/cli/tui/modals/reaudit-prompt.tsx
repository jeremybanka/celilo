import { Box, Text } from 'ink';
import type { Theme } from '../theme';

interface Props {
  theme: Theme;
}

/**
 * Confirmation prompt shown after a remediation command exits 0.
 * The TUI's input handler watches for Y/Enter (yes) and n/Esc (no);
 * this component is purely presentational.
 */
export function ReauditPromptModal({ theme }: Props) {
  return (
    <Box
      borderStyle="round"
      borderColor="cyan"
      backgroundColor={theme.dialogBg}
      flexDirection="column"
      paddingX={2}
      paddingY={1}
      width={60}
    >
      <Text color={theme.dialogFg} bold>
        Audit may be stale
      </Text>
      <Box marginTop={1}>
        <Text color={theme.dialogFg}>Re-run audit now?</Text>
      </Box>
      <Box marginTop={1}>
        <Text color={theme.dialogFg}>Yes: Y/Enter · No: n/Esc</Text>
      </Box>
    </Box>
  );
}
