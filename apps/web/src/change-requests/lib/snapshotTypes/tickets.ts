// The open human-loop tickets the Waiting-for-human panel renders —
// `cr-page`.

import type { ActivityRole } from './activities';

// Phase 9 — open human-loop ticket (subset the panel needs).
export interface InteractiveTicketRow {
  id: string;
  deepLink?: string | null;
  // `vscode://vscode-remote/ssh-remote+…` — opens the VIEWER's own desktop
  // VS Code in their worktree on the Rogo box. Null (or absent) when they have
  // no unix account mapping, or the box has no hostname configured.
  vscodeDeepLink?: string | null;
  changeRequestId: string;
  phaseId: string | null;
  activityType: string;
  // See `deliverableKindSchema` in @rogo/api-schemas.
  deliverableKind: 'verdict' | 'structured' | 'report';
  // The activity's own declared role (`ActivityTypeDefinition.role`,
  // apps/api/src/change-requests/core/activities/definition.ts) — 'reviewer' is what tells
  // this ticket to render Approve/Reject instead of a single Done button.
  // The server is the only authority on this; never re-derive it from
  // `activityType`'s name (a `code_review_l3`-shaped name doesn't end in
  // `_review` and used to fall through to the wrong UI — CR-10). Null only
  // for an activity type the registry does not know.
  activityRole: ActivityRole | null;
  // Who resolves it and how — `auto_session` is hosted by Rogo and auto-starts,
  // `user_session` is the developer's own editor (harness-session-modes D1).
  // `ask`: a run asked the person (05-asking-the-person).
  kind: 'human' | 'auto_session' | 'user_session' | 'ask';
  status: 'pending' | 'resolved' | 'cancelled';
  crNumber: number;
  // The CR branch the step's result must land on — what a user-session
  // developer is told to push to.
  branch: string;
  priorComments: string[];
}
