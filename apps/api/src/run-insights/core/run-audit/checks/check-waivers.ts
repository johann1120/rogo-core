import { readDoerDelivery } from '@rogo/api-schemas';
import type { AuditCheck } from './audit-check.js';

// The saved result remains waived; this audit counts decisions without re-running a check or
// reporting its original flagged findings as either a pass or a new failure.
export const checkWaivers: AuditCheck = {
  id: 'run.check_waivers@1',
  title: 'Checks accepted by a person',
  severity: 'advisory',
  run(view) {
    const byStep = new Map<string, number>();
    for (const attempt of view.attempts) {
      const waived = readDoerDelivery(attempt.outputData).checks.filter(
        (check) =>
          check.waiver !== undefined && check.items.some((item) => item.outcome === 'waived'),
      ).length;
      if (waived > 0)
        byStep.set(attempt.activityType, (byStep.get(attempt.activityType) ?? 0) + waived);
    }
    const total = [...byStep.values()].reduce((sum, count) => sum + count, 0);
    return {
      status: 'pass',
      findings: [],
      metrics: { waived: total },
      rows: [
        { scope: 'run', key: 'run', metric: 'checks_waived', value: total },
        ...[...byStep].map(([key, value]) => ({
          scope: 'step',
          key,
          metric: 'checks_waived',
          value,
        })),
      ],
    };
  },
};
