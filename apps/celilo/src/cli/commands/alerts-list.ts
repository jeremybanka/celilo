/**
 * `celilo alerts list` — what is currently wrong, and what is already accounted for.
 *
 * Thin adapter (Rule 10.5): read, delegate, format, return. The ordering,
 * wording, and the "explained by something upstream" column all live in
 * services/alerting/format.ts where they are unit-tested.
 */

import { getDb } from '../../db/client';
import { renderAlertTable, toAlertRow } from '../../services/alerting/format';
import { loadAllLiveAlerts } from '../../services/alerting/store';
import type { CommandResult } from '../types';

export async function handleAlertsList(
  _args: string[],
  flags: Record<string, boolean | string> = {},
): Promise<CommandResult> {
  const db = getDb();
  const now = new Date();
  const live = loadAllLiveAlerts(db);

  if (flags.json) {
    return {
      success: true,
      message: JSON.stringify(
        live.map((alert) => ({
          key: alert.key,
          state: alert.state,
          severity: alert.severity,
          firstFiredAt: alert.firstFiredAt,
          lastSeenAt: alert.lastSeenAt,
          suppressed: alert.state === 'suppressed',
          suppressedByAlertId: alert.suppressedByAlertId,
          suppressedByWindowId: alert.suppressedByWindowId,
          awaitingConfirmation: alert.awaitingConfirmation,
          ackedBy: alert.ackedBy,
          silencedUntil: alert.silencedUntil,
          message: alert.message,
        })),
        null,
        2,
      ),
      rawOutput: true,
    };
  }

  const table = renderAlertTable(live.map((alert) => toAlertRow(alert, now)));
  console.log('');
  console.log(table);
  console.log('');

  const firing = live.filter((a) => a.state === 'firing').length;
  const suppressed = live.filter((a) => a.state === 'suppressed').length;

  return {
    success: true,
    message:
      live.length === 0
        ? 'No alerts'
        : `${firing} firing, ${suppressed} suppressed, ${live.length} live`,
  };
}
