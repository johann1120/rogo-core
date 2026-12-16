// The rules of a skipped plan step (_plans/agent-cr-wait-note-and-step-handoff.md 3.2), one per
// change of `changes-skips.ts`, listed in `apply.ts`'s `RULES`: one entry per (plan phase, step) —
// a second skip of it is refused, and a withdrawal of none is refused — so two callers racing
// never both record one.

import type { CrViewStepSkip } from '@rogo/api-schemas';

import type { CrChange } from './changes.js';
import type { SkipChange } from './changes-skips.js';
import { CrChangeRefusedError, type CrDocument } from './document.js';

type Change<K extends SkipChange['kind']> = Extract<CrChange, { kind: K }>;

function skipsOf(doc: CrDocument): CrViewStepSkip[] {
  return doc.view.skips ?? [];
}

const sameStep =
  (planPhaseId: string, stepId: string) =>
  (skip: CrViewStepSkip): boolean =>
    skip.planPhaseId === planPhaseId && skip.stepId === stepId;

function stepSkipped(doc: CrDocument, change: Change<'stepSkipped'>): CrDocument {
  const skips = skipsOf(doc);
  if (skips.some(sameStep(change.skip.planPhaseId, change.skip.stepId))) {
    throw new CrChangeRefusedError(
      'stepSkipped',
      `step ${change.skip.stepId} of ${change.skip.planPhaseId} is skipped already`,
    );
  }
  return { view: { ...doc.view, skips: [...skips, change.skip] }, generation: doc.generation };
}

function stepSkipWithdrawn(doc: CrDocument, change: Change<'stepSkipWithdrawn'>): CrDocument {
  const skips = skipsOf(doc);
  const matches = sameStep(change.planPhaseId, change.stepId);
  if (!skips.some((skip) => matches(skip))) {
    throw new CrChangeRefusedError(
      'stepSkipWithdrawn',
      `step ${change.stepId} of ${change.planPhaseId} is not skipped`,
    );
  }
  return {
    view: { ...doc.view, skips: skips.filter((skip) => !matches(skip)) },
    generation: doc.generation,
  };
}

type SkipRules = {
  readonly [K in SkipChange['kind']]: (
    doc: CrDocument,
    change: Extract<CrChange, { kind: K }>,
  ) => CrDocument;
};

export const SKIP_RULES: SkipRules = { stepSkipped, stepSkipWithdrawn };
