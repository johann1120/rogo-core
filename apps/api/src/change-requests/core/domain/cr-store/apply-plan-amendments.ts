// The rule of an amended plan step (_plans/plan-amend-step.md), the one change of
// `changes-plan-amendments.ts`, listed in `apply.ts`'s `RULES`: one entry per amendment id — a
// second of the same id is refused, so a retried write never records it twice.

import type { CrChange } from './changes.js';
import type { PlanAmendmentChange } from './changes-plan-amendments.js';
import { CrChangeRefusedError, type CrDocument } from './document.js';

type Change<K extends PlanAmendmentChange['kind']> = Extract<CrChange, { kind: K }>;

function planStepAmended(doc: CrDocument, change: Change<'planStepAmended'>): CrDocument {
  const amendments = doc.view.amendments ?? [];
  if (amendments.some((entry) => entry.id === change.amendment.id)) {
    throw new CrChangeRefusedError(
      'planStepAmended',
      `amendment ${change.amendment.id} is recorded already`,
    );
  }
  return {
    view: { ...doc.view, amendments: [...amendments, change.amendment] },
    generation: doc.generation,
  };
}

type PlanAmendmentRules = {
  readonly [K in PlanAmendmentChange['kind']]: (
    doc: CrDocument,
    change: Extract<CrChange, { kind: K }>,
  ) => CrDocument;
};

export const PLAN_AMENDMENT_RULES: PlanAmendmentRules = { planStepAmended };
