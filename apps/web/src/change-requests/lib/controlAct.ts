// What `?act=` opens a change request's control bar on
// (_plans/initiatives-and-epics/detailed-design-stage3.md, 6d: the Dashboard's
// buttons go where the action is done). Override opens its form; Resume, which
// acts at once, is focused and marked, never pressed. Redo opens the redo
// dialog (stage 4, 9a), filled in from what the link carries. A plain module:
// the server page reads the URL with it, the page acts on it.

import { type RedoTarget, readRedoTarget } from '@rogo/api-schemas';

export type ControlAct = 'override' | 'resume' | 'redo';

export function controlActOf(value: string | undefined): ControlAct | null {
  return value === 'override' || value === 'resume' || value === 'redo' ? value : null;
}

// What a redo link carries. From the Dispatcher
// (`apps/api/src/dispatch/core/suggestions.ts` `redoSuggestion`): the step its
// judgement names (design, plan, implementation; design when it names none),
// the judgement it came from (whose note becomes the instructions) — or, before
// a judgement exists, the landed head's sha, which matches no judgement — or a
// reworked plan's note. From the
// Dashboard's parked gate (stage 3, `core/pipeline/in-flight/rules/actions.ts`):
// the activity to redo from, the same `step` a card is opened on.
export interface RedoAsk {
  readonly step: RedoTarget | null;
  readonly activityType: string | null;
  readonly judgementId: string | null;
  readonly note: string | null;
}

function present(value: string | undefined): string | null {
  const trimmed = value?.trim() ?? '';
  return trimmed === '' ? null : trimmed;
}

/** `?act=redo&step=&from=&note=`, read: `step` names a Dispatcher's redo step, else an activity. */
export function redoAskOf(params: {
  readonly step?: string | undefined;
  readonly from?: string | undefined;
  readonly note?: string | undefined;
}): RedoAsk {
  const step = present(params.step);
  const judgementId = present(params.from);
  const note = present(params.note);
  // A Dispatcher's step (an old link's `design` reads as the high-level design), else an activity.
  const redoStep = readRedoTarget(step);
  if (redoStep !== null) return { step: redoStep, activityType: null, judgementId, note };
  return { step: null, activityType: step, judgementId, note };
}

/**
 * A redo link, written: the page that has no redo dialog (the design review) sends a person to
 * the one that has, as the Dispatcher's suggestion does. `redoAskOf` reads it back.
 */
export function redoHrefOf(
  changeRequestId: string,
  ask: { readonly step: RedoTarget | null; readonly judgementId: string | null },
): string {
  const query = new URLSearchParams({ act: 'redo' });
  if (ask.step !== null) query.set('step', ask.step);
  if (ask.judgementId !== null) query.set('from', ask.judgementId);
  return `/change-requests/${changeRequestId}?${query.toString()}`;
}
