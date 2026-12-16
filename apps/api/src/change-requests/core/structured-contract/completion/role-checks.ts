// The role layer: checks every activity of one role gets, between the base set
// and the activity's own (`StructuredContract.completionChecks`). Keyed by
// `ActivitySpec.activityRole` — the Activity row's `role`.
//
// A new role check is a class plus one line here; the verifier, the host and
// the runner are not edited (O). A check that judges the PAYLOAD is not a
// completion check but a gate rule — see `completion-check.ts`.

import type { CompletionCheckSet } from './completion-check.js';

export type RoleCompletionChecks = Readonly<Record<string, CompletionCheckSet>>;

export const ROLE_COMPLETION_CHECKS: RoleCompletionChecks = {};
