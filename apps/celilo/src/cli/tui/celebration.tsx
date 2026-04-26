import { Box, Text } from 'ink';

/**
 * Reused across the empty/READY states of pane 2 (Categories), pane
 * 3 (Findings), and pane 4 (Detail) when the audit returns zero
 * findings. Replaces the drab "(no findings)" placeholder with
 * something that actually feels like a win.
 *
 * `compact` strips the body and renders only the headline — used in
 * the smaller Categories/Findings panes where vertical space is at a
 * premium.
 */
export function InboxZeroCelebration({ compact = false }: { compact?: boolean }) {
  return (
    <Box flexDirection="column">
      <Text color="green" bold>
        🎉 Everything is up-to-date!
      </Text>
      {!compact && (
        <Box marginTop={1} flexDirection="column">
          <Text>No drift detected across any of the audit categories.</Text>
          <Box marginTop={1}>
            <Text dimColor>Press R to re-run the audit, or q to quit.</Text>
          </Box>
        </Box>
      )}
    </Box>
  );
}
