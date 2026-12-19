import { actPreviewSchema, actUndoSchema } from './act-result.js';
// The agent-session event log — ONE union for both sides of a live session
// (`_plans/agent-session`, Phase A). This replaces the old server-only
// `AgentSessionEvent` (assistant_delta / tool_use / question / …), which
// carried only the agent's half and was never persisted.
//
// Three things make this shape different from what it replaces:
//
//   1. **Both actors.** Everything the owner types, answers, revises,
//      attaches or confirms is an event too, so the transcript reads as a
//      conversation months later — not as a one-sided activity feed.
//   2. **Persisted, monotonic.** Every non-transient event gets a `seq`
//      assigned by `IAgentSessionLog.append`, starting at 1 and strictly
//      increasing per ticket. A client joins with `lastSeq` and asks for the
//      tail; reload, second tab and pop-out all see the same session.
//   3. **Stateful things share a `refId`.** A question batch, a tool step, a
//      permission prompt and a deliverable version each emit several events
//      that carry ONE `refId`; the client projection merges them into a
//      single timeline item instead of stacking rows.
//
// `seq === 0` marks a TRANSIENT event: wire-only, never appended, never
// replayed (`agent.text.delta`, `tool.progress`). Those two kinds carry
// `transient: true` as well, so a client can branch on either. Everything
// else has `seq >= 1`.

import { z } from 'zod';

import { ownerAnswerItemSchema } from '../change-requests/intake/assessment.js';

// ── Base ────────────────────────────────────────────────────────────────────

export const sessionActorSchema = z.enum(['owner', 'agent', 'system']);
export type SessionActor = z.infer<typeof sessionActorSchema>;

// Fields every event carries. `actor` is a LITERAL on each variant below (not
// this shared enum) so an emitter cannot label an owner event 'agent'; the
// enum exists for consumers that want the value's type.
const baseShape = {
  // Unique per event (uuid). Stable across replay — dedup key for a client
  // that receives an event both live and in a tail.
  id: z.string().min(1),
  // Assigned by the log on append: 1, 2, 3… per ticket. 0 ⇒ transient.
  seq: z.number().int().nonnegative(),
  ticketId: z.string().min(1),
  // Groups the events of one exchange (an owner turn + everything the agent
  // did in response). Minted by the emitter, opaque to the client.
  turnId: z.string().min(1),
  ts: z.string(),
  // The event this one is a child of — e.g. a tool step under a subagent.
  parentId: z.string().optional(),
} as const;

const ownerBase = { ...baseShape, actor: z.literal('owner') } as const;
const agentBase = { ...baseShape, actor: z.literal('agent') } as const;
const systemBase = { ...baseShape, actor: z.literal('system') } as const;

// ── Owner ───────────────────────────────────────────────────────────────────

// A typed message. `clientId` is the composer's optimistic-echo key: the
// client renders the row immediately and reconciles when this event returns.
// `priority` maps to `SDKUserMessage.priority` — 'now' steers at the next
// tool boundary, 'next' queues for after the turn. `by` is who sent it (a
// person's sub; _plans/mvp-rework/02-base-conversation.md). `held` marks a
// message typed while a question batch was open: the base conversation holds
// it and sends it once that batch closes. A field on the row, never a status.
export const ownerTextEventSchema = z.object({
  ...ownerBase,
  kind: z.literal('owner.text'),
  text: z.string().max(100_000),
  attachmentIds: z.array(z.string()).optional(),
  clientId: z.string().optional(),
  priority: z.enum(['now', 'next']).optional(),
  by: z.string().max(255).optional(),
  held: z.object({ reason: z.literal('questions'), batchRefId: z.string().min(1) }).optional(),
  contextLabels: z.array(z.string().max(300)).max(10).optional(),
  replyLength: z.enum(['short', 'detailed']).optional(),
  // How it reached the model when not typed into the session itself: `note` — a person looking at
  // a copy of a headless run sent it to the run, which took it at its next boundary
  // (_plans/mvp-rework/04-join-any-session.md, "Send it a note").
  via: z.enum(['note']).optional(),
});

// Answers for one `agent.questions` batch. May be partial — the batch stays
// open until every question id is covered.
export const ownerAnswerEventSchema = z.object({
  ...ownerBase,
  kind: z.literal('owner.answer'),
  // The `refId` of the `agent.questions` event being answered.
  questionBatchId: z.string().min(1),
  answers: z.array(ownerAnswerItemSchema).min(1),
  // Free text the owner added alongside the choices.
  response: z.string().max(100_000).optional(),
  partial: z.boolean(),
  by: z.string().max(255).optional(),
});

export const ownerDocumentRevisedEventSchema = z.object({
  ...ownerBase,
  kind: z.literal('owner.document.revised'),
  documentId: z.string().min(1),
  revision: z.number().int().positive(),
  summary: z.string().max(2000).optional(),
  diffRef: z.string().max(500).optional(),
});

// The owner correcting an assumption the agent recorded itself
// (`record_decision` with source 'default'). Phase E's assumption ledger.
export const ownerOverrideEventSchema = z.object({
  ...ownerBase,
  kind: z.literal('owner.override'),
  decisionId: z.string().min(1),
  answer: z.string().min(1).max(4000),
});

export const attachmentAddedEventSchema = z.object({
  ...ownerBase,
  kind: z.literal('attachment.added'),
  attachmentId: z.string().min(1),
  name: z.string().max(500),
  mediaType: z.string().max(200),
  size: z.number().int().nonnegative(),
  status: z.enum(['uploading', 'ready', 'failed']),
});

export const attachmentRemovedEventSchema = z.object({
  ...ownerBase,
  kind: z.literal('attachment.removed'),
  attachmentId: z.string().min(1),
});

export const sessionMetaChangedEventSchema = z.object({
  ...ownerBase,
  kind: z.literal('session.meta.changed'),
  areas: z.object({ added: z.array(z.string()), removed: z.array(z.string()) }).optional(),
  title: z.string().max(500).optional(),
});

export const ownerConfirmEventSchema = z.object({
  ...ownerBase,
  kind: z.literal('owner.confirm'),
  action: z.enum(['approve', 'amend', 'conditions']),
  comments: z.string().max(100_000).optional(),
});

// ── Agent ───────────────────────────────────────────────────────────────────

// One assistant message. `refId` is stable across the streaming lifecycle:
// the deltas that built it carry the same id, and the projection replaces the
// accumulating text with this event's `text` when `state` becomes 'done'.
export const agentTextEventSchema = z.object({
  ...agentBase,
  kind: z.literal('agent.text'),
  refId: z.string().min(1),
  text: z.string().max(1_000_000),
  state: z.enum(['streaming', 'done', 'interrupted']),
});

// Wire-only. Never appended, never replayed: a late joiner gets the folded
// `agent.text` instead.
export const agentTextDeltaEventSchema = z.object({
  ...agentBase,
  kind: z.literal('agent.text.delta'),
  refId: z.string().min(1),
  delta: z.string(),
  transient: z.literal(true),
});

// One `ask_owner` batch. The SAME refId is re-emitted with a new `status` as
// answers land, so the projection updates one card instead of adding rows.
export const agentQuestionsEventSchema = z.object({
  ...agentBase,
  kind: z.literal('agent.questions'),
  refId: z.string().min(1),
  // `askOwnerQuestionSchema` shapes, kept as plain JSON so this module does
  // not couple the whole session log to the intake question schema.
  questions: z.array(z.record(z.string(), z.unknown())),
  status: z.enum(['asked', 'partially_answered', 'answered', 'dismissed']),
  // `id` of the `owner.answer` event that closed the batch.
  answeredByEventId: z.string().optional(),
});

export const permissionRequestedEventSchema = z.object({
  ...agentBase,
  kind: z.literal('permission.requested'),
  refId: z.string().min(1),
  toolName: z.string().min(1),
  input: z.record(z.string(), z.unknown()),
  reason: z.string().max(2000).optional(),
  status: z.enum(['pending', 'decided']),
});

export const permissionDecidedEventSchema = z.object({
  ...agentBase,
  kind: z.literal('permission.decided'),
  refId: z.string().min(1),
  decision: z.enum(['allow', 'deny']),
  message: z.string().max(2000).optional(),
  // True when policy decided it (allowedTools / disallowedTools), not a human.
  isAutomatic: z.boolean().optional(),
});

// An act a person asked for through the model (_plans/mvp-rework/11-rogo-toolsets.md, "Act tools:
// the card"): the act tool filed it as an approval request, and the conversation shows it as a card
// the person approves or rejects. One card per request: `refId` is the request's id (a repeat of an
// identical call while it is pending is the same request, so the same card). Not `permission.*`:
// those resolve through the harness; this resolves through the approval service.
export const approvalRequestedEventSchema = z.object({
  ...agentBase,
  kind: z.literal('approval.requested'),
  refId: z.string().min(1),
  requestId: z.string().min(1),
  // The toolset and the tool (`rogo-cr`, `cancel_cr`): what `GET …/access` answers a click for.
  toolset: z.string().min(1).max(64),
  tool: z.string().min(1).max(100),
  // The call in words ("Cancel change request …"), the arguments, the model's reason.
  toolSays: z.string().max(4000),
  args: z.record(z.string(), z.unknown()),
  reason: z.string().max(4000),
  // What the policy says of the call over HTTP; in a conversation every act is a card whatever it
  // says.
  policy: z.string().max(2000),
  preview: actPreviewSchema.optional(),
});

// The request behind a card reached its final status, however it got there: a click on the card,
// the standalone approval page, expiry, recovery. Emitted once per request, by the approval
// service's terminal-status observer (never by the tool or the route). `decidedBy` is the deciding
// person's id as recorded (null for an expiry); the web says "you" or "a person", never the id.
export const approvalDecidedEventSchema = z.object({
  ...systemBase,
  kind: z.literal('approval.decided'),
  refId: z.string().min(1),
  status: z.enum(['approved', 'rejected', 'withdrawn', 'expired', 'failed']),
  decidedBy: z.string().max(255).nullable(),
  // `done` / `stale` / `failed`, and the outcome in words; absent for a request that never ran.
  resultCode: z.enum(['done', 'stale', 'failed']).optional(),
  says: z.string().max(4000).optional(),
});

// A reversible act's durable receipt, independent of a model's tool summary.
export const actCompletedEventSchema = z.object({
  ...systemBase,
  kind: z.literal('act.completed'),
  refId: z.string().min(1).max(200),
  toolset: z.string().min(1).max(64),
  tool: z.string().min(1).max(100),
  summary: z.string().max(4000),
  undo: actUndoSchema.optional(),
  preview: actPreviewSchema.optional(),
  undoOf: z.string().min(1).max(200).optional(),
});

export const toolCategorySchema = z.enum(['read', 'search', 'write', 'exec', 'subagent']);
export type ToolCategory = z.infer<typeof toolCategorySchema>;

export const toolStartedEventSchema = z.object({
  ...agentBase,
  kind: z.literal('tool.started'),
  refId: z.string().min(1),
  toolName: z.string().min(1),
  category: toolCategorySchema,
  // Human-readable one-liner — "read src/auth/session.ts".
  label: z.string().max(500),
  // What the tool was called with. A session view shows the call, not just
  // its name: "ran Bash" without the command is not something you can check.
  input: z.record(z.string(), z.unknown()).optional(),
});

// Wire-only heartbeat while a long tool runs.
export const toolProgressEventSchema = z.object({
  ...agentBase,
  kind: z.literal('tool.progress'),
  refId: z.string().min(1),
  elapsedMs: z.number().int().nonnegative(),
  transient: z.literal(true),
});

export const toolEndedEventSchema = z.object({
  ...agentBase,
  kind: z.literal('tool.ended'),
  refId: z.string().min(1),
  outcome: z.enum(['ok', 'error', 'cancelled']),
  summary: z.string().max(20_000).optional(),
  durationMs: z.number().int().nonnegative().optional(),
});

// Server-authored receipt line for a run of tool steps (SDK
// `tool_use_summary`). The WorkReceipt renders this instead of "used N tools".
export const toolRunSummaryEventSchema = z.object({
  ...agentBase,
  kind: z.literal('tool.run.summary'),
  summary: z.string().max(2000),
  toolRefIds: z.array(z.string()),
});

// One version of the activity's deliverable (an assessment, a design, …).
export const deliverableSubmittedEventSchema = z.object({
  ...agentBase,
  kind: z.literal('deliverable.submitted'),
  refId: z.string().min(1),
  deliverableType: z.string().min(1),
  version: z.number().int().positive(),
  payload: z.record(z.string(), z.unknown()).optional(),
});

// A new draft of a deliverable the session is still writing — each time the
// agent writes one, before anything is submitted. `changed` names what moved
// since the previous version (`['C1.requirements']`), so a view can show what
// the owner's last answer changed without diffing the drafts itself. Generic:
// whichever feature's session drafts a deliverable emits it.
export const deliverableDraftedEventSchema = z.object({
  ...agentBase,
  kind: z.literal('deliverable.drafted'),
  refId: z.string().min(1),
  deliverableType: z.string().min(1),
  version: z.number().int().positive(),
  changed: z.array(z.string()),
});

// One resolved decision (`record_decision`). Feeds the decisions strip today
// and the Phase E assumption ledger (`source: 'default'` rows).
export const decisionRecordedEventSchema = z.object({
  ...agentBase,
  kind: z.literal('decision.recorded'),
  refId: z.string().min(1),
  decision: z.record(z.string(), z.unknown()),
  total: z.number().int().nonnegative(),
});

// ── System ──────────────────────────────────────────────────────────────────

// `received` and `reopening` are the base conversation's own (_plans/mvp-rework/
// 02-base-conversation.md): a delivered message landed, and a parked session is
// being opened again in the background.
export const sessionStatusSchema = z.enum([
  'started',
  'thinking',
  'streaming',
  'waiting_owner',
  'idle',
  'paused',
  'resumed',
  'ended',
  'error',
  'received',
  'reopening',
]);
export type SessionStatus = z.infer<typeof sessionStatusSchema>;

// `waitingOn` exists so a late joiner renders the pending card straight from
// the log instead of re-deriving "is a question still open" from history.
export const sessionStatusEventSchema = z.object({
  ...systemBase,
  kind: z.literal('session.status'),
  status: sessionStatusSchema,
  waitingOn: z
    .array(
      z.object({
        // `approval`: an act's card (11), waited on by the act tool that filed it.
        kind: z.enum(['question', 'permission', 'confirm', 'approval']),
        refId: z.string().min(1),
      }),
    )
    .optional(),
  reason: z.string().max(4000).optional(),
  // Present on 'started': the provider's own session id, which the
  // orchestrator persists for resume. Replaces the old `init` event.
  providerSessionId: z.string().optional(),
});

// Replaces the previous tick for its scope — never accumulates.
export const usageTickEventSchema = z.object({
  ...systemBase,
  kind: z.literal('usage.tick'),
  scope: z.enum(['turn', 'session']),
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  // The share of inputTokens a prompt cache served (CR-17), already inside it. Absent = the
  // harness did not report it (unknown, never 0); 0 = measured none.
  cachedInputTokens: z.number().int().nonnegative().optional(),
  // Nullable on purpose: `null` = the run was billed and the provider did not
  // report the amount; absent = the harness has nothing to say; `0` = free.
  costUsd: z.number().nonnegative().nullish(),
  // The estimated share of costUsd (tokens-and-cost-everywhere 5.2): API-equivalent at list price
  // where the session ran on a plan, 0 where a key route billed it. Cumulative per scope like
  // costUsd, and absent whenever costUsd is absent or null; a tick from before it has none — not
  // recorded, never read as charged.
  costEstimatedUsd: z.number().nonnegative().optional(),
  durationMs: z.number().int().nonnegative().optional(),
});

export const systemNoteEventSchema = z.object({
  ...systemBase,
  kind: z.literal('system.note'),
  level: z.enum(['info', 'warn', 'error']),
  text: z.string().max(20_000),
  // Dedup key — a repeated note with the same key replaces the previous one.
  key: z.string().max(200).optional(),
});

// ── Target chat (_plans/target-chat-and-attachments.md, 3.2) ────────────────

// The model proposed new values for some of its target's fields. The conversation's store holds the
// proposal and its decisions; this is the thread's line for it.
export const targetProposalEventSchema = z.object({
  ...agentBase,
  kind: z.literal('target.proposal'),
  proposalId: z.string().min(1),
  changes: z.record(z.string(), z.unknown()),
  rationale: z.string().max(2000),
});

// A person accepted or dismissed one proposed field.
export const targetProposalDecidedEventSchema = z.object({
  ...ownerBase,
  kind: z.literal('target.proposal.decided'),
  proposalId: z.string().min(1),
  field: z.string().min(1).max(64),
  outcome: z.enum(['accepted', 'dismissed']),
});

// ── The base conversation (_plans/mvp-rework/02-base-conversation.md, A5) ────

// A purpose's own event, under one generic member: `name` is one of the purpose's registered events,
// and `payload` is checked against that event's schema by the base BEFORE the append
// (`Conversations.emitPurposeEvent`), so a bad one never commits. The web folds it through its
// registry; an unregistered name renders nothing. Add, never rename.
export const purposeEventSchema = z.object({
  ...agentBase,
  kind: z.literal('purpose.event'),
  purpose: z.string().min(1).max(64),
  name: z.string().min(1).max(64),
  refId: z.string().min(1).max(200).optional(),
  payload: z.unknown(),
});

// A conversation's record changed outside a session (a headless intake moved in the worker): the
// room hears it, a page reads the record again. Transient — never logged, never replayed.
export const conversationChangedEventSchema = z.object({
  ...systemBase,
  kind: z.literal('conversation.changed'),
  conversationId: z.string().min(1).max(200),
});

// ── The union ───────────────────────────────────────────────────────────────

export const sessionEventSchema = z.discriminatedUnion('kind', [
  ownerTextEventSchema,
  ownerAnswerEventSchema,
  ownerDocumentRevisedEventSchema,
  ownerOverrideEventSchema,
  attachmentAddedEventSchema,
  attachmentRemovedEventSchema,
  sessionMetaChangedEventSchema,
  ownerConfirmEventSchema,
  agentTextEventSchema,
  agentTextDeltaEventSchema,
  agentQuestionsEventSchema,
  permissionRequestedEventSchema,
  permissionDecidedEventSchema,
  approvalRequestedEventSchema,
  approvalDecidedEventSchema,
  actCompletedEventSchema,
  toolStartedEventSchema,
  toolProgressEventSchema,
  toolEndedEventSchema,
  toolRunSummaryEventSchema,
  deliverableDraftedEventSchema,
  deliverableSubmittedEventSchema,
  decisionRecordedEventSchema,
  sessionStatusEventSchema,
  usageTickEventSchema,
  systemNoteEventSchema,
  targetProposalEventSchema,
  targetProposalDecidedEventSchema,
  purposeEventSchema,
  conversationChangedEventSchema,
]);
export type SessionEvent = z.infer<typeof sessionEventSchema>;
export type SessionEventKind = SessionEvent['kind'];

// `Omit` collapses a union into one object type; this distributes over it so
// each variant keeps its `kind` discriminant and narrowing still works.
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

// What a SESSION emits: everything but the two fields the log owns.
// `IAgentSessionLog.append(ticketId, draft)` stamps both and returns the
// complete event, which is what goes on the wire.
export type SessionEventDraft = DistributiveOmit<SessionEvent, 'seq' | 'ticketId'>;

// What an in-process TOOL HANDLER emits. The session stamps the envelope
// (`id`, `turnId`, `ts`) — a tool knows what happened, not where it sits in
// the transcript. `actor` stays: it is a literal on each variant, so TypeScript
// rejects an owner-shaped event emitted as the agent.
export type SessionEventBody = DistributiveOmit<
  SessionEvent,
  'seq' | 'ticketId' | 'id' | 'turnId' | 'ts'
>;

// The wire-only kinds. Never appended to the log, never replayed; the
// bridge stamps them `seq: 0` and emits them straight through.
export const TRANSIENT_SESSION_EVENT_KINDS = [
  'agent.text.delta',
  'tool.progress',
  'conversation.changed',
] as const;

export function isTransientSessionEvent(event: { kind: SessionEventKind }): boolean {
  return (TRANSIENT_SESSION_EVENT_KINDS as readonly string[]).includes(event.kind);
}

// ── Paged read (REST `…/session/events`) ───────────────────────────────────

export const sessionEventsQuerySchema = z.object({
  // Exclusive cursor — return events with seq > since.
  since: z.coerce.number().int().nonnegative().optional(),
  limit: z.coerce.number().int().positive().max(500).optional(),
});
export type SessionEventsQuery = z.infer<typeof sessionEventsQuerySchema>;
