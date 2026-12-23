// The rules of the CR's own records (_plans/one-cr-store.md, 6.3 and 6.4), one per change of
// `changes-records.ts`, listed in `apply.ts`'s `RULES`. Each holds what its old table's
// constraint or guarded `UPDATE … WHERE` held, so a caller that decided on a document the store
// has moved past is refused rather than applied twice:
//
//   - a redo's number is the change request's highest plus one, and an execution id files one
//     redo (`redo_requests` (change_request_id, number) and `execution_id` unique);
//   - one open steer per change request (`step_ins_one_open_steer`);
//   - one open merge conflict per change request (`base_conflicts_one_open_per_cr`), and the redo a
//     merge conflict names is one of the change request's (the foreign key
//     `base_conflicts.redo_request_id → redo_requests`);
//   - one action per decision, and per (purpose, action key) (`model_decisions`
//     (change_request_id, purpose, action_key) unique);
//   - revision n+1 follows revision n (`functional_area_list_revisions` (change_request_id,
//     revision) unique, `revision >= 1`).
//
// The foreign keys from a comment and a step-in to their attempt (`step_comments` and
// `step_ins.activity_record_id → activity_records`) are held where the attempt can be read: the
// store-backed ports read `ICrStore.attempts` before they apply (`core/cr-store-facts/`), and the
// contract cases "a comment / a step-in on an attempt the change request does not have is
// refused" (`test/port-contracts/CrStore.contract.ts`) hold them. A deleted attempt or redo went
// with its change request, and so does the document: nothing cascades within it.

import type {
  CrView,
  CrViewBaseConflict,
  CrViewDecisionAction,
  CrViewRedo,
  CrViewStepIn,
} from '@rogo/api-schemas';

import { phaseStepId } from '../../deliverables/layout.js';
import type { CrChange } from './changes.js';
import type { RecordChange } from './changes-records.js';
import { CrChangeRefusedError, type CrDocument } from './document.js';

type Change<K extends RecordChange['kind']> = Extract<CrChange, { kind: K }>;

// A patch's fields that are set: an absent field leaves the record's own.
function definedOf<T extends object>(patch: T): { [K in keyof T]-?: Exclude<T[K], undefined> } {
  return Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined)) as {
    [K in keyof T]-?: Exclude<T[K], undefined>;
  };
}

function withView(doc: CrDocument, view: Partial<CrView>): CrDocument {
  return { view: { ...doc.view, ...view }, generation: doc.generation };
}

// ── Redos ──

// A redo not applied that a newer one replaces: never prepared, or its update from main
// conflicted.
function supersededByNewer(redo: CrViewRedo): boolean {
  return redo.appliedAt === null && (redo.outcome === null || redo.outcome === 'update_conflicted');
}

function redoFiled(doc: CrDocument, change: Change<'redoFiled'>): CrDocument {
  const redos = doc.view.redos ?? [];
  const { redo } = change;
  if (redos.some((one) => one.id === redo.id)) {
    throw new CrChangeRefusedError(change.kind, `redo ${redo.id} exists`);
  }
  const next = Math.max(0, ...redos.map((one) => one.number)) + 1;
  if (redo.number !== next) {
    throw new CrChangeRefusedError(
      change.kind,
      `redo number ${String(redo.number)} does not follow ${String(next - 1)}`,
    );
  }
  if (redo.executionId !== null && redos.some((one) => one.executionId === redo.executionId)) {
    throw new CrChangeRefusedError(change.kind, `execution ${redo.executionId} filed a redo`);
  }
  return withView(doc, {
    redos: [
      ...redos.map((one) =>
        supersededByNewer(one) ? { ...one, outcome: 'superseded' as const } : one,
      ),
      redo,
    ],
  });
}

function withRedo(
  doc: CrDocument,
  change: Change<'redoHeadKept' | 'redoStamped'>,
  guard: (redo: CrViewRedo) => string | null,
  next: (redo: CrViewRedo) => CrViewRedo,
): CrDocument {
  const redos = doc.view.redos ?? [];
  const redo = redos.find((one) => one.id === change.redoId);
  if (redo === undefined) throw new CrChangeRefusedError(change.kind, `no redo ${change.redoId}`);
  const why = guard(redo);
  if (why !== null) throw new CrChangeRefusedError(change.kind, `redo ${redo.id} ${why}`);
  return withView(doc, { redos: redos.map((one) => (one.id === redo.id ? next(one) : one)) });
}

function redoHeadKept(doc: CrDocument, change: Change<'redoHeadKept'>): CrDocument {
  return withRedo(
    doc,
    change,
    (redo) => (redo.headBefore === null ? null : 'kept its head already'),
    (redo) => ({ ...redo, headBefore: change.sha }),
  );
}

function redoStamped(doc: CrDocument, change: Change<'redoStamped'>): CrDocument {
  const stamped = withRedo(
    doc,
    change,
    () => null,
    (redo) => ({ ...redo, ...definedOf(change.stamp) }),
  );
  if (!change.clear) return stamped;
  const prefixes = new Set(change.clear.prefixes);
  const ids = new Set(change.clear.recordIds);
  const keep = (row: { activityRecordId: string }) => !ids.has(row.activityRecordId);
  const view = stamped.view;
  const runs = view.runs?.map((run) => {
    if (run.id !== view.currentRunId) return run;
    const clearPhases = run.steps.some(
      (step) => step.kind === 'child_workflow' && prefixes.has(step.stepKey),
    );
    const steps = run.steps.filter((step) => {
      if (step.phaseNumber === null) return !prefixes.has(step.stepKey);
      return !clearPhases && !prefixes.has(phaseStepId(step.phaseNumber, step.stepKey));
    });
    return { ...run, steps };
  });
  return withView(stamped, {
    ...(runs && { runs }),
    ...(view.comments && { comments: view.comments.filter((row) => keep(row)) }),
    ...(view.stepIns && { stepIns: view.stepIns.filter((row) => keep(row)) }),
    ...(view.asks && { asks: view.asks.filter((row) => keep(row)) }),
    ...(view.disputes && { disputes: view.disputes.filter((row) => keep(row)) }),
  });
}

// ── Step-ins ──

function isOpenSteer(stepIn: Pick<CrViewStepIn, 'mode' | 'outcome'>): boolean {
  return stepIn.mode === 'steer' && (stepIn.outcome === 'pending' || stepIn.outcome === 'stopped');
}

function stepInRequested(doc: CrDocument, change: Change<'stepInRequested'>): CrDocument {
  const stepIns = doc.view.stepIns ?? [];
  const { stepIn } = change;
  if (stepIns.some((one) => one.id === stepIn.id)) {
    throw new CrChangeRefusedError(change.kind, `step-in ${stepIn.id} exists`);
  }
  if (isOpenSteer(stepIn) && stepIns.some((one) => isOpenSteer(one))) {
    throw new CrChangeRefusedError(change.kind, 'the change request has an open steer');
  }
  return withView(doc, { stepIns: [...stepIns, stepIn] });
}

function stepInMoved(doc: CrDocument, change: Change<'stepInMoved'>): CrDocument {
  const stepIns = doc.view.stepIns ?? [];
  const stepIn = stepIns.find((one) => one.id === change.stepInId);
  if (stepIn === undefined) {
    throw new CrChangeRefusedError(change.kind, `no step-in ${change.stepInId}`);
  }
  if (!change.from.includes(stepIn.outcome)) {
    throw new CrChangeRefusedError(change.kind, `step-in ${stepIn.id} is ${stepIn.outcome}`);
  }
  const moved: CrViewStepIn = { ...stepIn, ...definedOf(change.patch), outcome: change.to };
  if (isOpenSteer(moved) && stepIns.some((one) => one.id !== stepIn.id && isOpenSteer(one))) {
    throw new CrChangeRefusedError(change.kind, 'the change request has an open steer');
  }
  return withView(doc, { stepIns: stepIns.map((one) => (one.id === stepIn.id ? moved : one)) });
}

function stepInClaimed(doc: CrDocument, change: Change<'stepInClaimed'>): CrDocument {
  const stepIns = doc.view.stepIns ?? [];
  const stepIn = stepIns.find((one) => one.id === change.stepInId);
  if (stepIn?.outcome !== 'carried_on' || stepIn.carryOnRecordId !== null) {
    throw new CrChangeRefusedError(change.kind, `step-in ${change.stepInId} is not claimable`);
  }
  return withView(doc, {
    stepIns: stepIns.map((one) =>
      one.id === stepIn.id ? { ...one, carryOnRecordId: change.recordId } : one,
    ),
  });
}

function stepInsSuperseded(doc: CrDocument, change: Change<'stepInsSuperseded'>): CrDocument {
  const stepIns = doc.view.stepIns ?? [];
  const ids = new Set(change.stepInIds);
  for (const stepInId of ids) {
    const stepIn = stepIns.find((one) => one.id === stepInId);
    if (stepIn === undefined || stepIn.outcome === 'superseded') {
      throw new CrChangeRefusedError(change.kind, `step-in ${stepInId} cannot be superseded`);
    }
  }
  return withView(doc, {
    stepIns: stepIns.map((one) =>
      ids.has(one.id)
        ? { ...one, outcome: 'superseded' as const, endedAt: one.endedAt ?? change.endedAt }
        : one,
    ),
  });
}

function stepInRemoved(doc: CrDocument, change: Change<'stepInRemoved'>): CrDocument {
  const stepIns = doc.view.stepIns ?? [];
  if (!stepIns.some((one) => one.id === change.stepInId)) {
    throw new CrChangeRefusedError(change.kind, `no step-in ${change.stepInId}`);
  }
  return withView(doc, { stepIns: stepIns.filter((one) => one.id !== change.stepInId) });
}

// ── Step comments ──

function stepCommentFiled(doc: CrDocument, change: Change<'stepCommentFiled'>): CrDocument {
  const comments = doc.view.comments ?? [];
  if (comments.some((one) => one.id === change.comment.id)) {
    throw new CrChangeRefusedError(change.kind, `comment ${change.comment.id} exists`);
  }
  return withView(doc, { comments: [...comments, change.comment] });
}

// ── Merge conflicts ──

type ConflictChange = Change<
  | 'baseConflictRecordAdded'
  | 'baseConflictClaimed'
  | 'baseConflictLeaseRenewed'
  | 'baseConflictProposed'
  | 'baseConflictProposalFailed'
  | 'baseConflictDecided'
  | 'baseConflictResolved'
>;

function withConflict(
  doc: CrDocument,
  change: ConflictChange,
  guard: (conflict: CrViewBaseConflict) => string | null,
  next: (conflict: CrViewBaseConflict) => CrViewBaseConflict,
): CrDocument {
  const conflicts = doc.view.baseConflicts ?? [];
  const conflict = conflicts.find((one) => one.id === change.conflictId);
  if (conflict === undefined) {
    throw new CrChangeRefusedError(change.kind, `no merge conflict ${change.conflictId}`);
  }
  const why = guard(conflict);
  if (why !== null)
    throw new CrChangeRefusedError(change.kind, `merge conflict ${conflict.id} ${why}`);
  return withView(doc, {
    baseConflicts: conflicts.map((one) => (one.id === conflict.id ? next(one) : one)),
  });
}

const openOnly = (conflict: CrViewBaseConflict): string | null =>
  conflict.status === 'open' ? null : `is ${conflict.status}`;

const heldBy =
  (holder: string) =>
  (conflict: CrViewBaseConflict): string | null =>
    conflict.proposalState === 'running' && conflict.leaseHolder === holder
      ? null
      : `is not running under ${holder}`;

function baseConflictOpened(doc: CrDocument, change: Change<'baseConflictOpened'>): CrDocument {
  const conflicts = doc.view.baseConflicts ?? [];
  const { conflict } = change;
  if (conflicts.some((one) => one.id === conflict.id)) {
    throw new CrChangeRefusedError(change.kind, `merge conflict ${conflict.id} exists`);
  }
  if (
    conflict.redoRequestId !== null &&
    !(doc.view.redos ?? []).some((redo) => redo.id === conflict.redoRequestId)
  ) {
    throw new CrChangeRefusedError(change.kind, `no redo ${conflict.redoRequestId}`);
  }
  return withView(doc, {
    baseConflicts: [
      ...conflicts.map((one) =>
        one.status === 'open'
          ? { ...one, status: 'superseded' as const, updatedAt: change.at }
          : one,
      ),
      conflict,
    ],
  });
}

function baseConflictRecordAdded(
  doc: CrDocument,
  change: Change<'baseConflictRecordAdded'>,
): CrDocument {
  return withConflict(
    doc,
    change,
    (conflict) =>
      openOnly(conflict) ??
      (conflict.recordIds.includes(change.recordId) ? `holds ${change.recordId}` : null),
    (conflict) => ({
      ...conflict,
      recordIds: [...conflict.recordIds, change.recordId],
      updatedAt: change.at,
    }),
  );
}

// Queued, or running past its lease (or with none).
export function baseConflictClaimable(conflict: CrViewBaseConflict, now: string): boolean {
  if (conflict.status !== 'open') return false;
  if (conflict.proposalState === 'queued') return true;
  return (
    conflict.proposalState === 'running' &&
    (conflict.leaseExpiresAt === null || Date.parse(conflict.leaseExpiresAt) <= Date.parse(now))
  );
}

function baseConflictClaimed(doc: CrDocument, change: Change<'baseConflictClaimed'>): CrDocument {
  return withConflict(
    doc,
    change,
    (conflict) => (baseConflictClaimable(conflict, change.at) ? null : 'is not claimable'),
    (conflict) => ({
      ...conflict,
      proposalState: 'running',
      leaseHolder: change.holder,
      leaseExpiresAt: change.leaseExpiresAt,
      updatedAt: change.at,
    }),
  );
}

function baseConflictLeaseRenewed(
  doc: CrDocument,
  change: Change<'baseConflictLeaseRenewed'>,
): CrDocument {
  return withConflict(
    doc,
    change,
    (conflict) => openOnly(conflict) ?? heldBy(change.holder)(conflict),
    (conflict) => ({ ...conflict, leaseExpiresAt: change.leaseExpiresAt, updatedAt: change.at }),
  );
}

function baseConflictProposed(doc: CrDocument, change: Change<'baseConflictProposed'>): CrDocument {
  const proposals = new Map(change.proposals.map((one) => [one.itemId, one.proposal]));
  return withConflict(doc, change, heldBy(change.holder), (conflict) => ({
    ...conflict,
    proposalState: 'proposed',
    proposalError: null,
    leaseHolder: null,
    leaseExpiresAt: null,
    proposedBy: change.agentId,
    updatedAt: change.at,
    items: conflict.items.map((item) => {
      const proposal = proposals.get(item.id);
      return proposal === undefined
        ? item
        : { ...item, proposal: { ...proposal, why: [...proposal.why] }, updatedAt: change.at };
    }),
  }));
}

function baseConflictProposalFailed(
  doc: CrDocument,
  change: Change<'baseConflictProposalFailed'>,
): CrDocument {
  return withConflict(doc, change, heldBy(change.holder), (conflict) => ({
    ...conflict,
    proposalState: 'failed',
    proposalError: change.error,
    leaseHolder: null,
    leaseExpiresAt: null,
    updatedAt: change.at,
  }));
}

// Whether a requeue may take it: its holder's `running`, or — with no holder — `failed`.
export function baseConflictRequeueable(
  conflict: CrViewBaseConflict,
  holder: string | null,
): boolean {
  return holder === null
    ? conflict.proposalState === 'failed'
    : conflict.proposalState === 'running' && conflict.leaseHolder === holder;
}

function baseConflictRequeued(doc: CrDocument, change: Change<'baseConflictRequeued'>): CrDocument {
  const conflicts = doc.view.baseConflicts ?? [];
  const ids = new Set(change.conflictIds);
  for (const conflictId of ids) {
    const conflict = conflicts.find((one) => one.id === conflictId);
    if (conflict === undefined || !baseConflictRequeueable(conflict, change.holder)) {
      throw new CrChangeRefusedError(change.kind, `merge conflict ${conflictId} cannot requeue`);
    }
  }
  return withView(doc, {
    baseConflicts: conflicts.map((one) =>
      ids.has(one.id)
        ? {
            ...one,
            proposalState: 'queued' as const,
            proposalError: null,
            leaseHolder: null,
            leaseExpiresAt: null,
            updatedAt: change.at,
          }
        : one,
    ),
  });
}

function baseConflictDecided(doc: CrDocument, change: Change<'baseConflictDecided'>): CrDocument {
  return withConflict(
    doc,
    change,
    (conflict) =>
      openOnly(conflict) ??
      (conflict.items.some((item) => item.id === change.itemId) ? null : `has no ${change.itemId}`),
    (conflict) => ({
      ...conflict,
      items: conflict.items.map((item) =>
        item.id === change.itemId
          ? { ...item, decision: change.decision, updatedAt: change.decision.at }
          : item,
      ),
    }),
  );
}

function baseConflictResolved(doc: CrDocument, change: Change<'baseConflictResolved'>): CrDocument {
  return withConflict(
    doc,
    change,
    (conflict) =>
      openOnly(conflict) ??
      (conflict.items.every((item) => item.decision !== null) ? null : 'has undecided conflicts'),
    (conflict) => ({
      ...conflict,
      status: 'resolved',
      mergeSha: change.mergeSha,
      resolvedBy: change.by,
      resolvedAt: change.at,
      updatedAt: change.at,
    }),
  );
}

function baseConflictsSuperseded(
  doc: CrDocument,
  change: Change<'baseConflictsSuperseded'>,
): CrDocument {
  const conflicts = doc.view.baseConflicts ?? [];
  const ids = new Set(change.conflictIds);
  for (const conflictId of ids) {
    if (conflicts.find((one) => one.id === conflictId)?.status !== 'open') {
      throw new CrChangeRefusedError(change.kind, `merge conflict ${conflictId} is not open`);
    }
  }
  return withView(doc, {
    baseConflicts: conflicts.map((one) =>
      ids.has(one.id) ? { ...one, status: 'superseded' as const, updatedAt: change.at } : one,
    ),
  });
}

// ── Decision actions ──

// Why a decision may not record an action on this document; null when it may.
export function decisionActionRefusal(
  actions: readonly CrViewDecisionAction[],
  action: Pick<CrViewDecisionAction, 'decisionId' | 'purpose' | 'actionKey'>,
): 'decision_acted' | 'step_acted' | null {
  if (actions.some((one) => one.decisionId === action.decisionId)) return 'decision_acted';
  if (actions.some((one) => one.purpose === action.purpose && one.actionKey === action.actionKey)) {
    return 'step_acted';
  }
  return null;
}

function decisionActionRecorded(
  doc: CrDocument,
  change: Change<'decisionActionRecorded'>,
): CrDocument {
  const actions = doc.view.decisionActions ?? [];
  const why = decisionActionRefusal(actions, change.action);
  if (why !== null) {
    throw new CrChangeRefusedError(change.kind, `decision ${change.action.decisionId}: ${why}`);
  }
  return withView(doc, { decisionActions: [...actions, change.action] });
}

function decisionActionSettled(
  doc: CrDocument,
  change: Change<'decisionActionSettled'>,
): CrDocument {
  const actions = doc.view.decisionActions ?? [];
  const action = actions.find((one) => one.decisionId === change.decisionId);
  if (action?.outcome !== null) {
    throw new CrChangeRefusedError(change.kind, `decision ${change.decisionId} is not unsettled`);
  }
  return withView(doc, {
    decisionActions: actions.map((one) =>
      one.decisionId === change.decisionId
        ? { ...one, outcome: change.outcome, detail: change.detail, settledAt: change.at }
        : one,
    ),
  });
}

// ── Functional area list ──

function areaListRevised(doc: CrDocument, change: Change<'areaListRevised'>): CrDocument {
  const revisions = doc.view.areaListRevisions ?? [];
  const last = revisions.at(-1)?.revision ?? 0;
  if (change.revision.revision !== last + 1) {
    throw new CrChangeRefusedError(
      change.kind,
      `revision ${String(change.revision.revision)} does not follow ${String(last)}`,
    );
  }
  if (revisions.some((one) => one.id === change.revision.id)) {
    throw new CrChangeRefusedError(change.kind, `revision ${change.revision.id} exists`);
  }
  return withView(doc, { areaListRevisions: [...revisions, change.revision] });
}

type RecordRules = {
  readonly [K in RecordChange['kind']]: (
    doc: CrDocument,
    change: Extract<CrChange, { kind: K }>,
  ) => CrDocument;
};

export const RECORD_RULES: RecordRules = {
  redoFiled,
  redoHeadKept,
  redoStamped,
  stepInRequested,
  stepInMoved,
  stepInClaimed,
  stepInsSuperseded,
  stepInRemoved,
  stepCommentFiled,
  baseConflictOpened,
  baseConflictRecordAdded,
  baseConflictClaimed,
  baseConflictLeaseRenewed,
  baseConflictProposed,
  baseConflictProposalFailed,
  baseConflictRequeued,
  baseConflictDecided,
  baseConflictResolved,
  baseConflictsSuperseded,
  decisionActionRecorded,
  decisionActionSettled,
  areaListRevised,
};
