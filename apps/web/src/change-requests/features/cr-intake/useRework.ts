'use client';

// A rework of an Epic's plan in the intake's room (_plans/initiatives-and-epics/detailed-design-stage4.md,
// 9b): its proposal read against the Epic (`reworkModel`), the footer's words before and after
// approval, and its reason as the conversation's first message. Null for a shaping intake, which
// reads nothing more.

import type { IntakeDetail } from '@rogo/api-schemas';

import type { BrowserApi } from '@/shared/lib/browserApi';

import type { ReworkFooter } from './IntakeFooter';
import {
  type ReworkModel,
  reworkApproveWords,
  reworkModel,
  reworkOutcomeWords,
} from './rework-words';
import { type ReworkContext, useReworkContext } from './useReworkContext';

export interface Rework {
  // Null before the analyst's first draft.
  readonly model: ReworkModel | null;
  readonly context: ReworkContext;
  readonly footer: ReworkFooter;
  // The reason, as the person's first message.
  readonly opening: { readonly text: string; readonly at: string } | null;
}

// Before the first draft only the approve button's name is said.
function footerOf(model: ReworkModel | null, started: ReadonlySet<string>): ReworkFooter {
  if (model === null) {
    return { label: 'Approve the new plan', accepts: '', outcome: '', current: 'the plan' };
  }
  return {
    ...reworkApproveWords(model),
    outcome: reworkOutcomeWords(model, started),
    current: model.base === null ? 'the plan' : `plan v${String(model.base.version)}`,
  };
}

export function useRework(
  api: BrowserApi,
  customerId: string,
  detail: IntakeDetail,
): Rework | null {
  const { intake, proposal: version } = detail;
  const context = useReworkContext(api, customerId, intake);
  if (intake.purpose !== 'rework') return null;
  const model =
    version === null
      ? null
      : reworkModel({
          proposal: version.proposal,
          epic: context.epic,
          intakeId: intake.id,
          recorded: detail.changeRequests,
          before: context.before,
        });
  // What approving started: the rows it recorded with a start. Since plan step 1.8 approving an
  // Epic's plan starts none, so only an approval from before it has any.
  const started = new Set(
    detail.changeRequests.flatMap((row) =>
      row.startedAt === null || row.changeRequestId === null ? [] : [row.changeRequestId],
    ),
  );
  return {
    model,
    context,
    footer: footerOf(model, started),
    opening: intake.reason === null ? null : { text: intake.reason, at: intake.createdAt },
  };
}
