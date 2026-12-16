// A design correction's evidence, read at decision time (plan-review-on-the-shared-doer-reviewer-base
// 3.3): the declared path that replaces the plan review's captured bundle on a history that hands
// upstream by id (`doer-reviewer-upstream`). The bundle copied, before any reviewer saw them, the
// accepted deliveries CR state already held; this reads them back off the round's own reviewer
// records instead — the ids each reviewer was handed (`inputData.upstream`, `inputData.reviewed`),
// which every reviewer of the round must agree on — and keeps what the bundle kept: the exact
// review ids, cycle ownership, each delivery's saved digests (`materializeDesignDelivery`) and the
// design gates' outstanding escapes (`outstandingEscapesOf`).
//
// Read-only and retry-safe. Authority refusals are explicit; transport failures stay retryable.

import { type UpstreamRef, upstreamRefSchema } from '@rogo/api-schemas';
import { z } from 'zod';
import { activityStepId, parseMemberStepId, parseStepKey } from '../deliverables/layout.js';
import type { ActivityRecordRow } from '../domain/activity-record.js';
import { hashDefinitions, type RecordedDefinition } from '../domain/definition-snapshot.js';
import { frozenLevelsOf } from '../domain/frozen-levels.js';
import { validatorRoleOf } from '../domain/gate-validator-role.js';
import { currentRunRecordsOf } from '../domain/run-history-scope.js';
import type { WorkflowStepRow } from '../domain/workflow.js';
import type { CaptureDesignDeliveryPorts } from './capture-design-deliveries.js';
import {
  type CorrectionDelivery,
  DesignCorrectionRefusedError,
  type EscapedDesignEntry,
} from './design-correction.js';
import { materializeDesignDelivery } from './exact-design-delivery.js';
import { outstandingEscapesOf } from './outstanding-escapes.js';

export interface DesignCorrectionEvidenceInput {
  changeRequestId: string;
  definitionHash: string;
  // The gate whose round decided (`cr/<gate step id>`).
  gateStepKey: string;
  cycle: number;
  // The round's reviewer records: a rejected round's rejecting verdicts, an approved round's
  // reviewers.
  reviewRecordIds: string[];
}
// The shape of the bundle's: the deliveries in level order (ancestors root first, the reviewed
// delivery last), and the escapes when there are any.
export type DesignCorrectionEvidenceResult =
  | { ok: true; deliveries: CorrectionDelivery[]; escapes?: EscapedDesignEntry[] }
  | { ok: false; reason: string };
export type DesignCorrectionEvidencePorts = CaptureDesignDeliveryPorts;

type Identity = Pick<CorrectionDelivery, 'stepKey' | 'activityType' | 'recordId'>;
type GateRow = Extract<WorkflowStepRow, { kind: 'gate_cycle' }>;

export interface ReviewedIdentities {
  // The deliveries the reviewers were handed, in level order.
  readonly deliveries: Identity[];
  // The ancestor levels' doers: whose escapes are still owed a correction.
  readonly upstreamProducers: ReadonlySet<string>;
}

const handedSchema = z.object({
  upstream: z.array(upstreamRefSchema),
  reviewed: upstreamRefSchema,
});

function refuse(reason: string): never {
  throw new DesignCorrectionRefusedError(reason);
}

export async function readDesignCorrectionEvidence(
  input: DesignCorrectionEvidenceInput,
  ports: DesignCorrectionEvidencePorts,
): Promise<DesignCorrectionEvidenceResult> {
  const recorded = await ports.changeRequests.readDefinition(input.changeRequestId);
  if (
    recorded?.hash !== input.definitionHash ||
    hashDefinitions({ cr: recorded.cr, phase: recorded.phase }) !== recorded.hash
  )
    return {
      ok: false,
      reason:
        'design correction evidence definition is missing, corrupt, or differs from the frozen workflow',
    };
  // The current run's records (activity-data-model 5.1); the ids still pick them.
  const records = await currentRunRecordsOf(input.changeRequestId, {
    records: ports.activityRecords,
  });
  try {
    const reviewed = reviewedIdentitiesOf(input, recorded, records);
    const deliveries = reviewed.deliveries.map((identity) =>
      materializeDesignDelivery(identity, {
        changeRequestId: input.changeRequestId,
        definition: recorded,
        records,
      }),
    );
    const escapes = outstandingEscapesOf(records, reviewed.upstreamProducers);
    return { ok: true, deliveries, ...(escapes.length > 0 && { escapes }) };
  } catch (error) {
    if (error instanceof DesignCorrectionRefusedError) return { ok: false, reason: error.reason };
    throw error;
  }
}

/**
 * The deliveries the round's reviewers were handed, by id: every review record is exactly one of
 * the current run's, a reviewer of this gate in this cycle (no panel member), and every one of them
 * was handed the same upstream and the same reviewed delivery. Each level id is turned back into
 * its frozen opening (`frozenLevelsOf`). Throws `DesignCorrectionRefusedError`. PURE.
 */
export function reviewedIdentitiesOf(
  input: Pick<
    DesignCorrectionEvidenceInput,
    'changeRequestId' | 'gateStepKey' | 'cycle' | 'reviewRecordIds'
  >,
  definition: RecordedDefinition,
  records: readonly ActivityRecordRow[],
): ReviewedIdentities {
  const gate = definition.cr.steps.find(
    (step): step is GateRow => step.kind === 'gate_cycle' && `cr/${step.id}` === input.gateStepKey,
  );
  const levelId = gate?.config.levelId;
  if (gate === undefined || levelId === undefined)
    refuse('design correction evidence has no frozen level gate');
  const ids = [...new Set(input.reviewRecordIds)];
  if (ids.length === 0) refuse('design correction evidence names no review record');
  const handed = ids.map((id) => handedTo(reviewRecordOf(id, input, gate, records)));
  const first = handed[0];
  if (first === undefined) refuse('design correction evidence names no review record');
  if (handed.some((entry) => !sameHanded(entry, first)))
    refuse('the round’s reviewers were handed different upstream deliveries');
  if (first.reviewed.level !== levelId)
    refuse('the reviewed delivery belongs to another level than the gate’s');
  const levels = frozenLevelsOf({ cr: definition.cr.steps, phase: definition.phase.steps });
  const seen = new Set<string>();
  const identityOf = (ref: UpstreamRef): Identity => {
    if (seen.has(ref.level)) refuse(`upstream level ${ref.level} is handed twice`);
    seen.add(ref.level);
    const level = levels?.get(ref.level);
    if (level?.scope !== 'cr' || level.opening === undefined)
      refuse(`upstream level ${ref.level} has no frozen CR opening`);
    return {
      stepKey: `cr/${level.opening.id}`,
      activityType: level.producer,
      recordId: ref.recordId,
    };
  };
  const upstream = first.upstream.map((ref) => identityOf(ref));
  return {
    deliveries: [...upstream, identityOf(first.reviewed)],
    upstreamProducers: new Set(upstream.map((identity) => identity.activityType)),
  };
}

// The review record, owned by this gate's round: the CR's, at CR scope, a successful run of one of
// the gate's reviewers, its step key the gate's for its own activity, in this cycle.
function reviewRecordOf(
  id: string,
  input: Pick<DesignCorrectionEvidenceInput, 'changeRequestId' | 'cycle'>,
  gate: GateRow,
  records: readonly ActivityRecordRow[],
): ActivityRecordRow {
  const matches = records.filter((record) => record.id === id);
  const record = matches.length === 1 ? matches[0] : undefined;
  if (
    record?.changeRequestId !== input.changeRequestId ||
    record.phaseId !== null ||
    record.status !== 'success'
  )
    refuse(`review record ${id} is missing, foreign, or unsuccessful`);
  if (
    !gate.config.validatorActivityTypes.includes(record.activityType) ||
    validatorRoleOf(gate.config, record.activityType) !== 'reviewer'
  )
    refuse(`review record ${id} is no reviewer of this gate`);
  const stepKey = record.inputData?.['stepKey'];
  const parsed = typeof stepKey === 'string' ? parseStepKey(stepKey) : null;
  if (
    parsed === null ||
    parseMemberStepId(parsed.stepId) !== null ||
    parsed.stepId !== activityStepId(gate.id, record.activityType) ||
    parsed.cycle !== input.cycle
  )
    refuse(`review record ${id} does not belong to this gate's cycle ${String(input.cycle)}`);
  return record;
}

function handedTo(record: ActivityRecordRow): z.infer<typeof handedSchema> {
  const parsed = handedSchema.safeParse({
    upstream: record.inputData?.['upstream'],
    reviewed: record.inputData?.['reviewed'],
  });
  if (!parsed.success) refuse(`review record ${record.id} was handed no upstream by id`);
  return parsed.data;
}

// One handed list as a comparable string: its levels and record ids, in order.
function handedKey(refs: readonly UpstreamRef[]): string {
  return refs.map((ref) => `${ref.level}\u0000${ref.recordId}`).join('\u0001');
}

function sameHanded(a: z.infer<typeof handedSchema>, b: z.infer<typeof handedSchema>): boolean {
  return (
    handedKey(a.upstream) === handedKey(b.upstream) &&
    handedKey([a.reviewed]) === handedKey([b.reviewed])
  );
}
