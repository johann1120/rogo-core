// The reconciler's core (_plans/git-derived-doneness.md §4, moved to the store by
// _plans/cr-lands-as-one-commit.md 1.2): derive a parked step's state from what Rogo's STORE holds
// for its attempt, and project it — never the other way round. Every resolve path (UI resolve,
// session submit, design-review verdict, timer sweep) ends here; none of them signals the workflow
// on its own.
//
//   read the step folder → evaluate the DeliverableSpec →
//     absent            : nothing to do (still open)
//     invalid           : project the reasons; still open
//     ended (marker)    : abandoned → resolve + signal; failed/timed-out →
//                         project only (the workflow owns those outcomes)
//     valid             : finalize a structured contract from the delivered
//                         payload, signal the workflow with the hoisted
//                         routing, then resolve the ticket (compare-and-set
//                         on `pending`) and project the verdict + the
//                         branch head it was delivered on
//
// Signal FIRST, resolve second (architecture-review Phase 9): a signal that
// fails leaves the ticket `pending`, the verdict durable in the store, and the
// next sweep retries — no stranded verdict. A resolve that finds the ticket
// no longer pending (another path got there) is a no-op.
//
// Reads are of the attempt's own revisions in the CR store (one-cr-store 9.2). A pass whose answer
// revisions are the ones it already projected (`deliverable.receipt`) does nothing — idempotent,
// and rerunnable forever (`core/reconcile/reconciler.ts` runs it on a timer).

import type { InteractiveTicketRow } from '../../../agent-execution/core/domain/interactive-ticket.js';
import { getInteractiveTicketService } from '../../../agent-execution/core/ports/InteractiveTicketService.port.js';
import { getLogger } from '../../../logger.js';
import { getRepositoryService } from '../../../organization/core/ports/RepositoryService.port.js';
import { agentField } from '../../../platform/core/audit/action.js';
import { emitAudit } from '../../../platform/core/ports/AuditEmitter.port.js';
import { withRunContext } from '../../../run-context.js';
import type { ActionAuditContext } from '../../../shared/core/domain/action-audit.js';
import { sha256 } from '../../../shared/core/domain/content-digest.js';
import { getGitService } from '../../../shared/core/ports/GitService.port.js';
import {
  crDocsDirRel,
  type DeliverableEvaluation,
  type DeliverableResult,
  evaluateDeliverable,
  getDeliverableSpec,
  MARKER_FILES,
  type Marker,
  parseMarker,
  type StepFolder,
  stepDirRel,
} from '../deliverables/index.js';
import { parseStepKey } from '../deliverables/layout.js';
import { readDelivery, readReviewerVerdict } from '../doer-reviewer/delivery.js';
import { workflowIdFor } from '../domain/workflow-id.js';
import { findPersonAskService } from '../human-loop/asks/PersonAskService.js';
import { parkTakesVerdict } from '../next-actions/ticket.js';
import { getArtifactPersister } from '../ports/ArtifactPersister.port.js';
import { getCrChangeNotifier } from '../ports/CrChangeNotifier.port.js';
import { type CrControlInputRow, getCrControlInputs } from '../ports/CrControlInputs.port.js';
import { getCrDocumentRetention } from '../ports/CrDocumentRetention.port.js';
import { type CrStateProjection, getCrStateReader } from '../ports/CrStateReader.port.js';
import { getCrStore } from '../ports/CrStore.port.js';
import { getProducedDocumentRepository } from '../ports/ProducedDocumentRepository.port.js';
import { getWorkspace } from '../ports/Workspace.port.js';
import { deliverStoredCrInput, requireCrInput } from '../state/control-inputs.js';
import type { StructuredOutput } from '../structured-contract/index.js';
import {
  ContractRejectedError,
  finalizeContractOutput,
  hoistedRouting,
} from './contract-finalize.js';
import { recordVerdictOnActivity } from './project-verdict.js';
import { writeRejectionNotice } from './write-rejection.js';

export class WorkflowSignalError extends Error {
  constructor(
    readonly ticketId: string,
    readonly signalError: unknown,
  ) {
    super(
      `ticket ${ticketId}: the workflow could not be signalled — the ticket stays pending, the verdict is in the store, the next reconcile sweep retries`,
    );
    this.name = 'WorkflowSignalError';
  }
}

export type ReconcileOutcome =
  | { done: true; sha: string | null; outcome: DeliverableResult['outcome'] }
  | {
      done: false;
      state: 'not_pending' | 'absent' | 'invalid' | 'ended' | 'no_step' | 'unchanged' | 'orphaned';
      reasons?: string[];
    };

type DeliveredVerdict = DeliverableResult & { marker?: Marker };

// A StepFolder over the step's files as the CR store holds them (one-cr-store 9.2): the attempt's
// own revisions only, so an earlier ticket's answer at the same step key is never this one's. Its
// receipt is the digest of the answer revisions it holds — what a pass compares against the one it
// last projected; null when it holds no answer.
async function storedStepFolder(
  ticket: InteractiveTicketRow,
  stepKey: string,
): Promise<{ folder: StepFolder; receipt: string | null }> {
  const dir = stepDirRel(ticket.crNumber, ticket.crSlug, stepKey);
  const stored = await getProducedDocumentRepository().byRecord(
    ticket.changeRequestId,
    ticket.activityRecordId,
    `${dir}/`,
  );
  const names = [...new Set(stored.map((document) => document.path.slice(dir.length + 1)))];
  const spec = getDeliverableSpec(ticket.activityType);
  const answers = [spec.resultFile, ...MARKER_FILES].filter((name) => names.includes(name));
  const files = new Map<string, string>();
  const revisions: string[] = [];
  for (const name of answers) {
    const newest = stored.findLast((document) => document.path === `${dir}/${name}`);
    if (newest === undefined) continue;
    files.set(name, newest.content);
    revisions.push(newest.id);
  }
  return {
    folder: { get: (f) => files.get(f) ?? null, list: () => names },
    receipt: revisions.length === 0 ? null : sha256(JSON.stringify(revisions)),
  };
}

// A person's own delivery (_plans/cr-lands-as-one-commit.md D6): the result and end markers a person
// wrote in place into the step folder — of their dev worktree (`user_session`), or of the CR's
// worktree on this box (a `human` ticket's, as an editor on the box would) — never a commit,
// imported into the store under the ticket's attempt (an identical import is the same revision, so
// a reconcile repeated imports nothing new), each marked exported. A hosted session delivers
// through its submit, and a run's ask on its own row: neither is read here.
const PERSON_KINDS: ReadonlySet<string> = new Set(['human', 'user_session']);

async function personWorktrees(ticket: InteractiveTicketRow): Promise<string[]> {
  const git = getGitService();
  const devs = await git.listDevWorktrees(ticket.repositoryId, ticket.changeRequestId);
  const paths = await Promise.all(
    devs.map((devUser) =>
      git.resolveDevWorktreePath(ticket.repositoryId, ticket.changeRequestId, devUser),
    ),
  );
  return [ticket.worktreePath, ...paths];
}

async function importPersonDelivery(ticket: InteractiveTicketRow, stepKey: string): Promise<void> {
  if (!PERSON_KINDS.has(ticket.kind)) return;
  const crDocsDir = crDocsDirRel(ticket.crNumber, ticket.crSlug);
  const stepRel = stepDirRel(ticket.crNumber, ticket.crSlug, stepKey).slice(crDocsDir.length + 1);
  const spec = getDeliverableSpec(ticket.activityType);
  const stored = await getProducedDocumentRepository().byRecord(
    ticket.changeRequestId,
    ticket.activityRecordId,
    `${crDocsDir}/${stepRel}/`,
  );
  const revisions = new Set<string>();
  for (const worktreePath of await personWorktrees(ticket)) {
    const folder = getWorkspace().open({ worktreePath, crDocsDir });
    for (const name of [spec.resultFile, ...MARKER_FILES]) {
      const content = await folder.read(`${stepRel}/${name}`);
      const path = `${crDocsDir}/${stepRel}/${name}`;
      // Absent, or what the attempt already holds there (the scribe's own write): nothing new.
      if (content === null || stored.findLast((d) => d.path === path)?.content === content)
        continue;
      revisions.add(
        await getCrDocumentRetention().retain({
          changeRequestId: ticket.changeRequestId,
          activityRecordId: ticket.activityRecordId,
          path,
          content,
        }),
      );
    }
  }
  if (revisions.size === 0) return;
  const store = getCrStore();
  const pending = await store.outbox.exports(ticket.changeRequestId, {
    activityRecordId: ticket.activityRecordId,
    pending: true,
  });
  await store.outbox.acknowledge(
    ticket.changeRequestId,
    pending.filter((one) => revisions.has(one.entry.revisionId)).map((one) => one.id),
    new Date(),
  );
}

export interface ReconcileOptions {
  // Fast-forward the worktree from origin first (a person's own editor may have pushed). The
  // UI/session inlets delivered into the store and skip it.
  sync?: boolean;
  // Who delivered the verdict, from the inlet that delivered it (the UI scribe, a session's
  // submit); absent: the ticket's assignee.
  resolvedByUserId?: string | null;
  // The agent interface's act that asked for it (_plans/change-request-agent-interface.md 2.7):
  // the reconcile is then on the record as `cr.reconcile_requested`. Every other inlet passes none.
  context?: ActionAuditContext;
}

// One ticket's work in its frame (run-logging 8.7): its change request, step record and ticket on
// every line, whichever inlet asked (the sweep, a route, the push webhook).
function inTicketFrame<T>(ticket: InteractiveTicketRow, fn: () => Promise<T>): Promise<T> {
  return withRunContext(
    {
      changeRequestId: ticket.changeRequestId,
      activityRecordId: ticket.activityRecordId,
      ticketId: ticket.id,
    },
    fn,
  );
}

// What the record was last projected from — done (`deliveredSha`) or an open state noted under
// `outputData.deliverable` — by its key: `sha` (the branch head) or `receipt` (the answer revisions).
async function lastProjected(
  activityRecordId: string,
  key: 'sha' | 'receipt',
): Promise<string | null> {
  try {
    const out = await getArtifactPersister().readOutputData(activityRecordId);
    const d = out?.['deliverable'];
    const fields: ReadonlyMap<string, unknown> =
      d !== null && typeof d === 'object' ? new Map(Object.entries(d)) : new Map();
    const value = fields.get(key);
    return typeof value === 'string' ? value : null;
  } catch (error) {
    // Unread: re-projected, as before; the error said.
    getLogger().debug({ err: error }, 'reconcile.output_read_failed');
    return null;
  }
}

// All production intake inlets run in the API process (timer, webhook, UI and hosted-session
// submission). Serialize one ticket's admission through acceptance so a second inlet cannot
// finalize or retain a competing payload before the first creates its durable source.
const ticketTails = new Map<string, Promise<void>>();
async function serializeTicket<T>(ticketId: string, work: () => Promise<T>): Promise<T> {
  const prior = ticketTails.get(ticketId) ?? Promise.resolve();
  let release!: () => void;
  const tail = new Promise<void>((resolve) => {
    release = resolve;
  });
  ticketTails.set(ticketId, tail);
  await prior;
  try {
    return await work();
  } finally {
    release();
    if (ticketTails.get(ticketId) === tail) ticketTails.delete(ticketId);
  }
}

export function reconcileTicket(
  ticketId: string,
  options: ReconcileOptions = {},
): Promise<ReconcileOutcome> {
  return serializeTicket(ticketId, () => reconcileWithAudit(ticketId, options));
}

async function reconcileWithAudit(
  ticketId: string,
  options: ReconcileOptions = {},
): Promise<ReconcileOutcome> {
  const { context } = options;
  if (context === undefined) return reconcileOne(ticketId, options);
  try {
    const outcome = await reconcileOne(ticketId, options);
    await reconcileRequested(ticketId, options, context, outcome.done ? 1 : 0, 'done');
    return outcome;
  } catch (error) {
    await reconcileRequested(ticketId, options, context, 0, 'failed');
    throw error;
  }
}

// One ticket's `cr.reconcile_requested`: its change request when the ticket is known.
async function reconcileRequested(
  ticketId: string,
  options: ReconcileOptions,
  context: ActionAuditContext,
  done: number,
  outcome: 'done' | 'failed',
): Promise<void> {
  const ticket = await getInteractiveTicketService()
    .findById(ticketId)
    .catch((error: unknown) => {
      getLogger().debug({ err: error, ticketId }, 'reconcile.ticket_unread');
      return null;
    });
  emitAudit({
    type: 'cr.reconcile_requested',
    subject: {
      ...(ticket !== null && { changeRequestId: ticket.changeRequestId }),
      ticketId,
    },
    payload: {
      by: context.requestedBy,
      sync: options.sync === true,
      scanned: 1,
      done,
      ...agentField(context, outcome),
    },
  });
}

async function reconcileOne(
  ticketId: string,
  options: ReconcileOptions,
): Promise<ReconcileOutcome> {
  const ticket = await getInteractiveTicketService().findById(ticketId);
  if (ticket?.status !== 'pending') return { done: false, state: 'not_pending' };
  return inTicketFrame(ticket, () => reconcilePending(ticket, options));
}

async function reconcilePending(
  ticket: InteractiveTicketRow,
  options: ReconcileOptions,
): Promise<ReconcileOutcome> {
  const log = getLogger();
  const resumed = await resumeStoredDelivery(ticket);
  if (resumed !== null) return resumed;
  // Orphans first: a ticket from before step folders existed has no step to
  // read, but it can still be closed once its run is over.
  const orphan = await detectOrphan(ticket);
  if (orphan !== null) return orphan;
  // A run's ask of the person (05-asking-the-person): its answer is on the ask's row, never in the
  // step folder. An answered ask whose ticket is still pending (the signal failed) is delivered
  // again, through the same operation the answer route runs.
  if (ticket.kind === 'ask') return await redeliverAsk(ticket.id);
  if (ticket.stepKey === null) {
    log.warn('reconcile.ticket_without_step');
    return { done: false, state: 'no_step' };
  }
  const git = getGitService();
  if (options.sync === true) {
    const repo = await getRepositoryService().findById(ticket.repositoryId);
    if (!repo) throw new Error(`repository ${ticket.repositoryId} not found`);
    const synced = await git.syncFromOrigin(
      repo.id,
      repo.repoUrl,
      ticket.changeRequestId,
      ticket.branch,
    );
    if (synced.updated) log.info({ sha: synced.sha }, 'reconcile.synced_from_origin');
  }
  await importPersonDelivery(ticket, ticket.stepKey);
  const sha = await git.headSha(ticket.repositoryId, ticket.branch);
  const { folder, receipt } = await storedStepFolder(ticket, ticket.stepKey);
  // Idempotent: the same answer revisions were already evaluated and projected — nothing changed
  // in the store, so nothing changes in the read-model.
  if (receipt !== null && (await lastProjected(ticket.activityRecordId, 'receipt')) === receipt) {
    log.debug({ receipt, state: 'unchanged' }, 'reconcile.evaluated');
    return { done: false, state: 'unchanged' };
  }
  const evaluation = evaluateDeliverable(getDeliverableSpec(ticket.activityType), folder);
  log.debug({ sha, receipt, state: evaluation.state }, 'reconcile.evaluated');
  return applyEvaluationUnlocked(ticket, evaluation, {
    sha,
    receipt,
    ...(options.resolvedByUserId !== undefined && { by: options.resolvedByUserId }),
  });
}

async function redeliverAsk(ticketId: string): Promise<ReconcileOutcome> {
  const asks = findPersonAskService();
  if (asks === undefined) return { done: false, state: 'unchanged' };
  const outcome = await asks.redeliver(ticketId);
  return outcome === 'answered'
    ? { done: true, sha: null, outcome: 'answered' }
    : { done: false, state: 'unchanged' };
}

// A terminal projected CR cannot consume another verdict. Its pending ticket becomes audit;
// an active or unavailable checkpoint leaves the ticket alone. Workflow health is independent.
const ORPHAN_GRACE_MS = 5 * 60_000;

async function detectOrphan(ticket: InteractiveTicketRow): Promise<ReconcileOutcome | null> {
  if (Date.now() - ticket.createdAt.getTime() < ORPHAN_GRACE_MS) return null;
  const terminalStatus = await projectedTerminalStatus(ticket);
  if (terminalStatus === null) return null;

  await getInteractiveTicketService().cancel(ticket.id, `workflow ${terminalStatus}`);
  getLogger().info({ status: terminalStatus }, 'reconcile.ticket_orphaned');
  return { done: false, state: 'orphaned' };
}

// The workflow-owned checkpoint remains available after its execution has closed.
async function projectedTerminalStatus(ticket: InteractiveTicketRow): Promise<string | null> {
  const projection = await getCrStateReader().read(ticket.changeRequestId);
  return projection?.state.lifecycle.kind === 'terminal'
    ? projection.state.lifecycle.outcome
    : null;
}

// Repair an accepted ticket's read model from its durable input and retained documents.
// Contract finalization happens once at intake; repairing a projection never runs it again.
export async function rebuildTicketProjection(ticketId: string): Promise<ReconcileOutcome> {
  const ticket = await getInteractiveTicketService().findById(ticketId);
  if (ticket === null) return { done: false, state: 'no_step' };
  return inTicketFrame(ticket, () => rebuildProjection(ticket));
}

async function rebuildProjection(ticket: InteractiveTicketRow): Promise<ReconcileOutcome> {
  if (ticket.stepKey === null) return { done: false, state: 'no_step' };
  if (ticket.kind === 'ask') return { done: false, state: 'unchanged' };
  if (ticket.status !== 'resolved') return { done: false, state: 'not_pending' };
  const accepted = await readStoredDelivery(ticket);
  if (accepted === null) return { done: false, state: 'absent' };
  if (accepted === undefined || accepted.source.receipt?.accepted !== true)
    return { done: false, state: 'unchanged' };
  await projectVerdict(
    ticket,
    accepted.result,
    accepted.sha,
    null,
    ticket.resolvedByUserId,
    ticket.resolvedAt,
  );
  return { done: true, sha: accepted.sha, outcome: accepted.result.outcome };
}

// Every delivery inlet, including a webhook carrying a fresh evaluation, must finish the
// original durable input before it can consider later branch content.
async function resumeStoredDelivery(
  ticket: InteractiveTicketRow,
): Promise<ReconcileOutcome | null> {
  if (ticket.kind === 'ask' || ticket.stepKey === null) return null;
  const accepted = await readStoredDelivery(ticket);
  if (accepted === undefined) return null;
  if (accepted === null) return { done: false, state: 'absent' };
  try {
    if (accepted.source.receipt?.accepted !== true) {
      const receipt = await deliverStoredCrInput(accepted.source);
      if (!receipt.accepted) throw new Error(receipt.reason ?? 'stored verdict refused');
    }
  } catch (error) {
    throw new WorkflowSignalError(ticket.id, error);
  }
  await resolveAndProject(ticket, accepted.result, accepted.sha, null, accepted.resolvedByUserId);
  return { done: true, sha: accepted.sha, outcome: accepted.result.outcome };
}

// A retained input owns the delivery even when its acknowledgement was lost and the
// branch changed afterwards. Neither repair nor acknowledgement recovery may import it again.
async function readStoredDelivery(ticket: InteractiveTicketRow): Promise<
  | {
      source: CrControlInputRow;
      result: DeliveredVerdict;
      sha: string | null;
      resolvedByUserId: string | null;
    }
  | null
  | undefined
> {
  const source = await getCrControlInputs().findBySource(ticket.changeRequestId, {
    kind: 'ticket',
    id: ticket.id,
  });
  if (source?.input.kind !== 'verdict') return undefined;
  if (ticket.stepKey === null) return null;
  const documents = await getProducedDocumentRepository().byRecord(
    ticket.changeRequestId,
    ticket.activityRecordId,
    `${stepDirRel(ticket.crNumber, ticket.crSlug, ticket.stepKey)}/`,
  );
  if (documents.length === 0) return null;
  const rawDelivery = source.data['delivery'];
  const delivery = rawDelivery !== null && typeof rawDelivery === 'object' ? rawDelivery : {};
  const sha =
    'sha' in delivery && (typeof delivery.sha === 'string' || delivery.sha === null)
      ? delivery.sha
      : await lastProjected(ticket.activityRecordId, 'sha');
  const resolvedByUserId =
    'resolvedByUserId' in delivery &&
    (typeof delivery.resolvedByUserId === 'string' || delivery.resolvedByUserId === null)
      ? delivery.resolvedByUserId
      : (ticket.resolvedByUserId ?? ticket.assigneeUserId);
  const outcome = source.input.outcome;
  const markerDocument = documents.findLast((document) => document.path.endsWith('/abandoned.md'));
  const marker = markerDocument === undefined ? null : parseMarker(markerDocument.content);
  return {
    source,
    sha,
    resolvedByUserId,
    result: {
      outcome,
      comments:
        typeof source.data['comments'] === 'string' ? source.data['comments'] : ticket.comments,
      payload: null,
      summary: outcome,
      ...(outcome === 'abandoned' && marker?.status === 'abandoned' ? { marker } : {}),
    },
  };
}

// Where an evaluation was made: the branch head (projected as the delivering head), the answer
// revisions' receipt, and who delivered it when the inlet said.
interface Delivered {
  readonly sha: string | null;
  readonly receipt: string | null;
  readonly by?: string | null;
}

async function applyEvaluationUnlocked(
  ticket: InteractiveTicketRow,
  evaluation: DeliverableEvaluation,
  delivered: Delivered,
): Promise<ReconcileOutcome> {
  const { sha, receipt } = delivered;
  const resumed = await resumeStoredDelivery(ticket);
  if (resumed !== null) return resumed;
  const log = getLogger();
  const persister = getArtifactPersister();
  switch (evaluation.state) {
    case 'absent': {
      return { done: false, state: 'absent' };
    }
    case 'invalid': {
      log.warn(
        { activityType: ticket.activityType, reasons: evaluation.reasons },
        'reconcile.deliverable_invalid',
      );
      // The reasons go back into the step folder as well as onto the record:
      // a human producer working in their own editor never opens the web UI,
      // and without this the refusal is invisible where they are.
      await writeRejectionNotice(ticket, evaluation.reasons);
      // The receipt judged: the next sweep finds the same answer revisions and leaves an
      // unchanged, still-invalid result alone.
      await project(ticket.activityRecordId, () =>
        persister.mergeOutputData(ticket.activityRecordId, {
          deliverable: { state: 'invalid', reasons: evaluation.reasons, sha, receipt },
        }),
      );
      return { done: false, state: 'invalid', reasons: evaluation.reasons };
    }
    case 'ended': {
      const { marker } = evaluation;
      if (marker.status !== 'abandoned') {
        // failed / timed-out are workflow-authored outcomes (Phase 4); the
        // marker is the audit, not a verdict to deliver.
        await project(ticket.activityRecordId, () =>
          persister.mergeOutputData(ticket.activityRecordId, {
            deliverable: { state: 'ended', marker, sha, receipt },
          }),
        );
        return { done: false, state: 'ended' };
      }
      const projection = await verdictProjection(ticket);
      await resolveAndSignal(
        ticket,
        {
          outcome: 'abandoned',
          comments: marker.reason || null,
          payload: null,
          summary: 'abandoned',
          marker,
        },
        delivered,
        null,
        projection,
      );
      return { done: true, sha, outcome: 'abandoned' };
    }
    case 'valid': {
      const { result } = evaluation;
      const projection = await verdictProjection(ticket);
      // A structured step finishes its contract FROM THE DELIVERED PAYLOAD:
      // documents rendered, output persisted, routing hoisted — before the
      // workflow hears about it.
      const finalized = await finalizeStructured(spec(ticket).kind, ticket, result.payload);
      if (finalized.kind === 'rejected') {
        return applyEvaluationUnlocked(
          ticket,
          { state: 'invalid', reasons: [finalized.reason] },
          delivered,
        );
      }
      const structured = finalized.output;
      await resolveAndSignal(
        ticket,
        { ...result, comments: commentsOf(result, structured) },
        delivered,
        structured,
        projection,
      );
      return { done: true, sha, outcome: result.outcome };
    }
  }
}

// Ticket creation precedes the workflow's verdict-wait checkpoint. Defer an early delivered
// result without finalizing it or retaining a source bound to a missing park. A retained source
// always keeps its original envelope, including an accepted receipt after the park has moved.
async function verdictProjection(
  ticket: InteractiveTicketRow,
): Promise<CrStateProjection | undefined> {
  const existing = await getCrControlInputs().findBySource(ticket.changeRequestId, {
    kind: 'ticket',
    id: ticket.id,
  });
  if (existing !== null) return undefined;
  const projection = await getCrStateReader().read(ticket.changeRequestId);
  const park = projection?.state.park;
  const sources = [park?.sourceRef, ...(park?.sourceRefs ?? [])];
  if (
    projection?.state.lifecycle.kind !== 'active' ||
    park?.kind !== 'verdict_wait' ||
    !parkTakesVerdict(park) ||
    parseStepKey(ticket.stepKey ?? '')?.cycle !== park.cycle ||
    !sources.some((source) => source?.kind === 'ticket' && source.id === ticket.id)
  )
    throw new WorkflowSignalError(
      ticket.id,
      new Error('the exact ticket verdict park is not ready'),
    );
  return projection;
}

// Read-model projection is best-effort: retained documents, the accepted input and the
// resolved ticket own the delivery. A missing activity record is logged, never a 500.
async function project(activityRecordId: string, write: () => Promise<void>): Promise<void> {
  try {
    await write();
  } catch (error) {
    getLogger().warn({ activityRecordId, err: error }, 'reconcile.projection_failed');
  }
}

function spec(ticket: InteractiveTicketRow) {
  return getDeliverableSpec(ticket.activityType);
}

// A review contract hoists its rendered summary as `comments`; that is the
// text the ticket row and the gate interpreter read.
// A structured step finishes its contract FROM THE DELIVERED PAYLOAD through
// the engine. A payload the contract rejects (schema or gate) is an invalid
// deliverable — the same state a hand-written result.json that fails its
// spec lands in — never a half-record.
async function finalizeStructured(
  kind: ReturnType<typeof getDeliverableSpec>['kind'],
  ticket: InteractiveTicketRow,
  payload: unknown,
): Promise<{ kind: 'ok'; output: StructuredOutput | null } | { kind: 'rejected'; reason: string }> {
  if (kind !== 'structured' || payload === null) return { kind: 'ok', output: null };
  try {
    return { kind: 'ok', output: await finalizeContractOutput(ticket, payload) };
  } catch (error) {
    if (error instanceof ContractRejectedError) return { kind: 'rejected', reason: error.reason };
    throw error;
  }
}

function commentsOf(
  result: DeliverableResult,
  structured: Awaited<ReturnType<typeof finalizeContractOutput>>,
): string | null {
  // A finalized contract's decision part, through the reader (either layout).
  const hoisted = structured === null ? null : readReviewerVerdict(structured).comments;
  return result.comments ?? hoisted;
}

// The read-model projection of a delivered verdict: the verdict keys on the
// record (beside a finalized contract's output) and the delivering sha.
async function projectVerdict(
  ticket: InteractiveTicketRow,
  result: DeliveredVerdict,
  sha: string | null,
  structured: Awaited<ReturnType<typeof finalizeContractOutput>>,
  resolvedByUserId: string | null,
  resolvedAt: Date | null,
): Promise<void> {
  const persister = getArtifactPersister();
  // Keep whatever richer output the record already carries — a finalized
  // structured contract, or the intake's persisted `assessment` — and only
  // add the verdict keys beside it. The announce's `human_task` envelope is
  // the one shape a verdict may replace.
  const existingShape = await currentShape(ticket.activityRecordId);
  const richer = existingShape !== null && existingShape !== 'human_task';
  await recordVerdictOnActivity({
    activityRecordId: ticket.activityRecordId,
    ticketId: ticket.id,
    activityType: ticket.activityType,
    outcome: result.outcome,
    comments: result.comments,
    resolvedAt,
    resolvedByUserId,
    keepShape: structured !== null || richer,
  });
  // The announce left the record at `waiting`; a delivered result is what
  // ends that. Without this flip a downstream step declaring this one as a
  // required prior output finds "no successful record" and fails, even
  // though the verdict is delivered and the ticket resolved.
  await project(ticket.activityRecordId, () =>
    persister.markDelivered(ticket.activityRecordId, sha, deliveredStatus(structured, result)),
  );
  // Clear a stale `deliverable: {state: 'invalid', ...}` left by an earlier
  // rejected cycle on THIS SAME record (a reject → fix → recommit sequence,
  // CR-10 live). `mergeOutputData` only overwrites the keys it is given — an
  // accepted delivery that never touches `deliverable` leaves the old
  // refusal sitting there forever, and every UI surface reads that field as
  // authoritative over a plain `success` status, so the step reads
  // "rejected" long after it wasn't. An abandoned marker is projected here only after
  // delivery succeeds, so a lost acknowledgement cannot suppress its committed retry.
  // Both callers of `projectVerdict` (the normal accept path AND
  // `rebuildTicketProjection`'s repair path) converge here, so this is the
  // one place that has to get it right.
  if (result.outcome !== 'abandoned') {
    await project(ticket.activityRecordId, () =>
      persister.mergeOutputData(ticket.activityRecordId, { deliverable: { state: 'valid', sha } }),
    );
  } else if (result.marker !== undefined) {
    await project(ticket.activityRecordId, () =>
      persister.mergeOutputData(ticket.activityRecordId, {
        deliverable: { state: 'ended', marker: result.marker, sha },
      }),
    );
  }
  // Last: every row of the interactive attempt is written, so the Run Recorder
  // may capture it (run-analysis-service 2.5).
  await project(ticket.activityRecordId, () => persister.markCaptureReady(ticket.activityRecordId));
}

function deliveredStatus(
  structured: StructuredOutput | null,
  result: DeliveredVerdict,
): 'blocked' | 'failed' | 'success' {
  if (structured !== null && readDelivery(structured).completion?.handoff !== undefined)
    return 'blocked';
  return result.outcome === 'abandoned' ? 'failed' : 'success';
}

// Tolerant like every other projection write: a ticket whose record row is
// gone (or never existed) simply has no shape to keep.
async function currentShape(activityRecordId: string): Promise<string | null> {
  try {
    const existing = await getArtifactPersister().readOutputData(activityRecordId);
    const shape = existing?.['shape'];
    return typeof shape === 'string' ? shape : null;
  } catch (error) {
    getLogger().debug({ err: error }, 'reconcile.output_read_failed');
    return null;
  }
}

// A retry keeps its first captured receipt while the normal source conflict check still
// rejects a changed outcome, comment or routing payload.
async function deliveryInputData(
  ticket: InteractiveTicketRow,
  result: DeliveredVerdict,
  sha: string | null,
  structured: StructuredOutput | null,
  resolvedByUserId: string | null,
): Promise<Record<string, unknown>> {
  const existing = await getCrControlInputs().findBySource(ticket.changeRequestId, {
    kind: 'ticket',
    id: ticket.id,
  });
  const delivery = existing === null ? { sha, resolvedByUserId } : existing.data['delivery'];
  return {
    ...(result.comments === null ? {} : { comments: result.comments }),
    ...(structured === null ? {} : { routing: hoistedRouting(structured) }),
    ...(delivery === undefined ? {} : { delivery }),
  };
}

// Signal, then resolve, then project. The signal is the one step that can
// fail (worker down, Temporal unreachable); failing BEFORE the resolve keeps
// the ticket pending so the next sweep retries with the same committed
// verdict. The resolve is compare-and-set on `pending`: a null means another
// path resolved the ticket in the meantime, and there is nothing to project.
async function resolveAndSignal(
  ticket: InteractiveTicketRow,
  result: DeliveredVerdict,
  delivered: Delivered,
  structured: Awaited<ReturnType<typeof finalizeContractOutput>>,
  projection: CrStateProjection | undefined,
): Promise<void> {
  const { sha } = delivered;
  // Who resolved it = who the delivering inlet said acted (the UI scribe, a session's submit); a
  // sweep that found the delivery leaves it to the assignee.
  const resolvedByUserId = delivered.by === undefined ? ticket.assigneeUserId : delivered.by;
  // Order (Phase 9): SIGNAL, then RESOLVE, then PROJECT.
  //   signal first — a failure here leaves the ticket PENDING and the record
  //     unprojected (nothing below ran), so the next sweep finds the delivery
  //     against no projected receipt and retries; the verdict stays in the store;
  //   resolve next, compare-and-set — a second path that got here first has
  //     already closed the ticket, and this one changes nothing;
  //   project last — the read model follows the durable facts.
  try {
    if (result.outcome === 'answered') throw new Error('Ask answers use their own typed input');
    await requireCrInput({
      changeRequestId: ticket.changeRequestId,
      action: { kind: 'verdict', activityType: ticket.activityType, outcome: result.outcome },
      source: { kind: 'ticket', id: ticket.id },
      data: await deliveryInputData(ticket, result, sha, structured, resolvedByUserId),
      ...(projection === undefined ? {} : { projection }),
    });
  } catch (error) {
    // Nothing changed: the ticket is still pending, the verdict is in the store.
    // The caller learns the workflow never got it; the next sweep retries.
    getLogger().warn(
      { workflowId: workflowIdFor(ticket.changeRequestId), err: error },
      'reconcile.signal_failed',
    );
    throw new WorkflowSignalError(ticket.id, error);
  }
  await resolveAndProject(ticket, result, sha, structured, resolvedByUserId);
}

async function resolveAndProject(
  ticket: InteractiveTicketRow,
  result: DeliveredVerdict,
  sha: string | null,
  structured: StructuredOutput | null,
  resolvedByUserId: string | null,
): Promise<void> {
  const resolved = await getInteractiveTicketService().resolve(ticket.id, {
    outcome: result.outcome,
    ...(result.comments !== null && { comments: result.comments }),
    resolvedByUserId,
  });
  if (resolved === null) {
    getLogger().info({ activityType: ticket.activityType }, 'reconcile.already_resolved');
    return;
  }
  await projectVerdict(resolved, result, sha, structured, resolvedByUserId, resolved.resolvedAt);
  // The LAST write in this seam. The ticket adapter already bumped on the
  // resolve; a refetch fired by that one could read before `deliveredSha`
  // and the verdict comment landed — this bump is what makes the page see
  // them.
  await getCrChangeNotifier().bump(
    ticket.changeRequestId,
    'verdict.projected',
    ticket.phaseId ?? undefined,
  );
  getLogger().info(
    { activityType: ticket.activityType, outcome: result.outcome, sha },
    'reconcile.step_done',
  );
}

// ── read only: would a pass move it? ─────────────────────────────────────────

// What a reconcile pass would find for one pending ticket's deliverable right now, and whether it
// would deliver it (_plans/change-request-agent-interface.md 3.1, `reconcile_cr`'s policy). Read
// only: no sync from origin, no import, no projection, no resolve, no signal, no orphan cancel.
// `moves` is true only for what a pass resolves and signals — a valid result, or an `abandoned`
// marker — at answer revisions the record was not already projected from.
export type CommittedDeliverableState =
  | DeliverableEvaluation['state']
  | 'not_pending'
  | 'no_step'
  | 'unchanged';

export interface CommittedDeliverable {
  ticketId: string;
  state: CommittedDeliverableState;
  moves: boolean;
}

export async function committedDeliverableOf(
  ticket: InteractiveTicketRow,
): Promise<CommittedDeliverable> {
  const of = (state: CommittedDeliverableState, moves = false): CommittedDeliverable => ({
    ticketId: ticket.id,
    state,
    moves,
  });
  if (ticket.status !== 'pending') return of('not_pending');
  if (ticket.stepKey === null) return of('no_step');
  // A run's ask delivers nothing into the step folder (05-asking-the-person): a person answers it
  // on the page.
  if (ticket.kind === 'ask') return of('unchanged');
  const accepted = await readStoredDelivery(ticket);
  if (accepted === null) return of('absent');
  if (accepted !== undefined) {
    if (accepted.source.receipt?.accepted === false) return of('unchanged');
    return of(accepted.result.outcome === 'abandoned' ? 'ended' : 'valid', true);
  }
  const { folder, receipt } = await storedStepFolder(ticket, ticket.stepKey);
  if (receipt !== null && (await lastProjected(ticket.activityRecordId, 'receipt')) === receipt) {
    return of('unchanged');
  }
  const evaluation = evaluateDeliverable(getDeliverableSpec(ticket.activityType), folder);
  const moves =
    evaluation.state === 'valid' ||
    (evaluation.state === 'ended' && evaluation.marker.status === 'abandoned');
  return of(evaluation.state, moves);
}
