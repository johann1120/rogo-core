// The key a hosted session is known by (_plans/initiatives-and-epics/detailed-design-stage2.md,
// chunk 4b): its slot in the host, its row in `hosted_sessions`, its transcript
// in `agent_session_events` and its realtime room.
//
// A CR's session is keyed by its interactive ticket's id, as it always was. A
// feature's session is keyed `<feature>:<id>` (`cr-intake:<intakeId>`). A key
// with no `:` is therefore a ticket's: that is how the transcript knows to link
// its rows to the ticket, and how a join is authorized by the ticket rule or by
// the feature's own.

import { nameBasedUuid } from '../../../shared/core/domain/name-based-uuid.js';

const SEPARATOR = ':';

export function featureSessionKey(feature: string, id: string): string {
  return `${feature}${SEPARATOR}${id}`;
}

// The ticket a key names, or null for a feature's key.
export function ticketIdOfSessionKey(key: string): string | null {
  return key.includes(SEPARATOR) ? null : key;
}

// The feature a key belongs to, or null for a CR ticket's key.
export function featureOfSessionKey(key: string): string | null {
  const at = key.indexOf(SEPARATOR);
  return at === -1 ? null : key.slice(0, at);
}

// A headless step's session key (_plans/mvp-rework/01-session-resume.md, Decision 2):
// `step:<id>`, the id a SHA-1 v5-shaped uuid of `<changeRequestId>/<stepId>/<cycle ?? 1>`. The
// seat's `stepId` is the run's step id (`runStepId`: the phase, the activity type and a panel
// member are in it), so two activity types in one gate and cycle, and each panel member, get
// their own key; a revise runs under the next cycle, so it never finds the doer's session.
// `step` is a reserved feature name: no feature registers a handler for it.
//
// The run (_plans/activity-data-model.md Phase 6): a restart keeps the earlier run's conversation,
// transcript and anchor, so a later run's seat must not land on them. Run 1 (or a seat that names
// no run, from before run history) keeps the name exactly as it always was; run n > 1 adds
// `/run-<n>`. Either way the key is `step:<uuid>`, so every reader of the key reads both.
export const STEP_SESSION_FEATURE = 'step';

export function stepSessionKey(seat: {
  readonly changeRequestId: string;
  readonly stepId: string;
  readonly cycle: number | null;
  readonly run?: number | null | undefined;
}): string {
  const base = `${seat.changeRequestId}/${seat.stepId}/${String(seat.cycle ?? 1)}`;
  const run = seat.run ?? 1;
  const name = run > 1 ? `${base}/run-${String(run)}` : base;
  // The activity record's derivation under a namespace of its own.
  return featureSessionKey(STEP_SESSION_FEATURE, nameBasedUuid('rogo:session-step\0', name));
}
