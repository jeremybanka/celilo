import type { AuditVerdict, DriftSeverity } from '../../services/audit/types';

export interface SeverityVisual {
  icon: string;
  color: 'red' | 'yellow' | 'green' | 'gray';
  label: string;
}

export const SEVERITY_VISUALS: Record<DriftSeverity, SeverityVisual> = {
  blocked: { icon: '×', color: 'red', label: 'BLOCKED' },
  drift: { icon: '▲', color: 'yellow', label: 'DRIFT' },
  todo: { icon: '➤', color: 'gray', label: 'TODO' },
};

export const VERDICT_VISUALS: Record<AuditVerdict, SeverityVisual> = {
  BLOCKED: { icon: '×', color: 'red', label: 'BLOCKED' },
  DRIFT: { icon: '▲', color: 'yellow', label: 'DRIFT' },
  READY: { icon: '✓', color: 'green', label: 'READY' },
};

// Lower rank = higher priority (sorts first when listing). todo is
// the lowest priority — operators can scan past them when triaging
// what actually needs attention.
export function severityRank(s: DriftSeverity): number {
  if (s === 'blocked') return 0;
  if (s === 'drift') return 1;
  return 2; // todo
}
