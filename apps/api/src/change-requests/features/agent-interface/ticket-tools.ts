import { readCrStateView } from '../../core/pipeline/read-cr-state-view.js';
// The approval-gated tools for tickets, gates and control (_plans/change-request-agent-interface.md
// 4.2, 4.3), on the shared mechanism (`act-tools.ts`). Every one of them is in the policy's
// `GATED_TOOL_NAMES`: called, it files an approval request and does nothing; approved, its
// executor gathers again, compares the fingerprint (STALE when it moved) and acts, once, through
// the service the route calls:
//
//   approve / reject     on a pending review or task ticket: `decideTicket` (the ticket-decision
//                        service the resolve route calls; a reject needs comments). On the review
//                        gate the change request is parked on: `approve` is `overrideReview` with
//                        the expected gate checked beside the override; `reject` is `redoFromStep`
//                        from the gate's producer step, the comments its instructions — it never
//                        sends an override.
//   answer_ticket        a task ticket marked done (`decideTicket`, `completed`), as the web's Done.
//   answer_ask           a run's question to the person (an `ask` ticket) answered, as the CR page's
//                        answer form does (`PersonAskService.answer`); the person's answer, on their
//                        card — a System's call is refused.
//   redo_from_step       `redoFromStep` (the one redo, `CrRecovery.redoFrom`) on the step named,
//                        bound to the redo preview it was asked on; the run is the one it is on
//                        when it acts (the fingerprint's `runId` keeps the one it was asked on).
//   cancel_session       `cancelTicketSession`, for a hosted or editor session's ticket.
//   design_review_verdict  `designReviewVerdict`, against the revision under review.
//   pause_cr / cancel_cr   `sendControlSignal`.
//   restart_cr           `redoFromStep` from the change request's first step — any started one,
//                        failed and cancelled too; one stranded on an older workflow version (no
//                        state record), `restartStrandedCr`.
//
// The target is resolved when the tool is called — the ticket or gate named, or the one the
// cause names — and is the fingerprint's `target`, so an approval made on one ticket or gate never
// lands on another: an executor that finds a different one (the cause moved on) is STALE. The
// call-time refusals (nothing to approve, a ticket no longer pending, a session's ticket, a reject
// without comments, a gate or preview that already moved) answer the agent at once, before any
// request is filed (`checked`).
//
// A ticket decision is idempotent by its execution id (`ticket-decision.ts` keeps it on the
// ticket's record), so an approved run repeated under the same execution answers `reused`; a redo
// is found by its execution id (`getRedoRequests().findByExecutionId`).

import {
  answerAskInputSchema,
  answerTicketInputSchema,
  approveInputSchema,
  type CrFacts,
  cancelCrInputSchema,
  cancelSessionInputSchema,
  designReviewVerdictInputSchema,
  type InFlightChangeRequestItem,
  isTerminalCrStatus,
  type ParkedGateRef,
  type PersonAskAnswer,
  type PersonAskView,
  pauseCrInputSchema,
  type RedoPreview,
  redoFromStepInputSchema,
  rejectInputSchema,
  restartCrInputSchema,
} from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';

import type { InteractiveTicketRow } from '../../../agent-execution/core/domain/interactive-ticket.js';
import { getInteractiveTicketService } from '../../../agent-execution/core/ports/InteractiveTicketService.port.js';
import { cancelTicketSession } from '../../../agent-execution/features/interactive-tickets/interactive-sessions.routes.js';
import { getInFlightService } from '../../../dispatch/core/in-flight/InFlightService.js';
import { crLogger } from '../../../logger.js';
import { getOrgDirectory } from '../../../organization/core/ports/OrgDirectory.port.js';
import {
  type ApprovalEffect,
  type ApprovalExecution,
  ApprovalStaleError,
} from '../../../platform/core/agent-approvals/executors.js';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import { actorId, type ToolCaller } from '../../../shared/core/domain/actor.js';
import {
  CrNotControllableError,
  InteractiveTicketNotFoundError,
} from '../../../shared/core/domain/errors.js';
import type { ChangeRequest } from '../../../shared/core/domain/types.js';
import { getNextActions } from '../../../shared/core/next-actions/service.js';
import { getGitService } from '../../../shared/core/ports/GitService.port.js';
import { getWorkflowEngine } from '../../../shared/core/ports/WorkflowEngine.port.js';
import { badRequest, HttpError, notFound } from '../../../shared/features/_shared/httpErrors.js';
import { activityTypeDefinition } from '../../core/activities/activity-types.js';
import { factsOf } from '../../core/agent-interface/facts.js';
import { whatARetryDrops } from '../../core/agent-interface/retry-drops.js';
import { OVERRIDE_MD, stepFileRel } from '../../core/deliverables/index.js';
import { isDesignReviewContract } from '../../core/design-review/index.js';
import type { PhaseCloserBlock } from '../../core/domain/phase-closer-block.js';
import { currentRunRecordsOf } from '../../core/domain/run-history-scope.js';
import type { WorkflowStepRow } from '../../core/domain/workflow.js';
import { workflowIdFor } from '../../core/domain/workflow-id.js';
import { getPersonAskService } from '../../core/human-loop/asks/PersonAskService.js';
import { answerProblems } from '../../core/human-loop/asks/render-answers.js';
import {
  decideTicket,
  designReviewProducerOfTicket,
  designReviewVerdict,
  loadDesignRevisions,
  StaleRevisionError,
  TicketNotPendingError,
  TicketNotReconciledError,
  ticketOnChangeRequest,
} from '../../core/human-loop/ticket-decision.js';
import { TICKET_SUBJECT } from '../../core/next-actions/ticket.js';
import { RedoPreviewChangedError } from '../../core/pipeline/redo/errors.js';
import { checkRestartable } from '../../core/pipeline/restart-stranded.js';
import { getArtifactPersister } from '../../core/ports/ArtifactPersister.port.js';
import { getChangeRequestService } from '../../core/ports/ChangeRequestService.port.js';
import { getCrSnapshotService } from '../../core/ports/CrSnapshotService.port.js';
import { getCrStateReader } from '../../core/ports/CrStateReader.port.js';
import { getRedoRequests } from '../../core/ports/RedoRequests.port.js';
import {
  type ControlSignal,
  type RedoResult,
  redoFromStep,
  redoPreview,
  sendControlSignal,
} from '../control.js';
import { restartStrandedCr } from '../cr-lifecycle.js';
import { toHttpError } from '../errors.js';
import {
  gateRef,
  lastCycleReviewerStepKeys,
  overrideReview,
  ParkedGateMovedError,
} from '../override-review.js';
import {
  type ActContext,
  type ActOutcome,
  type ActTool,
  type ActToolDefinition,
  actTool,
  type Gathered,
} from './act-tools.js';

// ── what every tool here reads ──────────────────────────────────────────────

export async function changeRequestOf(changeRequestId: string): Promise<ChangeRequest> {
  const cr = await getChangeRequestService().findById(changeRequestId);
  if (cr === null) throw notFound('ChangeRequest', changeRequestId);
  return cr;
}

// The change request in its customer's open work, read fresh; null when it is not in flight.
async function inFlightOf(
  cr: ChangeRequest,
  viewer: Viewer,
): Promise<InFlightChangeRequestItem | null> {
  const customerId = await getOrgDirectory().customerOfRepository(cr.repositoryId);
  if (customerId === null) return null;
  const { view } = await getInFlightService().of(customerId, viewer);
  return (
    view.items.find(
      (i): i is InFlightChangeRequestItem => i.type === 'change_request' && i.id === cr.id,
    ) ?? null
  );
}

export async function factsOfCr(cr: ChangeRequest, viewer: Viewer): Promise<CrFacts | null> {
  const item = await inFlightOf(cr, viewer);
  return item === null ? null : factsOf(item);
}

export const subjectOf = (cr: ChangeRequest) => ({ kind: 'change_request' as const, id: cr.id });

// The workflow run the change request is in now: an approval made on one run goes STALE on
// another. Null for a draft, a closed change request, or a run that cannot be described.
async function runIdOf(cr: ChangeRequest): Promise<string | null> {
  if (cr.status === 'draft' || isTerminalCrStatus(cr.status)) return null;
  try {
    const health = await getWorkflowEngine().health(workflowIdFor(cr.id));
    return health.runId;
  } catch (error) {
    crLogger(cr.id).warn({ err: error }, 'agent_interface.run_id_unreadable');
    return null;
  }
}

// The exact parked gate from the durable projection, as overrideReview reads it.
// No workflow query or record-recency inference is involved.
interface LiveGate {
  stepIndex: number;
  phaseId: string | null;
  producer: string;
  activityRecordIds: string[];
  closer?: PhaseCloserBlock;
}

async function liveGateOf(cr: ChangeRequest): Promise<LiveGate | null> {
  const view = await readCrStateView(cr.id);
  return view?.parkedGate ?? null;
}

// What `read` answers, or null when it throws. A refusal the CR routes answer below 500 (a redo
// that would be refused, no design revision yet) is an expected null and logged at debug; anything
// else is a failure the null hides, logged at warn.
async function orNull<T>(
  changeRequestId: string,
  what: string,
  read: () => Promise<T>,
): Promise<T | null> {
  try {
    return await read();
  } catch (error) {
    const log = crLogger(changeRequestId, { read: what });
    if (toHttpError(error).statusCode < 500)
      log.debug({ err: error }, 'agent_interface.read_refused');
    else log.warn({ err: error }, 'agent_interface.read_failed');
    return null;
  }
}

// The ticket of the change request, or a 404 when it has none. Only a real not-found is a 404: a
// database error, or anything else, is logged and thrown as it is (a 500, not "not found").
async function ticketOrNotFound(
  changeRequestId: string,
  ticketId: string,
  tool: string,
): Promise<InteractiveTicketRow> {
  try {
    return await ticketOnChangeRequest(changeRequestId, ticketId);
  } catch (error) {
    if (error instanceof InteractiveTicketNotFoundError)
      throw notFound('InteractiveTicket', ticketId, error);
    crLogger(changeRequestId, { tool, ticketId }).error(
      { err: error },
      'agent_interface.ticket_read_failed',
    );
    throw error;
  }
}

// ── the target: a ticket or the parked gate ─────────────────────────────────

// What the ticket asks of a person, as the in-flight rule names it (`rules/ticket.ts`).
// `ask`: a run asked the person (05-asking-the-person) — a person answers it on the CR page.
type TicketRole = 'review' | 'task' | 'session' | 'editor' | 'ask';

function roleOf(ticket: InteractiveTicketRow): TicketRole {
  if (ticket.kind === 'ask') return 'ask';
  if (ticket.kind === 'auto_session') return 'session';
  if (ticket.kind === 'user_session') return 'editor';
  return activityTypeDefinition(ticket.activityType)?.role === 'reviewer' ? 'review' : 'task';
}

type Target =
  | { kind: 'ticket'; ticket: InteractiveTicketRow; role: TicketRole }
  | { kind: 'gate'; gate: LiveGate | null }
  | { kind: 'none'; cause: string };

interface TargetArgs {
  ticketId?: string | undefined;
  gate?: ParkedGateRef | undefined;
}

const TICKET_CAUSES = new Set(['ticket_review', 'ticket_task', 'ticket_session', 'ticket_editor']);

async function ticketTarget(cr: ChangeRequest, ticketId: string): Promise<Target> {
  const ticket = await getInteractiveTicketService().findById(ticketId);
  if (ticket?.changeRequestId !== cr.id) throw notFound('InteractiveTicket', ticketId);
  return { kind: 'ticket', ticket, role: roleOf(ticket) };
}

// The ticket or gate named; neither, the one the cause names. `gates: false` (answer_ticket)
// takes tickets only.
async function targetOf(
  cr: ChangeRequest,
  facts: CrFacts | null,
  args: TargetArgs,
  gates = true,
): Promise<Target> {
  if (args.ticketId !== undefined && args.gate !== undefined) {
    throw badRequest('Name a ticket (`ticketId`) or a gate (`gate`), not both.');
  }
  if (args.ticketId !== undefined) return ticketTarget(cr, args.ticketId);
  if (args.gate !== undefined && gates) return { kind: 'gate', gate: await liveGateOf(cr) };
  const cause = facts?.cause ?? null;
  if (cause !== null && TICKET_CAUSES.has(cause.kind) && 'ticketId' in cause.identity) {
    return ticketTarget(cr, cause.identity.ticketId);
  }
  if (cause?.kind === 'gate_parked' && gates) {
    return { kind: 'gate', gate: await liveGateOf(cr) };
  }
  return { kind: 'none', cause: cause?.kind ?? facts?.state ?? cr.status };
}

// The target as the fingerprint holds it.
function targetFacts(target: Target): Record<string, unknown> | null {
  switch (target.kind) {
    case 'ticket': {
      return {
        kind: 'ticket',
        ticketId: target.ticket.id,
        activityRecordId: target.ticket.activityRecordId,
        activityType: target.ticket.activityType,
      };
    }
    case 'gate': {
      const { gate } = target;
      return gate === null
        ? { kind: 'gate', gate: null }
        : {
            kind: 'gate',
            stepIndex: gate.stepIndex,
            phaseId: gate.phaseId,
            producer: gate.producer,
            activityRecordIds: gate.activityRecordIds.toSorted((a, b) => a.localeCompare(b)),
            ...(gate.closer !== undefined && { closer: gate.closer }),
          };
    }
    case 'none': {
      return null;
    }
  }
}

// What the stored fingerprint says the target was.
interface StoredTarget {
  kind?: string;
  ticketId?: string;
  stepIndex?: number;
  phaseId?: string | null;
  producer?: string;
  activityRecordIds?: string[];
  closer?: PhaseCloserBlock;
}

function targetIn(facts: Record<string, unknown>): StoredTarget | null {
  const target = facts['target'];
  return target !== null && typeof target === 'object' ? target : null;
}

// The target the act was approved on, from the fingerprint just compared.
const gatheredTarget = (context: ActContext) => targetIn(context.gathered.facts);

const storedTargetOf = (execution: ApprovalExecution) => targetIn(execution.request.facts);

// ── refusals ────────────────────────────────────────────────────────────────

const SESSION_TICKET = (role: 'session' | 'editor', link: string | null) =>
  new HttpError(
    409,
    'SESSION_TICKET',
    role === 'session'
      ? 'The ticket waits for a person in a hosted session: only they decide it there.'
      : 'The ticket waits for a person working in their own editor: only they decide it there.',
    { link },
    {
      retriable: false,
      remediation:
        link === null
          ? `hand the operator the ${role} link, or cancel_session`
          : `hand the operator the ${role} link (${link}), or cancel_session`,
    },
  );

// A run's question to the person: not a decision. `answer_ask` answers it, on the person's card.
const ASK_TICKET = (link: string | null) =>
  new HttpError(
    409,
    'ASK_TICKET',
    "It is the agent's question to a person: answer it with answer_ask, approved by them, or on the CR page.",
    { link },
    {
      retriable: false,
      remediation:
        link === null
          ? "call answer_ask with the person's answer, or hand them the change request's page"
          : `call answer_ask with the person's answer, or hand them the change request's page (${link})`,
    },
  );

// What each role's call needs the ticket to offer (_plans/next-actions.md 5.2): a review's
// approve or reject, a task's mark done.
const OFFER_OF_ROLE: Partial<Record<TicketRole, readonly string[]>> = {
  review: ['approve', 'reject'],
  task: ['mark_done'],
};

// A call-time check of the target: refused at once, before any request is filed. Whether the call
// is one the ticket takes is the ticket subject's offers, never a reading of its kind here.
async function checkTicket(
  target: Extract<Target, { kind: 'ticket' }>,
  facts: CrFacts | null,
  allowed: readonly TicketRole[],
): Promise<void> {
  const { ticket, role } = target;
  if (ticket.status !== 'pending') throw new TicketNotPendingError(ticket.id, ticket.status);
  if (role === 'ask') throw ASK_TICKET(facts?.nextAction.link ?? null);
  if (role === 'session' || role === 'editor') {
    throw SESSION_TICKET(role, facts?.nextAction.link ?? null);
  }
  if (isDesignReviewContract(activityTypeDefinition(ticket.activityType)?.structuredContract)) {
    throw new HttpError(
      409,
      'DESIGN_REVIEW_TICKET',
      `Ticket ${ticket.id} is a design review (${ticket.activityType}): it takes a structured verdict on the revision under review — call design_review_verdict.`,
      undefined,
      { retriable: false, remediation: 'call design_review_verdict on it' },
    );
  }
  const { offers: offered } = await getNextActions().offers({
    type: TICKET_SUBJECT,
    id: ticket.id,
  });
  const wanted = new Set(
    allowed.flatMap((one) => new Map(Object.entries(OFFER_OF_ROLE)).get(one) ?? []),
  );
  if (!offered.some((offer) => wanted.has(offer.kind))) {
    throw new HttpError(
      409,
      'NOT_A_TASK',
      `Ticket ${ticket.id} is a review (${ticket.activityType}): approve or reject it.`,
      undefined,
      { retriable: false, remediation: 'call approve or reject on it' },
    );
  }
}

function checkGate(
  cr: ChangeRequest,
  target: Extract<Target, { kind: 'gate' }>,
  named?: ParkedGateRef,
): LiveGate {
  const { gate } = target;
  if (gate === null) throw new CrNotControllableError(cr.id, 'not-parked-on-a-review');
  if (
    named !== undefined &&
    (named.stepIndex !== gate.stepIndex ||
      named.phaseId !== gate.phaseId ||
      (named.activityRecordId !== undefined &&
        named.activityRecordId !== gate.closer?.activityRecordId))
  ) {
    throw new ParkedGateMovedError(cr.id, named, gateRef(gate));
  }
  return gate;
}

function nothingHere(
  cr: ChangeRequest,
  target: Extract<Target, { kind: 'none' }>,
  what: string,
): never {
  throw new CrNotControllableError(
    cr.id,
    `nothing to ${what}: it waits on no ticket or parked review gate (${target.cause})`,
  );
}

const refused = (says: string): ActOutcome => ({ status: 'refused', says, output: null });

// A service's refusal at act time: a moved gate or revision is STALE (nothing done); every refusal
// the CR routes answer 4xx is `refused` (nothing done, the request fails saying why); anything else
// is thrown on, for the approval service's effect check.
export function refusalOf(error: unknown): ActOutcome {
  if (error instanceof ParkedGateMovedError) {
    throw new ApprovalStaleError(
      { gate: error.expected },
      { gate: error.actual },
      `${error.message}; nothing was done.`,
    );
  }
  if (error instanceof StaleRevisionError) {
    throw new ApprovalStaleError(
      { revisionId: error.submitted },
      { revisionId: error.current },
      `${error.message}; nothing was done.`,
    );
  }
  if (error instanceof TicketNotReconciledError) {
    const why = error.reasons.length === 0 ? '' : `: ${error.reasons.join('; ')}`;
    return refused(`The verdict was refused (${error.state})${why}.`);
  }
  if (error instanceof InteractiveTicketNotFoundError) return refused(error.message);
  const http = toHttpError(error);
  if (http.statusCode < 500) return refused(http.message);
  throw error;
}

export async function attempt(run: () => Promise<ActOutcome>): Promise<ActOutcome> {
  try {
    return await run();
  } catch (error) {
    return refusalOf(error);
  }
}

// ── effects, for the recovery of an interrupted approved run ────────────────

// A ticket decided under this execution: the ticket-decision service records the execution id on
// the ticket's activity record (`outputData.ticketDecision`) once the verdict is committed.
async function ticketDecidedBy(ticketId: string, executionId: string): Promise<ApprovalEffect> {
  const ticket = await getInteractiveTicketService().findById(ticketId);
  if (ticket === null) return { status: 'not_done' };
  const out = await getArtifactPersister().readOutputData(ticket.activityRecordId);
  const recorded = out?.['ticketDecision'] as
    | { ticketId?: string; executionId?: string; outcome?: string }
    | null
    | undefined;
  return recorded?.ticketId === ticketId && recorded.executionId === executionId
    ? { status: 'done', output: { ticketId, outcome: recorded.outcome ?? null, reused: true } }
    : { status: 'not_done' };
}

async function redoFiledBy(executionId: string): Promise<ApprovalEffect> {
  const filed = await getRedoRequests().findByExecutionId(executionId);
  return filed === null
    ? { status: 'not_done' }
    : { status: 'done', output: { requestNumber: filed.number, stepIndex: filed.stepIndex } };
}

// Whether the override of the gate the request was made on already happened. `overrideReview`
// commits `override.md` beside every last-cycle reviewer's verdict, then signals; the workflow
// records `cr.gate.overridden`. Done when the run recorded an override of that gate since the
// request was made, or when every `override.md` is committed and the run is no longer parked on
// that gate (it went on). The files committed while the run still waits there are a run cut off
// before its signal: `not_done`, and the run again re-checks the gate and signals.
// A closer requires the matching workflow event: Resume can move past an old
// acceptance file without having accepted it, so its files never prove the effect.
async function overrideEffect(
  execution: ApprovalExecution,
  target: StoredTarget,
): Promise<ApprovalEffect> {
  const crId = execution.request.subject.id;
  const { stepIndex, producer } = target;
  const phaseId = target.phaseId ?? null;
  if (stepIndex === undefined || producer === undefined) return { status: 'not_done' };
  const done = { status: 'done' as const, output: { stepIndex, phaseId, recovered: true } };
  const snapshot = await getCrSnapshotService().getSnapshot(crId, null);
  const since = execution.request.createdAt.getTime();
  const recorded = snapshot?.gateOverrides.some(
    (o) =>
      o.stepIndex === stepIndex &&
      o.phaseId === phaseId &&
      o.closer?.activityRecordId === target.closer?.activityRecordId &&
      new Date(o.occurredAt).getTime() >= since,
  );
  if (recorded === true) return done;
  if (target.closer !== undefined) return { status: 'not_done' };

  const cr = await getChangeRequestService().findById(crId);
  if (cr === null) return { status: 'not_done' };
  const gate = {
    stepIndex,
    phaseId,
    producer,
    activityRecordIds: target.activityRecordIds ?? [],
  };
  // The gate's ids pick; only the current run's records (activity-data-model 5.1).
  const records = await currentRunRecordsOf(crId);
  const keys = lastCycleReviewerStepKeys(gate, records);
  if (keys.length === 0) return { status: 'not_done' };
  const git = getGitService();
  const files = await Promise.all(
    keys.map((key) =>
      git.readFile(cr.repositoryId, cr.id, stepFileRel(cr.crNumber, cr.slug, key, OVERRIDE_MD)),
    ),
  );
  if (files.includes(null)) return { status: 'not_done' };
  const live = await liveGateOf(cr);
  const stillThere = live?.stepIndex === stepIndex && live.phaseId === phaseId;
  return stillThere ? { status: 'not_done' } : done;
}

// The effect of a call on a ticket or a gate: the decision recorded, the redo filed, or the
// override made.
async function targetEffect(execution: ApprovalExecution): Promise<ApprovalEffect> {
  const target = storedTargetOf(execution);
  if (target?.kind === 'ticket' && typeof target.ticketId === 'string') {
    return ticketDecidedBy(target.ticketId, execution.executionId);
  }
  if (target?.kind === 'gate' && execution.request.tool === 'reject') {
    return redoFiledBy(execution.executionId);
  }
  if (target?.kind === 'gate' && execution.request.tool === 'approve') {
    return overrideEffect(execution, target);
  }
  return { status: 'not_done' };
}

// ── the gated tool: checked at call time ────────────────────────────────────

// An act tool whose call is checked before its request is filed: `check` throws the refusal the
// agent gets at once — over HTTP, and before a conversation's card (the mechanism's `preflight`,
// shared by `run` and the catalog's `request`, 11-rogo-toolsets A2). The approved run does not
// repeat it — the fingerprint and the service do.
export function checked<S extends Parameters<typeof actTool>[0]['input']>(
  definition: ActToolDefinition<S>,
  check: (
    caller: ToolCaller,
    args: Parameters<ActToolDefinition<S>['gather']>[1],
    viewer: Viewer,
  ) => Promise<void>,
): ActTool {
  return actTool({ ...definition, preflight: check });
}

// ── redo helpers ────────────────────────────────────────────────────────────

interface RedoAsk {
  activityType: string;
  phaseId?: string | undefined;
}

// The preview of a redo, read as the redo resolves it; null when the redo would be refused.
const previewOf = (cr: ChangeRequest, ask: RedoAsk): Promise<RedoPreview | null> =>
  orNull(cr.id, 'redo_preview', () => redoPreview(cr.id, ask.activityType, ask.phaseId));

// What the redo drops of finished work, in a sentence, for the card (_plans/cr-assist-tool-limits.md,
// 6.2), as `retry_step` has it: in the facts, so the fingerprint covers it — an approval is for the
// loss it was shown. Null when it drops nothing, or the preview could not be read.
function dropFacts(preview: RedoPreview | null): { drops: string | null } {
  return { drops: preview === null ? null : whatARetryDrops(preview) };
}

// Approved, a redo is a request the workflow runs (6.3): the card says so.
const REDO_FILED = ' Approved, it files a redo request, which its workflow runs.';

// The card's sentence for the drops in `facts`; '' when there are none.
function dropsSentence(facts: Record<string, unknown>): string {
  const drops = facts['drops'];
  return typeof drops === 'string' ? ` ${drops}` : '';
}

function redoFacts(preview: RedoPreview | null): Record<string, unknown> {
  return {
    redoTarget: preview?.target ?? null,
    previewToken: preview?.previewToken ?? null,
  };
}

// A redo's facts and what it drops (6.2).
function redoAndDrops(preview: RedoPreview | null): Record<string, unknown> {
  return { ...redoFacts(preview), ...dropFacts(preview) };
}

function redone(result: RedoResult, what: string): ActOutcome {
  return {
    status: result.reused === true ? 'reused' : 'done',
    says:
      result.reused === true
        ? `This redo was already filed as redo #${String(result.requestNumber)}; nothing was sent again.`
        : `Redo #${String(result.requestNumber)} ${what} was filed; its workflow acts next: it runs the redo.`,
    output: result,
  };
}

// The redo, bound to the preview it was approved on (the fingerprint's `previewToken`): a preview
// that moved since is refused PREVIEW_CHANGED by the redo itself. The run it replaces is the one
// the change request is on as it acts (`redoFromStep` reads it); one that moved since the request
// was made is already STALE on the fingerprint's `runId`.
async function redoBound(
  changeRequestId: string,
  ask: RedoAsk & {
    instructions?: string | undefined;
    updateBase?: boolean | undefined;
    currentDefinition?: boolean | undefined;
  },
  context: ActContext,
): Promise<RedoResult> {
  const token = context.gathered.facts['previewToken'];
  return redoFromStep(
    changeRequestId,
    {
      activityType: ask.activityType,
      ...(ask.phaseId !== undefined && { phaseId: ask.phaseId }),
      ...(ask.instructions !== undefined && { instructions: ask.instructions }),
      ...(ask.updateBase !== undefined && { updateBase: ask.updateBase }),
      ...(ask.currentDefinition !== undefined && { currentDefinition: ask.currentDefinition }),
      ...(typeof token === 'string' && { previewToken: token }),
    },
    context.by,
    context.audit,
  );
}

// A redo the agent asks for: refused at once when the redo would be (its own refusals), and when
// the preview it saw is no longer the one a redo would replace.
async function checkRedo(cr: ChangeRequest, ask: RedoAsk, previewToken?: string): Promise<void> {
  const preview = await redoPreview(cr.id, ask.activityType, ask.phaseId);
  if (previewToken !== undefined && previewToken !== preview.previewToken) {
    throw new RedoPreviewChangedError(preview);
  }
}

// ── approve / reject ────────────────────────────────────────────────────────

async function gatherDecision(
  changeRequestId: string,
  args: TargetArgs,
  redoOnGate: boolean,
  viewer: Viewer,
): Promise<Gathered> {
  const cr = await changeRequestOf(changeRequestId);
  const facts = await factsOfCr(cr, viewer);
  const target = await targetOf(cr, facts, args);
  const gate = target.kind === 'gate' ? target.gate : null;
  const redo =
    redoOnGate && gate !== null
      ? redoFacts(
          await previewOf(cr, {
            activityType: gate.producer,
            ...(gate.phaseId !== null && { phaseId: gate.phaseId }),
          }),
        )
      : {};
  return {
    subject: subjectOf(cr),
    facts: {
      changeRequestId: cr.id,
      runId: await runIdOf(cr),
      target: targetFacts(target),
      ...redo,
    },
    policyFacts: { cr: facts },
  };
}

function ticketDecided(
  outcome: string,
  decided: Awaited<ReturnType<typeof decideTicket>>,
): ActOutcome {
  return {
    status: decided.reused ? 'reused' : 'done',
    says: decided.reused
      ? `Ticket ${decided.ticket.id} was already ${outcome} under this execution; nothing was delivered again.`
      : `Ticket ${decided.ticket.id} was ${outcome}; the step goes on.`,
    output: {
      ticketId: decided.ticket.id,
      outcome: decided.ticket.outcome,
      sha: decided.sha,
      reused: decided.reused,
    },
  };
}

const approve = checked(
  {
    name: 'approve',
    description:
      'Approve what holds the change request: a pending review or task ticket (`ticketId`, or the cause’s), or the review or phase-closer gate it is parked on (`gate`, or the cause’s). A closer approval accepts its blocked steps or unreadable statuses and carries on; a review approval overrides the review. Always asks a person first (your editor asks you before it runs); approved, it is applied once, unless the ticket, gate or closer attempt moved meanwhile (STALE). A hosted or editor session’s ticket is decided by the person in it: hand them the link, or cancel_session.',
    input: approveInputSchema,
    gather: (_system, args, viewer: Viewer) =>
      gatherDecision(args.changeRequestId, args, false, viewer),
    async act(args, context) {
      const target = gatheredTarget(context);
      return attempt(async () => {
        if (target?.kind === 'ticket' && target.ticketId !== undefined) {
          const decided = await decideTicket({
            changeRequestId: args.changeRequestId,
            ticketId: target.ticketId,
            outcome: 'approved',
            ...(args.comments !== undefined && { comments: args.comments }),
            ...(args.payload !== undefined && { payload: args.payload }),
            by: context.by,
            audit: context.audit,
            executionId: context.executionId,
          });
          return ticketDecided('approved', decided);
        }
        if (target?.kind === 'gate' && target.stepIndex !== undefined) {
          const result = await overrideReview(
            args.changeRequestId,
            args.reason,
            actorId(context.by),
            context.audit,
            {
              stepIndex: target.stepIndex,
              phaseId: target.phaseId ?? null,
              ...(target.closer !== undefined && {
                activityRecordId: target.closer.activityRecordId,
              }),
            },
          );
          return {
            status: 'done',
            says:
              target.closer === undefined
                ? `The review gate at step ${String(result.stepIndex)} was overridden; the run goes on past it.`
                : `The blocked steps at step ${String(result.stepIndex)} were accepted; the run carries on.`,
            output: result,
          };
        }
        return refused('It waits on no ticket or parked review gate; nothing was approved.');
      });
    },
    effectOf: (_args, execution) => targetEffect(execution),
    describe: (args) => {
      if (args.ticketId !== undefined) {
        return `Approve ticket ${args.ticketId} of change request ${args.changeRequestId}.`;
      }
      if (args.gate !== undefined) {
        return `Accept the parked review or blocked steps at step ${String(args.gate.stepIndex)} of change request ${args.changeRequestId}: the run goes on past it.`;
      }
      return `Approve what change request ${args.changeRequestId} waits on (its ticket, review, or blocked phase steps).`;
    },
  },
  async (_system, args, viewer) => {
    const cr = await changeRequestOf(args.changeRequestId);
    const facts = await factsOfCr(cr, viewer);
    const target = await targetOf(cr, facts, args);
    if (target.kind === 'ticket') await checkTicket(target, facts, ['review', 'task']);
    else if (target.kind === 'gate') checkGate(cr, target, args.gate);
    else nothingHere(cr, target, 'approve');
  },
);

const reject = checked(
  {
    name: 'reject',
    description:
      'Reject what holds the change request: a pending review or task ticket (`ticketId`, or the cause’s; `comments` required — the producer’s notes), or the review or phase-closer gate it is parked on (`gate`, or the cause’s) — which redoes the work from the gate’s producer step, `comments` its instructions. Rejecting blocked phase steps redoes the developer. A gate’s reject never overrides it. Always asks a person first (your editor asks you before it runs); approved, it is applied once, unless the ticket, gate, closer attempt or redo preview moved meanwhile (STALE).',
    input: rejectInputSchema,
    gather: (_system, args, viewer: Viewer) =>
      gatherDecision(args.changeRequestId, args, true, viewer),
    async act(args, context) {
      const target = gatheredTarget(context);
      return attempt(async () => {
        if (target?.kind === 'ticket' && target.ticketId !== undefined) {
          const decided = await decideTicket({
            changeRequestId: args.changeRequestId,
            ticketId: target.ticketId,
            outcome: 'rejected',
            ...(args.comments !== undefined && { comments: args.comments }),
            by: context.by,
            audit: context.audit,
            executionId: context.executionId,
          });
          return ticketDecided('rejected', decided);
        }
        if (target?.kind === 'gate' && target.producer !== undefined) {
          const { producer, phaseId } = target;
          const result = await redoBound(
            args.changeRequestId,
            {
              activityType: producer,
              ...(phaseId != null && { phaseId }),
              ...(args.comments !== undefined && { instructions: args.comments }),
            },
            context,
          );
          return redone(result, `from ${producer}, the gate's producer,`);
        }
        return refused('It waits on no ticket or parked review gate; nothing was rejected.');
      });
    },
    effectOf: (_args, execution) => targetEffect(execution),
    describe: (args) => {
      if (args.ticketId !== undefined) {
        return `Reject ticket ${args.ticketId} of change request ${args.changeRequestId}, with comments.`;
      }
      if (args.gate !== undefined) {
        return `Reject the review gate at step ${String(args.gate.stepIndex)} of change request ${args.changeRequestId}: redo the work from its producer step.`;
      }
      return `Reject what change request ${args.changeRequestId} waits on (its ticket, or redo its parked review gate from the producer).`;
    },
  },
  async (_system, args, viewer) => {
    const cr = await changeRequestOf(args.changeRequestId);
    const facts = await factsOfCr(cr, viewer);
    const target = await targetOf(cr, facts, args);
    if (target.kind === 'ticket') {
      await checkTicket(target, facts, ['review', 'task']);
      if (args.comments === undefined) {
        throw badRequest(
          'A rejected ticket needs `comments`: the producer gets nothing to act on.',
        );
      }
    } else if (target.kind === 'gate') {
      const gate = checkGate(cr, target, args.gate);
      await checkRedo(cr, {
        activityType: gate.producer,
        ...(gate.phaseId !== null && { phaseId: gate.phaseId }),
      });
    } else {
      nothingHere(cr, target, 'reject');
    }
  },
);

// ── answer_ticket ───────────────────────────────────────────────────────────

const answerTicket = checked(
  {
    name: 'answer_ticket',
    description:
      'Answer a task ticket (`ticketId`, or the cause’s): mark the person’s part done, with what was done (`comments`) and, for a structured step, its result (`payload`) — the web’s Done. Always asks a person first (your editor asks you before it runs); approved, it is delivered once.',
    input: answerTicketInputSchema,
    async gather(_system, args, viewer: Viewer) {
      const cr = await changeRequestOf(args.changeRequestId);
      const facts = await factsOfCr(cr, viewer);
      const target = await targetOf(cr, facts, args, false);
      return {
        subject: subjectOf(cr),
        facts: { changeRequestId: cr.id, runId: await runIdOf(cr), target: targetFacts(target) },
        policyFacts: { cr: facts },
      };
    },
    async act(args, context) {
      const ticketId = gatheredTarget(context)?.ticketId;
      if (ticketId === undefined)
        return refused('It waits on no task ticket; nothing was answered.');
      return attempt(async () =>
        ticketDecided(
          'answered',
          await decideTicket({
            changeRequestId: args.changeRequestId,
            ticketId,
            outcome: 'completed',
            ...(args.comments !== undefined && { comments: args.comments }),
            ...(args.payload !== undefined && { payload: args.payload }),
            by: context.by,
            audit: context.audit,
            executionId: context.executionId,
          }),
        ),
      );
    },
    effectOf: (_args, execution) => targetEffect(execution),
    describe: (args) =>
      `Answer the task ticket ${args.ticketId ?? 'it waits on'} of change request ${args.changeRequestId}: mark it done.`,
  },
  async (_system, args, viewer) => {
    const cr = await changeRequestOf(args.changeRequestId);
    const facts = await factsOfCr(cr, viewer);
    const target = await targetOf(cr, facts, args, false);
    if (target.kind === 'ticket') await checkTicket(target, facts, ['task']);
    else throw new CrNotControllableError(cr.id, 'nothing to answer: it waits on no task ticket');
  },
);

// ── answer_ask ──────────────────────────────────────────────────────────────

// The ask named, or the one the change request waits on: asked, on a pending ticket.
async function pendingAskOf(changeRequestId: string, askId?: string): Promise<PersonAskView> {
  const asks = await getPersonAskService().list(changeRequestId);
  const waiting = asks.filter((ask) => ask.ticketStatus === 'pending');
  const ask =
    askId === undefined ? waiting.at(-1) : asks.find((candidate) => candidate.id === askId);
  if (ask === undefined) {
    throw new CrNotControllableError(
      changeRequestId,
      askId === undefined
        ? "nothing to answer: it waits on no agent's question"
        : `no ask ${askId} on this change request`,
    );
  }
  if (ask.ticketStatus !== 'pending')
    throw new TicketNotPendingError(ask.ticketId ?? ask.id, ask.ticketStatus ?? 'none');
  return ask;
}

// The ask's items as the agent needs them to answer: each id, what it asks, its options.
function askItemsWords(ask: PersonAskView): string {
  return ask.items
    .map(({ item }) =>
      item.kind === 'question'
        ? `${item.id} (question): ${item.question} — options: ${item.options
            .map((o) => `${o.id} "${o.label}"${o.recommended === true ? ' (recommended)' : ''}`)
            .join(', ')}; or {text} in the person's words, or {useRecommendation: true}`
        : `${item.id} (task): ${item.task} — {done: true, note?} or {done: false, note}`,
    )
    .join('\n');
}

const answerAsk = checked(
  {
    name: 'answer_ask',
    description:
      "Answer the agent's question to the person (an `ask` ticket: the change request waits for a person to answer it), as the CR page's answer form does: one answer per item (`answers[].itemId`; a question takes `{optionId}`, `{text}` or `{useRecommendation: true}`, a task `{done, note}`). `askId` names the ask; omitted, the one it waits on — a call with wrong items is refused with the ask's items listed. Always asks a person first (your editor asks you before it runs); approved, it is their answer, delivered once, and the run resumes.",
    input: answerAskInputSchema,
    async gather(_system, args, viewer: Viewer) {
      const cr = await changeRequestOf(args.changeRequestId);
      const ask = await pendingAskOf(cr.id, args.askId);
      return {
        subject: subjectOf(cr),
        facts: {
          changeRequestId: cr.id,
          runId: await runIdOf(cr),
          askId: ask.id,
          ticketId: ask.ticketId,
          activityType: ask.activityType,
          answers: args.answers,
        },
        policyFacts: { cr: await factsOfCr(cr, viewer) },
      };
    },
    async act(args, context) {
      const askId = context.gathered.facts['askId'];
      if (typeof askId !== 'string')
        return refused('It waits on no question; nothing was answered.');
      if (context.by.kind !== 'person_via_model') {
        return refused("Only a person answers the agent's question; nothing was answered.");
      }
      // The person who approved the card answers; their own model's call, their own sub.
      const by = context.audit.approvedBy ?? context.by.sub;
      return attempt(async () => {
        const result = await getPersonAskService().answer({
          changeRequestId: args.changeRequestId,
          askId,
          answers: args.answers,
          by,
        });
        return {
          status: 'done',
          says: result.delivered
            ? "The agent's question was answered; the step resumes."
            : "The agent's question was answered; the answer is saved and delivered shortly.",
          output: { askId, delivered: result.delivered },
        };
      });
    },
    effectOf: async (_args, execution) => {
      const facts = execution.request.facts as { changeRequestId?: unknown; askId?: unknown };
      if (typeof facts.changeRequestId !== 'string' || typeof facts.askId !== 'string') {
        return { status: 'not_done' };
      }
      const ask = await getPersonAskService().view(facts.changeRequestId, facts.askId);
      return ask.answers === null
        ? { status: 'not_done' }
        : { status: 'done', output: { askId: ask.id, delivered: ask.ticketStatus !== 'pending' } };
    },
    describe: (args, facts) =>
      `Answer the agent's question${
        typeof facts['activityType'] === 'string' ? ` at ${facts['activityType']}` : ''
      } on change request ${args.changeRequestId}: ${args.answers
        .map(({ itemId, answer }) => `${itemId} → ${answerWords(answer)}`)
        .join('; ')}.`,
  },
  async (caller, args) => {
    if (caller.kind !== 'person_via_model') {
      throw new HttpError(403, 'PERSON_ONLY', "A person answers the agent's question", undefined, {
        retriable: false,
        remediation: "hand the operator the change request's page",
      });
    }
    const ask = await pendingAskOf(args.changeRequestId, args.askId);
    const problems = answerProblems(ask.items, args.answers);
    if (problems.length > 0) {
      throw new HttpError(
        422,
        'INVALID_ANSWERS',
        `Answer every item: ${problems.join('; ')}. The ask's items:\n${askItemsWords(ask)}`,
        undefined,
        { retriable: true, remediation: 'call answer_ask again with one valid answer per item' },
      );
    }
  },
);

function answerWords(answer: PersonAskAnswer): string {
  if ('optionId' in answer) return `option ${answer.optionId}`;
  if ('text' in answer) {
    const cut = answer.text.length > 200;
    const text = cut ? answer.text.slice(0, 200) : answer.text;
    return cut ? `"${text}…"` : `"${text}"`;
  }
  if ('useRecommendation' in answer) return 'the recommendation';
  if (!answer.done) return `not done ("${answer.note}")`;
  return answer.note === undefined ? 'done' : `done ("${answer.note}")`;
}

// ── redo_from_step ──────────────────────────────────────────────────────────

const redoFromStepTool = checked(
  {
    name: 'redo_from_step',
    description:
      'Redo the change request from one step (`activityType`; `implementation` for the whole build; `phaseId` for a phase’s own step), with optional instructions and an update from its base; `currentDefinition` runs it on today’s CR definition instead of the one frozen at its start. Pass the `previewToken` redo_preview gave. Always asks a person first (your editor asks you before it runs); approved, it is filed once, unless what it replaces moved meanwhile (STALE). To drop one step of the plan, `skip_step` — not a redo.',
    input: redoFromStepInputSchema,
    async gather(_system, args, viewer: Viewer) {
      const cr = await changeRequestOf(args.changeRequestId);
      return {
        subject: subjectOf(cr),
        facts: {
          changeRequestId: cr.id,
          runId: await runIdOf(cr),
          activityType: args.activityType,
          phaseId: args.phaseId ?? null,
          ...redoAndDrops(await previewOf(cr, args)),
        },
        policyFacts: { cr: await factsOfCr(cr, viewer) },
      };
    },
    async act(args, context) {
      return attempt(async () =>
        redone(await redoBound(args.changeRequestId, args, context), `from ${args.activityType}`),
      );
    },
    effectOf: (_args, execution) => redoFiledBy(execution.executionId),
    describe: (args, facts) =>
      `Redo change request ${args.changeRequestId} from ${args.activityType}${
        args.phaseId === undefined ? '' : ` in phase ${args.phaseId}`
      }${args.updateBase === true ? ', updated from its base' : ''}${
        args.currentDefinition === true ? ', on today’s definition' : ''
      }.${dropsSentence(facts)}${REDO_FILED}`,
  },
  async (_system, args) => {
    const cr = await changeRequestOf(args.changeRequestId);
    await checkRedo(cr, args, args.previewToken);
  },
);

// ── cancel_session ──────────────────────────────────────────────────────────

const cancelSession = checked(
  {
    name: 'cancel_session',
    description:
      'End the hosted session (or the editor session) of a pending ticket. The ticket stays pending and can be opened again. Always asks a person first (your editor asks you before it runs).',
    input: cancelSessionInputSchema,
    async gather(_system, { changeRequestId, ticketId }, viewer: Viewer) {
      const cr = await changeRequestOf(changeRequestId);
      const ticket = await ticketOrNotFound(cr.id, ticketId, 'cancel_session');
      return {
        subject: subjectOf(cr),
        facts: {
          changeRequestId: cr.id,
          ticketId: ticket.id,
          activityRecordId: ticket.activityRecordId,
          kind: ticket.kind,
          status: ticket.status,
        },
        policyFacts: { cr: await factsOfCr(cr, viewer) },
      };
    },
    async act({ changeRequestId, ticketId }) {
      return attempt(async () => ({
        status: 'done',
        says: `The session of ticket ${ticketId} was ended; the ticket stays pending.`,
        output: await cancelTicketSession(changeRequestId, ticketId),
      }));
    },
    describe: ({ changeRequestId, ticketId }) =>
      `End the session of ticket ${ticketId} of change request ${changeRequestId}; the ticket stays pending.`,
  },
  async (_system, { changeRequestId, ticketId }) => {
    const ticket = await ticketOrNotFound(changeRequestId, ticketId, 'cancel_session');
    if (ticket.status !== 'pending') throw new TicketNotPendingError(ticket.id, ticket.status);
    if (ticket.kind === 'human') {
      throw new HttpError(
        409,
        'NO_SESSION',
        `Ticket ${ticket.id} is a person’s review or task, not a session.`,
        undefined,
        { retriable: false, remediation: 'approve, reject or answer_ticket it' },
      );
    }
  },
);

// ── design_review_verdict ───────────────────────────────────────────────────

const designReviewVerdictTool = checked(
  {
    name: 'design_review_verdict',
    description:
      'The structured design-review verdict on a design review ticket — approve, approve_with_conditions or revise — against the revision under review (`verdict.revisionId`). Always asks a person first (your editor asks you before it runs); approved, it is delivered once, unless the revision under review moved meanwhile (STALE).',
    input: designReviewVerdictInputSchema,
    async gather(_system, { changeRequestId, ticketId }, viewer: Viewer) {
      const cr = await changeRequestOf(changeRequestId);
      const ticket = await ticketOrNotFound(cr.id, ticketId, 'design_review_verdict');
      const revisions = await orNull(cr.id, 'design_revisions', () =>
        loadDesignRevisions(cr.id, designReviewProducerOfTicket(ticket.activityType)),
      );
      return {
        subject: subjectOf(cr),
        facts: {
          changeRequestId: cr.id,
          runId: await runIdOf(cr),
          ticketId: ticket.id,
          activityRecordId: ticket.activityRecordId,
          revisionId: revisions?.current.revisionId ?? null,
        },
        policyFacts: { cr: await factsOfCr(cr, viewer) },
      };
    },
    async act({ changeRequestId, ticketId, verdict }, context) {
      return attempt(async () => {
        const decided = await designReviewVerdict({
          changeRequestId,
          ticketId,
          verdict,
          by: context.by,
          audit: context.audit,
          executionId: context.executionId,
        });
        return {
          status: decided.reused ? 'reused' : 'done',
          says: decided.reused
            ? `The verdict on ticket ${ticketId} was already delivered under this execution; nothing was sent again.`
            : `The design review verdict (${decided.verdict}) on revision ${String(decided.revisionId)} was delivered.`,
          output: decided,
        };
      });
    },
    async effectOf({ ticketId }, execution) {
      return ticketDecidedBy(ticketId, execution.executionId);
    },
    describe: ({ changeRequestId, ticketId, verdict }) =>
      `Deliver the design review verdict "${verdict.verdict}" on revision ${String(verdict.revisionId)} for ticket ${ticketId} of change request ${changeRequestId}.`,
  },
  async (_system, { changeRequestId, ticketId, verdict }) => {
    const ticket = await ticketOrNotFound(changeRequestId, ticketId, 'design_review_verdict');
    if (ticket.status !== 'pending') throw new TicketNotPendingError(ticket.id, ticket.status);
    const { current } = await loadDesignRevisions(
      changeRequestId,
      designReviewProducerOfTicket(ticket.activityType),
    ).catch((error: unknown) => {
      // Only a CR with no design revision (or no CR) is a 404; a failed read is logged and thrown.
      if (toHttpError(error).statusCode !== 404) {
        crLogger(changeRequestId, { tool: 'design_review_verdict', ticketId }).error(
          { err: error },
          'agent_interface.design_revisions_failed',
        );
        throw error;
      }
      throw new HttpError(404, 'NO_DESIGN_REVISION', errorMessage(error));
    });
    if (verdict.revisionId !== current.revisionId) {
      throw new HttpError(
        409,
        'STALE_REVISION',
        new StaleRevisionError(verdict.revisionId, current.revisionId).message,
        { currentRevisionId: current.revisionId },
        { retriable: false, remediation: 'read the revision under review, then give its verdict' },
      );
    }
  },
);

// ── control: pause_cr, cancel_cr, restart_cr ────────────────────────────────

function controlTool(
  name: 'pause_cr' | 'cancel_cr',
  signal: Extract<ControlSignal, 'pause' | 'cancel'>,
): ActTool {
  const input = name === 'pause_cr' ? pauseCrInputSchema : cancelCrInputSchema;
  const done = signal === 'pause' ? 'paused' : 'cancelled';
  return checked(
    {
      name,
      description:
        signal === 'pause'
          ? 'Pause the change request at its next gate. Always asks a person first (your editor asks you before it runs).'
          : 'Cancel the change request: its workflow is cancelled (a draft is cancelled before it starts). Always asks a person first (your editor asks you before it runs).',
      input,
      async gather(_system, { changeRequestId }, viewer: Viewer) {
        const cr = await changeRequestOf(changeRequestId);
        return {
          subject: subjectOf(cr),
          facts: { changeRequestId: cr.id, runId: await runIdOf(cr) },
          policyFacts: { cr: await factsOfCr(cr, viewer) },
        };
      },
      async act({ changeRequestId }, { by, audit }) {
        return attempt(async () => ({
          status: 'done',
          says: `The change request was ${signal === 'pause' ? 'asked to pause at its next gate' : 'cancelled'}.`,
          output: await sendControlSignal(changeRequestId, signal, actorId(by), audit),
        }));
      },
      // Pause and cancel are idempotent; a change request already at the state is the effect.
      async effectOf({ changeRequestId }) {
        const cr = await getChangeRequestService().findById(changeRequestId);
        return cr?.status === done
          ? { status: 'done', output: { status: done } }
          : { status: 'not_done' };
      },
      describe: ({ changeRequestId }) =>
        `${signal === 'pause' ? 'Pause' : 'Cancel'} change request ${changeRequestId}.`,
    },
    async (_system, { changeRequestId }) => {
      const cr = await changeRequestOf(changeRequestId);
      if (isTerminalCrStatus(cr.status)) throw new CrNotControllableError(cr.id, cr.status);
      if (signal === 'pause' && cr.status === 'draft') {
        throw new CrNotControllableError(cr.id, 'not-started');
      }
    },
  );
}

// The activity a redo from the change request's first step names: an activity step's own type,
// a gate's producer, `implementation` for the build.
function firstStepActivity(steps: readonly WorkflowStepRow[]): string | null {
  const first = steps.at(0);
  if (first === undefined) return null;
  if (first.kind === 'activity') return first.activityType;
  if (first.kind === 'gate_cycle') return first.config.producerActivityType;
  return 'implementation';
}

async function firstStepOf(changeRequestId: string): Promise<string> {
  const definition = await getChangeRequestService().readDefinition(changeRequestId);
  const activityType = definition === null ? null : firstStepActivity(definition.cr.steps);
  if (activityType === null) {
    throw new CrNotControllableError(changeRequestId, 'definition-missing');
  }
  return activityType;
}

// A change request stranded on an older workflow version: started, but no state record. The
// redo cannot reach it; restart takes it back to a draft with its intake kept and starts it again.
async function strandedOf(cr: ChangeRequest): Promise<boolean> {
  return (cr.startedBy ?? null) !== null && (await getCrStateReader().read(cr.id)) === null;
}

async function restartStranded(
  changeRequestId: string,
  by: ActContext['by'],
  viewer: Viewer,
): Promise<ActOutcome> {
  return attempt(async () => ({
    status: 'done',
    says: 'It was on an older workflow version: it was restarted from the beginning on this one, its intake kept (instructions are not carried).',
    output: await restartStrandedCr(changeRequestId, by, viewer),
  }));
}

const restartCr = checked(
  {
    name: 'restart_cr',
    description:
      'Restart the change request: redo it from its first step, with optional instructions — its run (if one is open) is stopped and a new run starts at the first step on the latest target branch (its branch starts over at the head of the target branch on origin, so every step works on the code there now); everything runs again, its intake kept. Works on a running, parked, failed or cancelled change request; refused when it is completed, or once its worktree is gone. One stranded on an older workflow version (no state record) goes back to a draft with its intake kept and starts again from the beginning instead (instructions are not carried). Always asks a person first (your editor asks you before it runs); approved, it is done once, unless what it replaces moved meanwhile (STALE).',
    input: restartCrInputSchema,
    async gather(_system, { changeRequestId }, viewer: Viewer) {
      const cr = await changeRequestOf(changeRequestId);
      if (await strandedOf(cr)) {
        return {
          subject: subjectOf(cr),
          facts: { changeRequestId: cr.id, runId: await runIdOf(cr), stranded: true },
          policyFacts: { cr: await factsOfCr(cr, viewer) },
        };
      }
      const activityType = await orNull(cr.id, 'first_step', () => firstStepOf(cr.id));
      return {
        subject: subjectOf(cr),
        facts: {
          changeRequestId: cr.id,
          runId: await runIdOf(cr),
          activityType,
          ...redoAndDrops(activityType === null ? null : await previewOf(cr, { activityType })),
        },
        policyFacts: { cr: await factsOfCr(cr, viewer) },
      };
    },
    async act({ changeRequestId, instructions }, context, viewer: Viewer) {
      if (context.gathered.facts['stranded'] === true) {
        return restartStranded(changeRequestId, context.by, viewer);
      }
      const activityType = context.gathered.facts['activityType'];
      if (typeof activityType !== 'string') {
        return refused('Its definition names no first step; nothing was restarted.');
      }
      return attempt(async () =>
        redone(
          await redoBound(
            changeRequestId,
            // A restart runs every step again, so it runs them as they are today.
            {
              activityType,
              currentDefinition: true,
              ...(instructions !== undefined && { instructions }),
            },
            context,
          ),
          `from the first step (${activityType})`,
        ),
      );
    },
    // A stranded one's restart is done once it has a state record again; a redo, once filed. A
    // request filed before a failed one's restart was a redo (`failed` in its facts) is done once
    // a run replacing the one it failed in started.
    async effectOf({ changeRequestId }, execution) {
      if (execution.request.facts['failed'] === true) {
        const failedIn = execution.request.facts['runId'];
        const run = await getWorkflowEngine().describeRun(workflowIdFor(changeRequestId));
        return typeof failedIn === 'string' && run?.restartOf === failedIn
          ? { status: 'done', output: { changeRequestId, restarted: true } }
          : { status: 'not_done' };
      }
      if (execution.request.facts['stranded'] !== true) return redoFiledBy(execution.executionId);
      return (await getCrStateReader().read(changeRequestId)) === null
        ? { status: 'not_done' }
        : { status: 'done', output: { changeRequestId, restarted: true } };
    },
    describe: ({ changeRequestId }, facts) =>
      `Restart change request ${changeRequestId}: redo it from its first step.${dropsSentence(facts)}${
        facts['stranded'] === true ? '' : REDO_FILED
      }`,
  },
  async (_system, { changeRequestId }) => {
    const cr = await changeRequestOf(changeRequestId);
    if (await strandedOf(cr)) {
      await checkRestartable(cr.id);
      return;
    }
    await checkRedo(cr, { activityType: await firstStepOf(cr.id) });
  },
);

// By name, as `tools.ts` lists them.
export const TICKET_TOOLS = {
  approve,
  reject,
  answer_ticket: answerTicket,
  answer_ask: answerAsk,
  redo_from_step: redoFromStepTool,
  cancel_session: cancelSession,
  design_review_verdict: designReviewVerdictTool,
  pause_cr: controlTool('pause_cr', 'pause'),
  cancel_cr: controlTool('cancel_cr', 'cancel'),
  restart_cr: restartCr,
} as const satisfies Record<string, ActTool>;
