/**
 * `celilo alerts list` — what is currently wrong, and what is already accounted for.
 *
 * Thin adapter (Rule 10.5): read, delegate, format, return. The ordering,
 * wording, and the "explained by something upstream" column all live in
 * services/alerting/format.ts where they are unit-tested.
 */

import { getDb } from '../../db/client';
import { renderAlertTable, toAlertRow } from '../../services/alerting/format';
import { listMonitors } from '../../services/alerting/monitors';
import { policyForAlert } from '../../services/alerting/notify-deps';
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
    const monitorsById = new Map(listMonitors(db).map((m) => [m.id, m.target]));
    return {
      success: true,
      message: JSON.stringify(
        live.map((alert) => ({
          key: alert.key,
          state: alert.state,
          severity: alert.severity,
          // Who owns this alert and who it would page. Without these an
          // operator told "1 live alert has no escalation policy" had no way to
          // find out which one, from any command celilo offered (#481).
          monitor: monitorsById.get(alert.monitorId) ?? null,
          escalationPolicy: policyForAlert(db, alert)?.name ?? null,
          escalationStep: alert.escalationStep,
          nextEscalationAt: alert.nextEscalationAt,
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
