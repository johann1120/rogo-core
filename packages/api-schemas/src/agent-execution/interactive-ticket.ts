import { z } from 'zod';

// Phase 9 — wire shapes for interactive tickets + the resolve surface.
// Dates are serialized as ISO strings over HTTP. The CLI imports these
// instead of reaching into apps/api internals (P9-D6).

// Who resolves the ticket and how (harness-session-modes D1): a person in the
// Rogo UI, a hosted session Rogo starts, or the person's own editor. Mirrors
// `TicketKind` in `apps/api/src/agent-execution/core/domain/interactive-ticket.ts`.
// `ask`: a run asked the person (_plans/mvp-rework/05-asking-the-person.md).
export const ticketKindSchema = z.enum(['human', 'auto_session', 'user_session', 'ask']);
export type TicketKind = z.infer<typeof ticketKindSchema>;

export const ticketStatusSchema = z.enum(['pending', 'resolved', 'cancelled']);
export type TicketStatus = z.infer<typeof ticketStatusSchema>;

// `answered`: an `ask` ticket answered on the CR page (05), never a resolve route's outcome.
export const ticketOutcomeSchema = z.enum([
  'approved',
  'rejected',
  'completed',
  'abandoned',
  'answered',
]);
export type TicketOutcome = z.infer<typeof ticketOutcomeSchema>;

export const deliverableKindSchema = z.enum(['verdict', 'structured', 'report']);
export type DeliverableKind = z.infer<typeof deliverableKindSchema>;

export const interactiveTicketSchema = z.object({
  id: z.uuid(),
  changeRequestId: z.uuid(),
  phaseId: z.uuid().nullable(),
  activityType: z.string(),
  // What "done" means for this step (deliverables roster): `structured` steps
  // submit a contract payload and can't be marked done without one; `verdict`
  // steps (prose producers, reviewers) are done when the owner says so. The
  // server is the only authority on this — the web must never guess it from
  // the activity type.
  deliverableKind: deliverableKindSchema,
  activityRecordId: z.uuid(),
  kind: ticketKindSchema,
  status: ticketStatusSchema,
  outcome: ticketOutcomeSchema.nullable(),
  comments: z.string().nullable(),
  crNumber: z.number().int().positive(),
  crSlug: z.string(),
  repositoryId: z.uuid(),
  worktreePath: z.string(),
  branch: z.string(),
  // `<stepId>/cycle-<n>` — the step folder on the CR branch (null on legacy rows).
  stepKey: z.string().nullable(),
  promptSeed: z.string().nullable(),
  priorComments: z.array(z.string()),
  assigneeUserId: z.string().nullable(),
  correlationId: z.string(),
  createdAt: z.string(),
  resolvedAt: z.string().nullable(),
  resolvedByUserId: z.string().nullable(),
  // claude.ai/code launch URL — derived at read time for interactive tickets
  // on GitHub repos; null otherwise.
  deepLink: z.string().nullable(),
  // `vscode://vscode-remote/ssh-remote+…` — opens the VIEWER's own desktop
  // VS Code in their worktree on the Rogo box. Per-viewer, so null for anyone
  // without a unix account mapping, and null everywhere when the box has no
  // hostname configured. Added ALONGSIDE `deepLink` rather than folding both
  // into a `deepLinks` object: that rename would break this zod contract (it
  // has a checked-in `dist/`) and force a coordinated web/api change, for no
  // gain. It is also trivially deletable if the URI form turns out to be a
  // dead end. _plans/vscode-remote-sessions.md Phase 4.
  vscodeDeepLink: z.string().nullable(),
});
export type InteractiveTicket = z.infer<typeof interactiveTicketSchema>;

// GET /interactive-tickets/:ticketId/context — the least a step session's view needs to render
// itself from one id (a CR step's conversation id is its ticket's): the ticket's CR and number, the
// activity, the record it waits on (whose payload says whether there is a deliverable to judge),
// and whether it is still pending. Not gated on pending: a finished session's transcript is still
// worth opening, read-only.
export const interactiveTicketContextSchema = z.object({
  id: z.string(),
  changeRequestId: z.string(),
  crNumber: z.number().int().positive(),
  activityType: z.string(),
  activityRecordId: z.string(),
  status: ticketStatusSchema,
});
export type InteractiveTicketContext = z.infer<typeof interactiveTicketContextSchema>;

// Body for POST /change-requests/:id/tickets/:ticketId/resolve. A rejected
// reviewer must carry a note (the gate accumulates it) — enforced at the
// route layer (400 otherwise).
export const resolveTicketBodySchema = z.object({
  // Its own enum: `answered` is an ask's, set by the answer route alone.
  outcome: z.enum(['approved', 'rejected', 'completed', 'abandoned']),
  comments: z.string().max(20_000).optional(),
});
export type ResolveTicketBody = z.infer<typeof resolveTicketBodySchema>;

export const ticketIdParamSchema = z.object({
  id: z.uuid(),
  ticketId: z.uuid(),
});
export type TicketIdParam = z.infer<typeof ticketIdParamSchema>;
