import { readCrStateView } from '../../pipeline/read-cr-state-view.js';
// A person's action at a park, as `next_action`'s label (_plans/jev/jev-pilots-implementation.md
// 4.3, source `person`): written by the control routes beside the action, once it went out,
// against the decision of the change request's current park.
//
//   resume   — `resume`
//   override — `override`
//   redo     — `redo:<stepIndex>` at the park's level (an option); elsewhere `redo:cr:<n>` or
//              `redo:phase:<phaseId>:<n>`, an observation outside the options
//   cancel   — `cancel`, outside the options
//
// Only when the change request was `blocked` when the person acted — a Resume of a pause is no
// action at a park — and only a person's: a System, the frozen operator (`system:operator`) and
// an automatic Resume (`system:decisions`, 7.2) label nothing. A park with no decision (a
// person's wait, a merge conflict, a box with no model) has nothing to label. No label is ever
// written for `cause`: `pnpm decide:label` covers it.
//
// Never throws, and never fails the action it follows.

import { crLogger, getLogger } from '../../../../logger.js';
import { actorFromId } from '../../../../shared/core/domain/actor.js';
import { currentParkOf } from '../../../../shared/core/domain/problem.js';
import { labelDecision } from '../labels.js';

import { CANCEL, OVERRIDE, RESUME, redoLabel } from './actions.js';
import { NEXT_ACTION } from './questions.js';
import { parkSubject } from './subject.js';

export type ParkActionTaken =
  | { readonly kind: 'resume' }
  | { readonly kind: 'cancel' }
  | { readonly kind: 'override' }
  | { readonly kind: 'redo'; readonly stepIndex: number; readonly phaseId: string | null };

export async function labelParkAction(
  changeRequestId: string,
  // The change request's status when the person acted, before the action.
  statusBefore: string,
  action: ParkActionTaken,
  by: string,
): Promise<void> {
  if (statusBefore !== 'blocked') return;
  if (actorFromId(by).kind !== 'person') return;
  try {
    const view = await readCrStateView(changeRequestId);
    const park = view === null ? null : currentParkOf(view);
    if (park?.eventId == null) return;
    const value = labelValueOf(park, action);
    const outcome = await labelDecision(
      { purpose: 'park_triage', subject: parkSubject(park.eventId) },
      NEXT_ACTION,
      value,
      'person',
      by,
    );
    getLogger().debug(
      { changeRequestId, parkEventId: park.eventId, value, outcome },
      'park_triage.person_label',
    );
  } catch (error) {
    crLogger(changeRequestId).warn({ err: error }, 'park_triage.person_label.failed');
  }
}

function labelValueOf(park: Parameters<typeof redoLabel>[0], action: ParkActionTaken): string {
  switch (action.kind) {
    case 'resume': {
      return RESUME;
    }
    case 'cancel': {
      return CANCEL;
    }
    case 'override': {
      return OVERRIDE;
    }
    case 'redo': {
      return redoLabel(park, action);
    }
  }
}
