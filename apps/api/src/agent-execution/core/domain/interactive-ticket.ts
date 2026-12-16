// Phase 9 — the durable record of "an activity is waiting for a human".
// The two-beat human-loop protocol (P9-D3) stores its memory here: the
// agent runs in a Temporal activity and cannot read workflow state, so the
// verdict/outcome must live in a row it can query on re-run. Lives in core/
// so the agents, services, routes, and tests speak one vocabulary without
// leaking Prisma types.

import type { AgentContext } from './agent.js';
import type { TicketSlot } from './ticket-slot.js';

// WHO resolves the ticket, and how (harness-session-modes D1). One field, one
// answer — a ticket used to say only `interactive` and the web had to guess
// whether to start a hosted session for it.
//
//   human         a person, in the Rogo UI (approve / reject / done); no brief
//   auto_session  Rogo starts a hosted session the moment the ticket exists and
//                 streams it to the UI; the person answers there
//   user_session  the person opens their own editor, runs the harness the
//                 profile names, and delivers with the `/rogo-verdict` skill;
//                 Rogo holds no session for it
//   ask           a run asked the person a question, or to do something
//                 (_plans/mvp-rework/05-asking-the-person.md): answered on the CR
//                 page; the answers live on the ask's row, the ticket resolves
//                 `answered`. No brief, no session of its own
//
// The two session kinds ARE the profile's `Mode` (`auto_session` /
// `user_session`), written onto the ticket at creation so every reader — the
// web, the session service, the deep links — answers from the row.
export type TicketKind = 'human' | 'auto_session' | 'user_session' | 'ask';
export type SessionTicketKind = Exclude<TicketKind, 'human' | 'ask'>;

// A ticket with a brief and a step folder to deliver into — either session
// kind. `human` tickets have neither.
export function isSessionKind(kind: TicketKind): kind is SessionTicketKind {
  return kind === 'auto_session' || kind === 'user_session';
}

// `pending` is the only live state. `resolved` carries an outcome; `cancelled`
// means nobody will answer any more (redo, terminal workflow, orphan).
export type TicketStatus = 'pending' | 'resolved' | 'cancelled';
// `answered`: an `ask` ticket's only outcome (05).
export type TicketOutcome = 'approved' | 'rejected' | 'completed' | 'abandoned' | 'answered';

export type { TicketSlot } from './ticket-slot.js';

export interface InteractiveTicketRow {
  id: string;
  changeRequestId: string;
  phaseId: string | null;
  activityType: string;
  activityRecordId: string; // the record that opened the ticket (Beat 1), audit-only
  kind: TicketKind;
  status: TicketStatus;
  outcome: TicketOutcome | null;
  comments: string | null; // reviewer rejection notes, or session summary
  // Denormalized so the CLI needs one round-trip and no DATA_DIR knowledge:
  crNumber: number;
  crSlug: string;
  repositoryId: string;
  worktreePath: string; // API-resolved absolute path (see P9-D14 for host mapping)
  branch: string;
  // `<stepId>/cycle-<n>` — the step folder the producer writes into. Null only
  // on rows created before git-derived done-ness.
  stepKey: string | null;
  promptSeed: string | null; // resolved prompt + context for the interactive session
  priorComments: string[]; // accumulated gate-cycle reject comments to show the human
  assigneeUserId: string | null;
  correlationId: string;
  createdAt: Date;
  resolvedAt: Date | null;
  resolvedByUserId: string | null;
  // What its hosted session was started with (`TicketStartOptions`), kept so a re-open by a
  // person's message starts it the same way (_plans/mvp-rework/02-base-conversation.md, `cr_step`).
  // Absent or null: started with none.
  startOptions?: TicketStartOptions | null;
}

// An operator-managed start's options (the cr:test harness): only 'bypassPermissions' may be asked
// for, and instructions appended to the seed.
export interface TicketStartOptions {
  permissionMode?: 'bypassPermissions';
  extraInstructions?: string;
}

export interface CreateTicketInput {
  slot: TicketSlot;
  activityRecordId: string;
  kind: TicketKind;
  context: AgentContext; // source for the denormalized fields + promptSeed
  promptSeed: string | null;
  priorComments: string[];
}

export interface ResolveTicketOutcome {
  outcome: TicketOutcome;
  comments?: string;
  resolvedByUserId: string | null;
}
