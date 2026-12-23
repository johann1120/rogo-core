import {
  CrProjectionUnavailableError,
  readCrStateView,
} from '../../core/pipeline/read-cr-state-view.js';
import { validatedCrProjection } from '../../core/state/validated-projection.js';
// The act tools the policy may let act alone (_plans/change-request-agent-interface.md, 3.4), on
// the shared mechanism (`act-tools.ts`). Each gathers its facts through the services its route
// calls, and acts through the same service:
//
//   reconcile_cr       `reconcileChangeRequest` (ticket reconciliation, from Rogo's store); the
//                      policy reads `committedDeliverables`, the same evaluation, read only.
//   retry_step         `redoFromStep` (the one redo, `CrRecovery.redoFrom`) on the failed step
//                      alone: its run is replaced by the next generation's, from that step. The
//                      policy reads the failed record's classification, the step's latest record,
//                      the automatic repeats from the redo rows, and where the redo lands in the
//                      frozen definition. Acting alone under `autoRetryExecutionId`, a repeat finds
//                      the redo it made and answers `reused`.
//   resume_cr          the Dispatcher's `resumeOne`; the policy reads `resumeCheck`.
//   start_ready_draft  the Dispatcher's `startOne`; the policy reads `startCheck`.
//   unblock_cr         `IUnblock.unblock` (_plans/dispatcher-keeps-work-moving.md 4.2), the one
//                      the Dispatcher, the route and the CR page call: `read` is free and runs at
//                      once; `act` is always a person's approval (`readOrActTool`), its fingerprint
//                      the read's classification and chosen act, and runs with `approvedBy` the
//                      approving person.
//
// Each acts as the operations System and writes the action-audit context (2.7).

import {
  type CrFacts,
  type InFlightChangeRequestItem,
  isTerminalCrStatus,
  reconcileCrInputSchema,
  resumeCrInputSchema,
  retryStepInputSchema,
  startReadyDraftInputSchema,
  unblockCrInputSchema,
} from '@rogo/api-schemas';

import {
  getDispatchService,
  type TargetedOutcome,
} from '../../../dispatch/core/DispatchService.js';
import { getInFlightService } from '../../../dispatch/core/in-flight/InFlightService.js';
import { crLogger, getLogger } from '../../../logger.js';
import { getOrgDirectory } from '../../../organization/core/ports/OrgDirectory.port.js';
import { frozenValue } from '../../../platform/core/domain/settings/frozen.js';
import { WORKFLOW_AUTO_RETRY_CAP } from '../../../platform/core/domain/settings/workflow.js';
import { getFrozenSettings } from '../../../platform/core/ports/FrozenSettings.port.js';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import { actorId } from '../../../shared/core/domain/actor.js';
import type { ChangeRequest } from '../../../shared/core/domain/types.js';
import { getNextActions } from '../../../shared/core/next-actions/service.js';
import { getEventLogRepository } from '../../../shared/core/ports/EventLogRepository.port.js';
import { getWorkflowEngine } from '../../../shared/core/ports/WorkflowEngine.port.js';
import { HttpError, notFound } from '../../../shared/features/_shared/httpErrors.js';
import { factsOf } from '../../core/agent-interface/facts.js';
import { whatARetryDrops } from '../../core/agent-interface/retry-drops.js';
import type { ActivityRecordRow } from '../../core/domain/activity-record.js';
import { currentRunScope, filterCurrentRun } from '../../core/domain/run-history-scope.js';
import { workflowIdFor } from '../../core/domain/workflow-id.js';
import { PARK_SUBJECT } from '../../core/next-actions/park.js';
import { getActivityRecordRepository } from '../../core/ports/ActivityRecordRepository.port.js';
import { getChangeRequestService } from '../../core/ports/ChangeRequestService.port.js';
import { getCrStateReader } from '../../core/ports/CrStateReader.port.js';
import { getRedoRequests } from '../../core/ports/RedoRequests.port.js';
import { getRunHistory } from '../../core/ports/RunHistory.port.js';
import {
  getUnblock,
  type UnblockResult as ServiceUnblockResult,
} from '../../core/ports/Unblock.port.js';
import { committedDeliverables, reconcileChangeRequest } from '../../core/reconcile/reconciler.js';
import { findRedoStepIndex, redoFromStep, redoPreview } from '../control.js';
import { ControlDispatcherControl } from '../dispatcher-control.js';
import { unblockWire } from '../unblock-wire.js';
import {
  type ActOutcome,
  type ActTool,
  actTool,
  type Gathered,
  type ReadOrActTool,
  readOrActTool,
} from './act-tools.js';
import { automaticRepeatsOf, autoRetryExecutionId, type RetryTarget } from './policy.js';

// ── what every act tool reads ───────────────────────────────────────────────

async function changeRequestOf(changeRequestId: string): Promise<ChangeRequest> {
  const cr = await getChangeRequestService().findById(changeRequestId);
  if (cr === null) throw notFound('ChangeRequest', changeRequestId);
  // A CR with no valid state record is not acted on: lists show it, but nothing can place it.
  const projection = await getCrStateReader().read(cr.id);
  if (projection === null) throw new CrProjectionUnavailableError(cr.id);
  validatedCrProjection(cr.id, projection);
  return cr;
}

// The change request in its customer's open work, read fresh (the cached Dashboard view could be
// from before the act it decides); null when it is not in flight.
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

const subjectOf = (cr: ChangeRequest) => ({ kind: 'change_request' as const, id: cr.id });

// The workflow run the change request is in now (`WorkflowHealth.runId`), for the fingerprint: an
// approval made on one run goes STALE on another (a restart, a recovery). Null for a draft, a
// closed change request, or a run that cannot be described.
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

// ── reconcile_cr ────────────────────────────────────────────────────────────

const reconcileCr = actTool({
  name: 'reconcile_cr',
  description:
    'Ticket reconciliation: deliver every pending ticket of the change request whose result Rogo holds (a person’s file in their own worktree imported first), signalling its workflow. Acts at once when a pending ticket has a delivered result its workflow has not been given; otherwise asks the operator for approval. From your editor it runs at once as your approved action, after the editor asks you. It does not recover a workflow — `recover_cr` does.',
  input: reconcileCrInputSchema,
  async gather(_system, { changeRequestId }, viewer: Viewer): Promise<Gathered> {
    const cr = await changeRequestOf(changeRequestId);
    const item = await inFlightOf(cr, viewer);
    const committed = await committedDeliverables(cr.id);
    return {
      subject: subjectOf(cr),
      facts: {
        changeRequestId: cr.id,
        runId: await runIdOf(cr),
        pendingTicketIds: committed.map((c) => c.ticketId).toSorted((a, b) => a.localeCompare(b)),
      },
      policyFacts: {
        cr: item === null ? null : factsOf(item),
        reconcile: {
          pending: committed.length,
          deliverable: committed.filter((c) => c.moves).length,
        },
      },
    };
  },
  async act({ changeRequestId }, { audit }): Promise<ActOutcome> {
    const result = await reconcileChangeRequest(changeRequestId, { sync: true, context: audit });
    const verb = result.done === 1 ? 'was' : 'were';
    // Who acts next (6.3): the workflow, on each ticket delivered.
    const next =
      result.done > 0 ? ' Its workflow acts next: it carries each delivered step on.' : '';
    return {
      status: 'done',
      says:
        result.scanned === 0
          ? 'It had no pending ticket; nothing was reconciled.'
          : `${String(result.done)} of its ${String(result.scanned)} pending tickets ${verb} delivered.${next}`,
      output: result,
      // `cr.reconcile_requested` carries the act.
      audited: true,
    };
  },
  // What it does once approved, and who acts next (_plans/cr-assist-tool-limits.md, 6.3).
  describe: ({ changeRequestId }) =>
    `Reconcile the pending tickets of change request ${changeRequestId} from the results Rogo holds for them. Approved, it delivers them to its workflow, which then carries each step on.`,
});

// ── retry_step ──────────────────────────────────────────────────────────────

interface RetryStep {
  record: ActivityRecordRow;
  target: RetryTarget;
  stepIndex: number | null;
}

const byCreated = (a: ActivityRecordRow, b: ActivityRecordRow): number =>
  a.createdAt.getTime() - b.createdAt.getTime();

// The record a retry repeats: the failed record the cause names; failing that (a capped session,
// a cause from before the attention named it), the latest record of the current step.
function recordToRetry(
  facts: CrFacts | null,
  item: InFlightChangeRequestItem | null,
  records: readonly ActivityRecordRow[],
): ActivityRecordRow | undefined {
  const named = facts?.cause?.kind === 'step_failed' ? facts.cause.identity.failedRecordId : null;
  if (named !== null) return records.find((r) => r.id === named);
  const activityType = item?.step.activityType ?? null;
  if (activityType === null) return undefined;
  return records
    .filter((r) => r.activityType === activityType)
    .toSorted(byCreated)
    .at(-1);
}

// The step id a record ran under, from its `input_data.stepKey`
// (`[phase-<n>--]<stepId>--<activityType>/cycle-<k>`); null on a record without one.
function ranUnder(record: ActivityRecordRow): string | null {
  const key = record.inputData?.['stepKey'];
  if (typeof key !== 'string') return null;
  const own = key.replace(/^phase-\d+--/, '');
  const end = own.indexOf('--');
  return end <= 0 ? null : own.slice(0, end);
}

// Where a redo of the record's step lands in the definition the change request froze
// (`findRedoStepIndex`, as `redoFromStep` resolves it): `step` only when it lands on an activity
// step and that is the step the record ran under. A producer that failed inside its gate's cycle
// (`solution_architect` in the design gate) would be redone from its own step before the gate —
// the gate's rounds rewound with it — so that is `gate` too.
async function targetOf(
  changeRequestId: string,
  record: ActivityRecordRow,
): Promise<{ target: RetryTarget; stepIndex: number | null }> {
  const definition = await getChangeRequestService().readDefinition(changeRequestId);
  if (definition === null) return { target: 'none', stepIndex: null };
  const steps = record.phaseId === null ? definition.cr.steps : definition.phase.steps;
  const stepIndex = findRedoStepIndex(steps, record.activityType);
  const step = steps.find((s) => s.stepIndex === stepIndex);
  if (step === undefined) return { target: 'none', stepIndex: null };
  if (step.kind === 'child_workflow') return { target: 'build', stepIndex };
  if (step.kind === 'gate_cycle') return { target: 'gate', stepIndex };
  const under = ranUnder(record);
  return { target: under === null || under === step.id ? 'step' : 'gate', stepIndex };
}

// The redo's preview, in one sentence of what it drops; null when it drops nothing or cannot be
// read (a redo that would be refused says so when it is asked).
async function retryDropsOf(
  changeRequestId: string,
  record: ActivityRecordRow,
): Promise<string | null> {
  try {
    const preview = await redoPreview(
      changeRequestId,
      record.activityType,
      record.phaseId ?? undefined,
    );
    return whatARetryDrops(preview);
  } catch (error) {
    getLogger().debug({ err: error, changeRequestId }, 'retry_step.preview_unread');
    return null;
  }
}

const retryStep = actTool({
  name: 'retry_step',
  description:
    'Redo the failed step — that step only — on its failed attempt (`failedRecordId`, from the cause). Acts at once when the failure is classified infrastructure (a provider or a push that dropped), the record is the step’s latest, redoing it does not rewind a gate or the build, and the step has not been repeated automatically twice already; otherwise asks the operator for approval. From your editor it runs at once as your approved action, after the editor asks you.',
  input: retryStepInputSchema,
  async gather(_system, { changeRequestId, failedRecordId }, viewer: Viewer): Promise<Gathered> {
    const cr = await changeRequestOf(changeRequestId);
    const item = await inFlightOf(cr, viewer);
    const facts = item === null ? null : factsOf(item);
    // The record to retry, its step's latest and its repeats: the current run's only
    // (activity-data-model 5.1) — an earlier run's attempt is never the step's latest.
    const scope = await currentRunScope(getRunHistory(), cr.id);
    const records = filterCurrentRun(
      await getActivityRecordRepository().listForChangeRequest(cr.id),
      scope,
    );
    const record = recordToRetry(facts, item, records);
    let step: RetryStep | null = null;
    if (record !== undefined) step = { record, ...(await targetOf(cr.id, record)) };
    const stepRecords =
      record === undefined
        ? []
        : records.filter(
            (r) => r.activityType === record.activityType && r.phaseId === record.phaseId,
          );
    const latest = stepRecords.toSorted(byCreated).at(-1);
    const repeats =
      step?.stepIndex == null
        ? { automaticRepeats: 0, alreadyRetried: false }
        : automaticRepeatsOf({
            stepIndex: step.stepIndex,
            phaseId: step.record.phaseId,
            currentRecordId: step.record.id,
            runStartedAt: scope.startedAt,
            redos: await getRedoRequests().list(cr.id),
          });
    const named = facts?.cause?.kind === 'step_failed' ? facts.cause.identity.failedRecordId : null;
    // What the retry throws away of finished work, said on the approval card (push-failure-and-
    // redo-recovery 4.1). Part of the fingerprint: an approval is for the loss it was shown.
    const drops = record === undefined ? null : await retryDropsOf(cr.id, record);
    return {
      subject: subjectOf(cr),
      facts: {
        changeRequestId: cr.id,
        runId: await runIdOf(cr),
        status: cr.status,
        cause: facts?.cause?.key ?? null,
        recordId: step?.record.id ?? null,
        attempt: step?.record.attemptNumber ?? null,
        activityType: step?.record.activityType ?? null,
        phaseId: step?.record.phaseId ?? null,
        redoTarget: step === null ? null : { kind: step.target, stepIndex: step.stepIndex },
        drops,
      },
      policyFacts: {
        cr: facts,
        retry: {
          failedRecordId: named,
          boundRecordId: failedRecordId ?? null,
          candidate:
            named === null || record === undefined
              ? null
              : {
                  id: record.id,
                  status: record.status,
                  deliveryError: record.deliveryError ?? null,
                  failureClass: record.failureClass ?? null,
                },
          latestRecordIdOfStep: latest?.id ?? null,
          cap: frozenValue(await getFrozenSettings().read(cr.id), WORKFLOW_AUTO_RETRY_CAP),
          automaticRepeats: repeats.automaticRepeats,
          alreadyRetried: repeats.alreadyRetried,
          target: step?.target ?? 'none',
        },
      },
    };
  },
  // An act alone files its redo under `retry_step:<failed record>`: the durable mark the
  // automatic repeats are counted from, and one redo for two racing calls.
  aloneExecutionId: (_args, gathered) => {
    const recordId = gathered.policyFacts.retry?.failedRecordId;
    if (recordId == null) throw new Error('retry_step acts alone only on a named failed record');
    return autoRetryExecutionId(recordId);
  },
  async act({ changeRequestId }, { by, audit, gathered }): Promise<ActOutcome> {
    const { activityType, phaseId } = gathered.facts as {
      activityType: string | null;
      phaseId: string | null;
    };
    if (activityType === null) {
      return { status: 'refused', says: 'There is no failed step to retry.', output: null };
    }
    const result = await redoFromStep(
      changeRequestId,
      { activityType, ...(phaseId !== null && { phaseId }) },
      by,
      audit,
    );
    return {
      status: result.reused === true ? 'reused' : 'done',
      says:
        result.reused === true
          ? `This retry was already filed as redo #${String(result.requestNumber)}; nothing was sent again.`
          : `Redo #${String(result.requestNumber)} of ${activityType} was filed; its workflow acts next: it runs the redo, and the step runs again.`,
      output: result,
      // `cr.redo_requested` carries the act (the first execution's, on a repeat).
      audited: true,
    };
  },
  async effectOf(_args, execution) {
    const filed = await getRedoRequests().findByExecutionId(execution.executionId);
    return filed === null
      ? { status: 'not_done' }
      : { status: 'done', output: { requestNumber: filed.number, stepIndex: filed.stepIndex } };
  },
  describe: ({ changeRequestId, failedRecordId }, facts) => {
    const bound = failedRecordId === undefined ? '' : ` (failed record ${failedRecordId})`;
    const drops = typeof facts['drops'] === 'string' ? facts['drops'] : null;
    // Approved, it files a redo request; the workflow runs it (6.3).
    const next = ' Approved, it files a redo request, which its workflow runs.';
    return drops === null
      ? `Retry the failed step of change request ${changeRequestId}${bound}: redo that step alone.${next}`
      : `Retry the failed step of change request ${changeRequestId}${bound}. ${drops}${next}`;
  },
});

// ── the Dispatcher's targeted operations ────────────────────────────────────

const OUTCOME_SAYS: Record<TargetedOutcome['outcome'], (what: string) => string> = {
  done: (what) => `${what}.`,
  reused: (what) => `${what} already, under this execution; nothing was sent again.`,
  refused: (what) => `Not ${what.toLowerCase()}`,
  failed: (what) => `${what} failed`,
};

// `next`: who acts once it is done (6.3), said after a done or reused outcome.
function dispatched(outcome: TargetedOutcome, what: string, next = ''): ActOutcome {
  const head = OUTCOME_SAYS[outcome.outcome](what);
  const says =
    outcome.outcome === 'done' || outcome.outcome === 'reused'
      ? `${head}${next}`
      : `${head}: ${outcome.reason ?? 'no reason given'}.`;
  return { status: outcome.outcome, says, output: outcome };
}

const WORKFLOW_CARRIES_ON = ' Its workflow acts next: it carries on from where it stopped.';

// `resume_cr` unpauses, and only that (_plans/next-actions.md 4.6): a paused change request — the
// Dispatcher's pause alone, a person's on approval. A parked one is its park's: `resume_cr`
// refuses it at the call, naming the park's offers and `act` (the environment park's resume
// among them, which this tool sent before), and files nothing.
const resumeCr = actTool({
  name: 'resume_cr',
  description:
    'Unpause a paused change request. Acts at once only when the Dispatcher owns the pause and nothing keeps it paused; a person’s pause asks the operator first. From your editor it runs as your approved action after the editor asks you. It never releases a park: on a parked change request it is refused with what the park offers — read them with next_actions and send one with act.',
  input: resumeCrInputSchema,
  async gather(_system, { changeRequestId }, viewer: Viewer): Promise<Gathered> {
    const cr = await changeRequestOf(changeRequestId);
    const item = await inFlightOf(cr, viewer);
    const facts = item === null ? null : factsOf(item);
    const check = await getDispatchService().resumeCheck(cr.id, viewer);
    const projection = await getCrStateReader().read(cr.id);
    const parked = projection?.state.park != null && !projection.state.control.paused;
    const offered = parked
      ? await getNextActions().offers({ type: PARK_SUBJECT, id: cr.id })
      : null;
    const offers = offered?.offers ?? [];
    return {
      subject: subjectOf(cr),
      facts: {
        changeRequestId: cr.id,
        runId: await runIdOf(cr),
        status: cr.status,
        cause: facts?.cause?.key ?? null,
        owned: check.owned,
        parked,
        parkOffers: offers.map((offer) => offer.kind),
      },
      policyFacts: {
        cr: facts,
        resume: { owned: check.owned, clear: check.clear, reasons: check.reasons },
      },
    };
  },
  // A park is not a pause: refused at the call with the park's offers, never filed.
  admit(_args, gathered) {
    if (gathered.facts['parked'] !== true) return;
    const offered = gathered.facts['parkOffers'] as string[];
    throw new HttpError(
      409,
      'PARKED',
      `It is parked, not paused: resume_cr only unpauses. Its park offers ${offered.length === 0 ? 'nothing now' : offered.join(', ')} — read them with next_actions (subject { type: 'park', id: changeRequestId }) and send one with act.`,
      { parkOffers: offered },
    );
  },
  async act({ changeRequestId }, context, viewer: Viewer) {
    const { by, audit, executionId } = context;
    const outcome = await getDispatchService().resumeOne(
      changeRequestId,
      {
        by,
        audit,
        executionId,
      },
      viewer,
    );
    // Alone, the Dispatcher's resume is the whole act. Approved, a refusal on the Dispatcher's
    // rules — not its pause, still waiting, a redo waited for, no new work — is the operator's to
    // override (policy.ts, "What an approval overrides"): the resume goes through the control
    // route's own live checks instead, which still refuse a run that is parked, closed, or not
    // at its pause gate.
    if (audit.decision === 'alone' || outcome.outcome !== 'refused') {
      // A resume sent carries the act on its `cr.control_requested`.
      return {
        ...dispatched(outcome, 'Resumed', WORKFLOW_CARRIES_ON),
        audited: outcome.outcome === 'done' || outcome.outcome === 'reused',
      };
    }
    const sent = await new ControlDispatcherControl().resume(changeRequestId, actorId(by), audit);
    if (sent.sent) {
      return {
        status: 'done',
        says: `Resumed, on the operator's approval (the Dispatcher would not: ${outcome.reason ?? 'no reason given'}).${WORKFLOW_CARRIES_ON}`,
        output: { kind: 'resume', changeRequestId, outcome: 'done', overrode: outcome.reason },
        // `cr.control_requested` carries the act.
        audited: true,
      };
    }
    return {
      status: 'refused',
      says: `Not resumed: ${sent.refused}.`,
      output: { kind: 'resume', changeRequestId, outcome: 'refused', reason: sent.refused },
    };
  },
  // The change request left `paused` since the request was made on it paused (its
  // `cr.state.changed`; not since the claim — recovery re-claims, moving `claimedAt`), or — asked on a paused
  // change request — its run says it is no longer paused. Either way nothing is sent again; a
  // Dispatcher's resume run again would answer `reused` anyway, the control's would be refused
  // as "not paused".
  async effectOf({ changeRequestId }, execution) {
    const since = execution.request.createdAt;
    const done = {
      status: 'done' as const,
      output: { kind: 'resume', changeRequestId, outcome: 'done', recovered: true },
    };
    const changes = await getEventLogRepository().latestOfType(
      [changeRequestId],
      ['cr.state.changed'],
      20,
    );
    const resumed = changes.some(
      (e) =>
        e.occurredAt.getTime() >= since.getTime() &&
        e.eventData['fromStatus'] === 'paused' &&
        e.eventData['toStatus'] !== 'paused',
    );
    if (resumed) return done;
    if (execution.request.facts['status'] !== 'paused') return { status: 'not_done' };
    try {
      const live = await readCrStateView(changeRequestId);
      if (live === null) return { status: 'not_done' };
      // Waiting at its stop point reads `paused` with no pause flag
      // (_plans/mvp-rework/10-cr-orchestration.md): no resume took effect there.
      if ((live.stoppedAt ?? null) !== null) return { status: 'not_done' };
      if (!isTerminalCrStatus(live.status) && !live.isPaused) return done;
    } catch (error) {
      // A run that cannot be asked says nothing either way.
      crLogger(changeRequestId, { tool: 'resume_cr' }).warn(
        { err: error },
        'agent_interface.resume_effect_unreadable',
      );
    }
    return { status: 'not_done' };
  },
  describe: ({ changeRequestId }) =>
    `Unpause change request ${changeRequestId}. Approved, it sends the resume to its workflow (through the Dispatcher, or the control route where the Dispatcher would not), which then carries on.`,
});

const startReadyDraft = actTool({
  name: 'start_ready_draft',
  description:
    'Start a draft whose turn has come, as the Dispatcher would: fresh admission and overlap checks, the hourly cap, attributed to you. Acts at once when the Dispatcher admits it and is switched on for the customer; otherwise asks the operator for approval. From your editor it runs at once as your approved action, after the editor asks you.',
  input: startReadyDraftInputSchema,
  async gather(_system, { changeRequestId }, viewer: Viewer): Promise<Gathered> {
    const cr = await changeRequestOf(changeRequestId);
    const item = await inFlightOf(cr, viewer);
    const facts = item === null ? null : factsOf(item);
    const check = await getDispatchService().startCheck(cr.id, viewer);
    return {
      subject: subjectOf(cr),
      facts: { changeRequestId: cr.id, status: cr.status, cause: facts?.cause?.key ?? null },
      policyFacts: {
        cr: facts,
        start: { admitted: check.admitted, actsOn: check.actsOn, reasons: check.reasons },
      },
    };
  },
  async act({ changeRequestId }, { by, audit, executionId }, viewer: Viewer) {
    const outcome = await getDispatchService().startOne(
      changeRequestId,
      {
        by,
        audit,
        executionId,
      },
      viewer,
    );
    return dispatched(outcome, 'Started', ' Its workflow acts next: it runs from the first step.');
  },
  describe: ({ changeRequestId }) =>
    `Start draft ${changeRequestId}, whose turn has come. Approved, the Dispatcher starts it; its workflow then runs from the first step.`,
});

// By name, as `tools.ts` lists them.
export const ACT_ALONE_TOOLS = {
  reconcile_cr: reconcileCr,
  retry_step: retryStep,
  resume_cr: resumeCr,
  start_ready_draft: startReadyDraft,
} as const satisfies Record<string, ActTool>;

// ── unblock_cr ──────────────────────────────────────────────────────────────

// What an act's outcome is to the act mechanism: only `acted` took effect; a claim another caller
// holds sent nothing here and is the same act; everything else sent nothing.
function unblockOutcome(result: ServiceUnblockResult): ActOutcome {
  const detail = result.outcomeDetail ?? result.why;
  const output = unblockWire(result);
  switch (result.outcome) {
    case 'acted': {
      return { status: 'done', says: `Sent ${result.action}: ${detail}`, output };
    }
    case 'claimed': {
      return {
        status: 'reused',
        says: `Another caller holds this act's slot; nothing more was sent: ${detail}`,
        output,
      };
    }
    case 'failed': {
      return {
        status: 'failed',
        says: `The ${result.action} did not take effect: ${detail}`,
        output,
        refusal: 'UNBLOCK_FAILED',
      };
    }
    default: {
      return {
        status: 'refused',
        says: `Nothing was sent (${result.outcome}): ${detail}`,
        output,
        refusal: `UNBLOCK_${result.outcome.toUpperCase()}`,
      };
    }
  }
}

const unblockCr: ReadOrActTool = readOrActTool({
  name: 'unblock_cr',
  description:
    'For a running change request that is stuck or failed (never a person’s turn): what to do about it — the classification of what holds it, the act chosen and why, whether it needs a person’s approval, the evidence and its history of earlier tries (`mode: "read"`, the default, free, sends nothing) — or doing it (`mode: "act"`: always a person’s approval; answered `needs_approval` with the link, and approved it runs the act the read named, refused STALE when that moved).',
  input: unblockCrInputSchema,
  async read(caller, { changeRequestId }) {
    await crExists(changeRequestId);
    return unblockWire(
      await getUnblock().unblock({ changeRequestId, mode: 'read', by: actorId(caller) }),
    );
  },
  act: {
    async gather(caller, { changeRequestId }): Promise<Gathered> {
      await crExists(changeRequestId);
      const read = await getUnblock().unblock({
        changeRequestId,
        mode: 'read',
        by: actorId(caller),
      });
      return {
        subject: { kind: 'change_request', id: changeRequestId },
        // The fingerprint: what it classified and the act it chose. An approval made on one block
        // goes STALE on another.
        facts: {
          changeRequestId,
          action: read.action,
          row: read.row,
          class: read.classification?.class ?? null,
          fingerprint: read.classification?.fingerprint ?? null,
          stepKey: read.classification?.stepKey ?? null,
          spell: read.classification?.spell ?? null,
        },
        policyFacts: { cr: null, mode: 'act' },
      };
    },
    async act({ changeRequestId }, { by, audit }): Promise<ActOutcome> {
      const result = await getUnblock().unblock({
        changeRequestId,
        mode: 'act',
        by: actorId(by),
        approvedBy: audit.approvedBy,
      });
      return unblockOutcome(result);
    },
    describe: ({ changeRequestId }, facts) => {
      const action = wordOf(facts['action'], 'the act its read names');
      const named = wordOf(facts['class'], '');
      const why = named === '' ? '' : ` (${named})`;
      return `Unblock change request ${changeRequestId}: ${action}${why}. Approved, \`unblock_cr\` sends it, as your act.`;
    },
  },
});

// A fingerprint's value as words; the fallback for anything not a string.
function wordOf(value: unknown, fallback: string): string {
  return typeof value === 'string' ? value : fallback;
}

async function crExists(changeRequestId: string): Promise<void> {
  const cr = await getChangeRequestService().findById(changeRequestId);
  if (cr === null) throw notFound('ChangeRequest', changeRequestId);
}

// The tools with a `mode`, by name, as `tools.ts` lists them.
export const UNBLOCK_TOOLS = { unblock_cr: unblockCr } as const;
