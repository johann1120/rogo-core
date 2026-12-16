// `designs.size@1` (`audit@13`, design-levels-adoption 10.1): how big each design the run delivered
// was — its pages and claims, as the delivery measured them and kept on its output under
// `delivered.size` (`change-requests/core/domain/delivery-size.ts`; a page is 3000 characters of
// the rendered markdown), read through the contract reader. Information only — it never fails and
// files no finding: the size guide in the prompts is a guide, never a gate (principle 2).
//
// Its rows are numbers per delivery (`run_insights.numbers`, scope `delivery`, key
// `<activityType>@<activityRecordId>`): `pages`, `characters`, `claims`. Every accepted delivery
// that carries a size counts — the architect's and the detailed design's, each cycle's own;
// a panel member's draft is left out, as the ledger leaves it out (its consolidator's delivery is
// the design). A delivery from before 10.1 carries none and is not counted. Its metrics: the
// deliveries measured, and the most pages and claims one had.

import { deliverySizeSchema } from '@rogo/api-schemas';

import { isPanelMember } from '../../../../change-requests/core/domain/activity-panel.js';
import type { AttemptView } from '../../run-analysis/checks/record-view.js';
import type { CheckRow } from '../../run-analysis/checks/rule-check.js';
import type { AuditCheck } from './audit-check.js';
import { activityRuns, allowed, doerDeliveryOf } from './reads.js';

interface Size {
  pages: number;
  characters: number;
  claims: number;
}

// The size a design's delivery carries (`delivered.size`, the designer's delivered field, read
// through the contract reader); null for one with none (a delivery from before 10.1).
function sizeOf(attempt: AttemptView): Size | null {
  const parsed = deliverySizeSchema.safeParse(doerDeliveryOf(attempt).delivered['size']);
  if (!parsed.success) return null;
  const { pages, characters, claims } = parsed.data;
  return { pages, characters, claims };
}

export const designsSize: AuditCheck = {
  id: 'designs.size@1',
  title: 'How many pages and claims each design ran to',
  severity: 'advisory',
  run(view) {
    const measured = activityRuns(view).flatMap((run) => {
      if (!allowed(run.last) || isPanelMember(run.last.inputData)) return [];
      const size = sizeOf(run.last);
      return size === null ? [] : [{ key: `${run.activityType}@${run.activityRecordId}`, size }];
    });
    const rows: CheckRow[] = measured.flatMap(({ key, size }) => [
      { scope: 'delivery', key, metric: 'pages', value: size.pages },
      { scope: 'delivery', key, metric: 'characters', value: size.characters },
      { scope: 'delivery', key, metric: 'claims', value: size.claims },
    ]);
    return {
      status: measured.length === 0 ? 'not_applicable' : 'pass',
      findings: [],
      metrics: {
        deliveries: measured.length,
        maxPages: Math.max(0, ...measured.map(({ size }) => size.pages)),
        maxClaims: Math.max(0, ...measured.map(({ size }) => size.claims)),
      },
      rows,
    };
  },
};
