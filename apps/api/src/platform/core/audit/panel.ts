// A panel run's place, as its audit facts name it (_plans/review-panels.md 5.3):
// `panel: {role, key?}` on the subject of every fact a member or a consolidator
// emits — a member with its key (`m1`, …), the consolidator with none. A single
// agent's run carries no `panel`, so its facts are what they were.
//
// Read defensively from whatever the emitter holds — the run's `PanelRunContext`,
// the workflow's `PanelExecution` on an activity's input, a record's
// `inputData.panel` — all of which carry `role` and, for a member, `key`.
// Anything else, a null included, is no panel.

import type { AuditPanel, AuditSubject } from '@rogo/audit-events';

export function auditPanelOf(panel: unknown): AuditPanel | undefined {
  if (typeof panel !== 'object' || panel === null) return undefined;
  const { role, key } = panel as Record<string, unknown>;
  if (role === 'consolidator') return { role };
  if (role !== 'member') return undefined;
  return typeof key === 'string' && key !== '' ? { role, key } : { role };
}

// The subject with the run's panel on it, or the subject as it was.
export function withAuditPanel(subject: AuditSubject, panel: unknown): AuditSubject {
  const tag = auditPanelOf(panel);
  return tag === undefined ? subject : { ...subject, panel: tag };
}
