// Operator override of a parked review gate (_plans/review-override.md).
//
// A gate parks when its cycles run out with a rejection outstanding, or when a
// reviewer produced no verdict. Resume re-runs it and a redo rewinds it;
// neither says "that review is wrong, go on". This does: the gate counts as
// passed and the run moves to the next step.
//
// The override is on the record before the workflow hears of it. `override.md`
// is committed IN THE OPERATOR'S NAME into the step folder of every reviewer
// of the gate's last cycle, beside the verdict it overrides, and the workflow
// then publishes `cr.gate.overridden`. The reviewers' own records keep their
// verdicts — nothing here rewrites what a reviewer said.
// A phase closer's acceptance uses the same control path, naming its exact
// attempt and recording the blocked steps (or unreadable statuses) beside it.

import path from 'node:path';
import { type CompletionAuthorization, isTerminalCrStatus } from '@rogo/api-schemas';
import { getLogger } from '../../logger.js';
import { getRepositoryService } from '../../organization/core/ports/RepositoryService.port.js';
import { agentField } from '../../platform/core/audit/action.js';
import { personText } from '../../platform/core/audit/text.js';
import { emitAudit } from '../../platform/core/ports/AuditEmitter.port.js';
import type { ActionAuditContext } from '../../shared/core/domain/action-audit.js';
import { CrNotControllableError } from '../../shared/core/domain/errors.js';
import { getGitService } from '../../shared/core/ports/GitService.port.js';
import { notFound } from '../../shared/features/_shared/httpErrors.js';
import { labelParkAction } from '../core/decide/park-triage/action-labels.js';
import {
  crDocsDirRel,
  deliverStepFiles,
  OVERRIDE_MD,
  parseStepKey,
  stepFileRel,
} from '../core/deliverables/index.js';
import {
  authorizationsForRecords,
  CompletionAuthorizationStaleError,
} from '../core/doer-reviewer/completion-authorizations.js';
import type { PhaseCloserBlock } from '../core/domain/phase-closer-block.js';
import type { CrSnapshot, SnapshotActivityRecord } from '../core/domain/snapshot.js';
import { workflowIdFor } from '../core/domain/workflow-id.js';
import { gatePositionOf } from '../core/gate-history/gate.js';
import { readCrStateView } from '../core/pipeline/read-cr-state-view.js';
import { getChangeRequestService } from '../core/ports/ChangeRequestService.port.js';
import { getCrEvidence } from '../core/ports/CrEvidence.port.js';
import { getCrSnapshotService } from '../core/ports/CrSnapshotService.port.js';
import { getReviewFollowUps } from '../core/ports/ReviewFollowUps.port.js';
import { getVerificationRunner } from '../core/ports/VerificationRunner.port.js';
import { deliveredTreePort } from '../core/review-protocol/delivered-tree.js';
import { adaptedDeliveryOf } from '../core/review-protocol/deliveries.js';
import { followUpsFromOverride } from '../core/review-protocol/follow-ups.js';
import { requireCrInput } from '../core/state/control-inputs.js';
import { protocolContractLookup } from '../core/structured-contract/protocol-lookup.js';
import { assertCompletionBindingCurrent } from '../core/verification/completion-binding.js';
import type { ParkedGate } from '../infrastructure/temporal/workflows/workflow-state.js';

import { assertWorkflowCanAct } from './control.js';

export interface OverrideReviewResult {
  workflowId: string;
  stepIndex: number;
  phaseId: string | null;
  // Repo-relative `override.md` paths committed, one per reviewer.
  recorded: string[];
}

// The gate an override was asked for (the agent interface's `approve`, _plans/change-request-
// agent-interface.md 4.2) is no longer the one the running workflow is parked on: the run went on
// and parked again elsewhere, so the approval is about a gate nobody is looking at. Nothing is
// committed or signalled. The CR routes answer it 409 STALE.
export class ParkedGateMovedError extends Error {
  readonly code = 'STALE' as const;
  constructor(
    readonly changeRequestId: string,
    readonly expected: ExpectedGate,
    readonly actual: ExpectedGate,
  ) {
    super(
      `the override was asked for the gate at step ${String(expected.stepIndex)}${
        expected.phaseId === null ? '' : ` of phase ${expected.phaseId}`
      }; the run is parked on the gate at step ${String(actual.stepIndex)}${
        actual.phaseId === null ? '' : ` of phase ${actual.phaseId}`
      } now${
        expected.activityRecordId === undefined && actual.activityRecordId === undefined
          ? ''
          : ` (expected closer ${expected.activityRecordId ?? 'none'}, actual closer ${actual.activityRecordId ?? 'none'})`
      }`,
    );
    this.name = 'ParkedGateMovedError';
  }
}

// A parked gate as a caller names it.
export interface ExpectedGate {
  stepIndex: number;
  phaseId: string | null;
  activityRecordId?: string | undefined;
}

async function overrideFollowUps(
  id: string,
  gate: ParkedGate,
  records: readonly SnapshotActivityRecord[],
  keys: readonly string[],
) {
  const gateIds = new Set(gate.activityRecordIds);
  const deliveries = records
    .filter((record) => gateIds.has(record.id))
    .flatMap((record) => {
      const delivery = adaptedDeliveryOf(record, protocolContractLookup);
      return delivery === null ? [] : [delivery];
    });
  const entries = deliveries.map((delivery) => delivery.entry);
  const currentKeys = new Set(keys);
  const definition = await getChangeRequestService().readDefinition(id);
  return deliveries.flatMap(({ record, entry }) => {
    const key = record.inputData?.['stepKey'];
    if (entry.side !== 'reviewer' || typeof key !== 'string' || !currentKeys.has(key)) return [];
    const parsed = parseStepKey(key);
    if (parsed === null) return [];
    return followUpsFromOverride(
      {
        changeRequestId: id,
        stepId: gatePositionOf(key, record.activityType, definition)?.gateStepId ?? parsed.stepId,
        raisedBy: record.activityType,
        round: parsed.cycle,
      },
      entry.findings,
      entries,
    );
  });
}

async function fileOverrideFollowUps(
  followUps: Awaited<ReturnType<typeof overrideFollowUps>>,
): Promise<void> {
  if (followUps.length === 0) return;
  const filer = getReviewFollowUps();
  if (filer.fileRequired === undefined)
    throw new Error('Required override follow-up filing is unavailable.');
  await filer.fileRequired(followUps);
}

// `context` is the agent interface's act (_plans/change-request-agent-interface.md 2.7), written
// onto the `cr.control_requested` line. A repeat of an override already applied is refused
// `not-parked-on-a-review` — the run has gone on — so it is never sent twice. `expected` is the
// gate the caller decided on (the agent interface's `approve`): checked against the live one right
// before anything is written, `ParkedGateMovedError` when it moved. A closer acceptance always
// supplies it; ordinary review callers may keep naming only their reason.
export async function overrideReview(
  id: string,
  reason: string,
  userId: string | null,
  context?: ActionAuditContext,
  expected?: ExpectedGate,
): Promise<OverrideReviewResult> {
  const cr = await getChangeRequestService().findById(id);
  if (!cr) throw notFound('ChangeRequest', id);
  if (cr.status === 'draft') throw new CrNotControllableError(id, 'not-started');
  if (isTerminalCrStatus(cr.status)) throw new CrNotControllableError(id, cr.status);

  const workflowId = workflowIdFor(cr.id);
  await assertWorkflowCanAct(id, workflowId);

  // The gate is the one the RUNNING workflow says it is parked on — never one
  // the client names. A CR parked on anything else has no review to override.
  const live = await readCrStateView(id);
  const gate = live?.parkedGate ?? null;
  if (live === null || gate === null)
    throw new CrNotControllableError(id, 'not-parked-on-a-review');
  assertExpectedGate(id, gate, expected);

  const snapshot = await getCrSnapshotService().getSnapshot(id, null);
  if (!snapshot) throw notFound('ChangeRequest', id);
  await assertCloserSnapshot(id, gate, snapshot);
  // Only a gate that ran out of cycles has a verdict to override. A crash, a
  // delivery failure or a session cap on a gate step parks it with the gate
  // named too, and Resume clears that (failures-always-visible 2.2).
  if (snapshot.problem?.overridable !== true) {
    throw new CrNotControllableError(id, 'parked-without-an-exhausted-review');
  }
  const records = [
    ...snapshot.crActivityRecords,
    ...snapshot.phases.flatMap((p) => p.activityRecords),
  ];

  const by = userId ?? 'unknown';
  const at = new Date().toISOString();
  const worktreePath = await getGitService().resolveWorktreePath(cr.repositoryId, cr.id);
  const recorded: string[] = [];
  const keys = lastCycleReviewerStepKeys(gate, records);
  if (gate.closer !== undefined && keys.length !== 1) {
    throw new CrNotControllableError(id, 'phase-closer-record-unreadable');
  }
  const completionAuthorizations = await completionAcceptanceFor({
    cr,
    gate,
    records,
    worktreePath,
    generation: live.state.generation,
    parkId: live.state.park?.id ?? 'none',
    actor: by,
    reason,
  });
  for (const stepKey of keys) {
    await deliverStepFiles({
      changeRequestId: cr.id,
      worktreePath,
      crNumber: cr.crNumber,
      crSlug: cr.slug,
      stepKey,
      files: [
        { file: OVERRIDE_MD, content: renderOverride({ by, at, reason, closer: gate.closer }) },
      ],
    });
    recorded.push(stepFileRel(cr.crNumber, cr.slug, stepKey, OVERRIDE_MD));
  }

  // Retain the filing intent before accepting the control input. A failed proposal write keeps
  // the gate parked; retrying the override uses the same idempotent proposal keys.
  const followUps = await overrideFollowUps(id, gate, records, keys);
  const evidence = await getCrEvidence().save({
    changeRequestId: id,
    generation: live.state.generation,
    key: `override:${live.state.park?.id ?? 'none'}:${by}`,
    kind: 'override',
    payload: {
      by,
      reason,
      recorded,
      ...(followUps.length > 0 && { followUps }),
      ...(completionAuthorizations.length > 0 && { completionAuthorizations }),
    },
  });
  await fileOverrideFollowUps(followUps);
  await requireCrInput({
    changeRequestId: id,
    projection: live.projection,
    action: { kind: 'override', by, reasonRef: { kind: 'produced_document', id: evidence.id } },
    source: { kind: 'control', id: evidence.id },
    data: { by, reason },
  });
  // _plans/cr-retro/detailed-design.md §4, 1.2a — the override, who and why, on the record.
  emitAudit({
    type: 'cr.control_requested',
    subject: { changeRequestId: id },
    payload: {
      action: 'override_review',
      by,
      reason: personText(reason),
      ...agentField(context, 'done'),
    },
  });
  // A person's override at a park, as its decision's label (jev-pilots-implementation 4.3).
  if (userId !== null) await labelParkAction(id, cr.status, { kind: 'override' }, userId);
  getLogger().info(
    {
      changeRequestId: id,
      workflowId,
      stepIndex: gate.stepIndex,
      phaseId: gate.phaseId,
      by,
      recorded,
    },
    'cr.review.overridden',
  );
  return { workflowId, stepIndex: gate.stepIndex, phaseId: gate.phaseId, recorded };
}

async function completionAcceptanceFor(input: {
  cr: { id: string; repositoryId: string; crNumber: number; slug: string };
  gate: ParkedGate;
  records: readonly SnapshotActivityRecord[];
  worktreePath: string;
  generation: number;
  parkId: string;
  actor: string;
  reason: string;
}): Promise<CompletionAuthorization[]> {
  const { cr, gate } = input;
  try {
    const targetIds = new Set([
      ...gate.activityRecordIds,
      ...(gate.closer === undefined ? [] : [gate.closer.activityRecordId]),
    ]);
    const grants = authorizationsForRecords({
      id: `override:${cr.id}:${input.parkId}:${input.actor}`,
      actor: input.actor,
      reason: input.reason,
      kind: gate.closer === undefined ? 'gate_override' : 'closer_acceptance',
      generation: input.generation,
      targets: input.records.filter((record) => targetIds.has(record.id)),
      records: input.records,
    });
    if (grants.length === 0) return grants;
    const repo = await getRepositoryService().findById(cr.repositoryId);
    const target = {
      changeRequestId: cr.id,
      repositoryId: cr.repositoryId,
      worktreePath: input.worktreePath,
      crDocsDir: path.join(input.worktreePath, crDocsDirRel(cr.crNumber, cr.slug)),
    };
    for (const grant of grants) {
      if (grant.binding.tree === null && grant.binding.verificationFingerprint === null) continue;
      await assertCompletionBindingCurrent(grant.binding, target, {
        runner: getVerificationRunner(),
        git: getGitService(),
        trees: deliveredTreePort(),
        settings: repo?.settings ?? {},
        node: process.version,
        platform: `${process.platform} ${process.arch}`,
      });
    }
    return grants;
  } catch (error) {
    if (error instanceof CompletionAuthorizationStaleError)
      throw new CrNotControllableError(cr.id, 'completion-inputs-changed', { cause: error });
    throw error;
  }
}

async function assertCloserSnapshot(
  id: string,
  gate: ParkedGate,
  snapshot: CrSnapshot,
): Promise<void> {
  if (gate.closer === undefined) return;
  const snapshotGate = snapshot.parkedGate;
  if (
    snapshotGate?.stepIndex !== gate.stepIndex ||
    snapshotGate.phaseId !== gate.phaseId ||
    snapshotGate.closer?.activityRecordId !== gate.closer.activityRecordId
  ) {
    throw new ParkedGateMovedError(id, gateRef(gate), {
      stepIndex: snapshotGate?.stepIndex ?? gate.stepIndex,
      phaseId: snapshotGate?.phaseId ?? gate.phaseId,
      ...(snapshotGate?.closer !== undefined && {
        activityRecordId: snapshotGate.closer.activityRecordId,
      }),
    });
  }
  // Reading the snapshot can yield while another request resumes the closer.
  // Re-check the attempt immediately before writing its acceptance.
  const now = await readCrStateView(id);
  if (now?.parkedGate == null) throw new CrNotControllableError(id, 'not-parked-on-a-review');
  assertExpectedGate(id, now.parkedGate, gateRef(gate));
}

export function gateRef(gate: Pick<ParkedGate, 'stepIndex' | 'phaseId' | 'closer'>): ExpectedGate {
  return {
    stepIndex: gate.stepIndex,
    phaseId: gate.phaseId,
    ...(gate.closer !== undefined && { activityRecordId: gate.closer.activityRecordId }),
  };
}

function assertExpectedGate(id: string, gate: ParkedGate, expected?: ExpectedGate): void {
  if (gate.closer !== undefined && expected?.activityRecordId === undefined) {
    throw new CrNotControllableError(id, 'phase-closer-acceptance-needs-expected-attempt');
  }
  if (
    expected !== undefined &&
    (expected.stepIndex !== gate.stepIndex ||
      expected.phaseId !== gate.phaseId ||
      expected.activityRecordId !== gate.closer?.activityRecordId)
  ) {
    throw new ParkedGateMovedError(id, expected, gateRef(gate));
  }
}

// The step folders of the reviewers that ran in the gate's LAST cycle — the
// verdicts that parked it. Its records are the gate's own (`activityRecordIds`),
// the producer's revise turns among them; a record without a step key predates
// the step trail and has no folder to write into.
export function lastCycleReviewerStepKeys(
  gate: ParkedGate,
  records: readonly Pick<SnapshotActivityRecord, 'id' | 'activityType' | 'inputData'>[],
): string[] {
  if (gate.closer !== undefined) {
    const key = records.find(
      (record) =>
        record.id === gate.closer?.activityRecordId && record.activityType === 'phase_closer',
    )?.inputData?.['stepKey'];
    return typeof key === 'string' && parseStepKey(key) !== null ? [key] : [];
  }
  const ids = new Set(gate.activityRecordIds);
  const reviewers = records
    .filter((r) => ids.has(r.id) && r.activityType !== gate.producer)
    .map((r) => r.inputData?.['stepKey'])
    .filter((key): key is string => typeof key === 'string')
    .map((key) => ({ key, parsed: parseStepKey(key) }))
    .filter((r) => r.parsed !== null);
  const last = Math.max(0, ...reviewers.map((r) => r.parsed?.cycle ?? 0));
  return [...new Set(reviewers.filter((r) => r.parsed?.cycle === last).map((r) => r.key))];
}

function renderOverride(o: {
  by: string;
  at: string;
  reason: string;
  closer: PhaseCloserBlock | undefined;
}): string {
  if (o.closer !== undefined) {
    return [
      '# Blocked steps accepted',
      '',
      `- by: ${o.by}`,
      `- at: ${o.at}`,
      `- closer activity record: ${o.closer.activityRecordId}`,
      `- step statuses readable: ${String(o.closer.statusesReadable)}`,
      '',
      '## Accepted steps',
      '',
      ...(o.closer.statusesReadable
        ? o.closer.steps.map((step) => `- ${step.step}: blocked — ${step.note ?? ''}`)
        : ['Step statuses were unreadable; the person accepted carrying on without them.']),
      '',
      '## Reason',
      '',
      o.reason,
      '',
    ].join('\n');
  }
  return [
    '# Review overridden',
    '',
    `- by: ${o.by}`,
    `- at: ${o.at}`,
    '',
    "The reviewer's verdict in this folder stands as given. The gate it parked was",
    'passed by hand; this says who passed it, and why.',
    '',
    '## Reason',
    '',
    o.reason,
    '',
  ].join('\n');
}
