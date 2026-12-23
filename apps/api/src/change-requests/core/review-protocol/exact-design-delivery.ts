// Exact accepted design/planner identities carried by canonical workflow state. No recency lookup.
//
// A payload is identified by its fingerprint (plan-review-on-the-shared-doer-reviewer-base 3.3):
// the doer's saved `delivered.payloadDigest` where its record carries one — saved compared with
// saved. A record written before the writer saved it has none; its payload is identified by a
// digest of the payload itself, as stored or as its contract's stored schema reads it — the two
// digests a capture ever took (`payloadIdentityHolds`). Every refusal names the record it refused
// (C17).
import type { StepSourceRef, UpstreamRef } from '@rogo/api-schemas';
import {
  completionBindingSchema,
  completionDeclarationSchema,
  correctionExecutionSchema,
  deliveryReferenceSchema,
  obligationLedgerSchema,
  stepSourceRefSchema,
  upstreamRefSchema,
} from '@rogo/api-schemas';
import { isRecord } from '@rogo/api-schemas/primitives';
import { z } from 'zod';
import { verifyLedger } from '../../../governance/core/obligation-ledger/ledger.js';
import { payloadDigest } from '../../../shared/core/domain/content-digest.js';
import { activityStepId, parseMemberStepId, parseStepKey } from '../deliverables/layout.js';
import { readDoerDelivery } from '../doer-reviewer/delivery.js';
import type { ActivityRecordRow } from '../domain/activity-record.js';
import {
  type CompletionExecutionFacts,
  completionExecutionFieldsOf,
} from '../domain/completion-input.js';
import type { DefinitionSnapshot } from '../domain/definition-snapshot.js';
import type { CorrectionDelivery, DesignCorrectionExecution } from '../domain/design-correction.js';
import type { UpstreamDelivery } from '../domain/prior-output.js';
import { completionInputSchema } from '../domain/workflow-config-schemas.js';
import { protocolContractLookup } from '../structured-contract/protocol-lookup.js';
import { getStructuredContract } from '../structured-contract/registry.js';
import type { FailedEntry } from './failed-list.js';
import { DesignCorrectionRefusedError, UpstreamRefusedError } from './refusal.js';
import type { ReviseBase } from './revise-base.js';
import { reviseBaseFromDelivery } from './revise-run.js';

export interface ExactDesignDeliveryInput {
  readonly changeRequestId: string;
  readonly definition: DefinitionSnapshot | null;
  readonly records: readonly ActivityRecordRow[];
}
export interface ExactDesignDelivery {
  readonly reference: CorrectionDelivery;
  readonly record: ActivityRecordRow;
  readonly payload: unknown;
}
function refuse(reason: string): never {
  throw new DesignCorrectionRefusedError(reason);
}

/**
 * A run's upstream that cannot be read by id (plan-review-on-the-shared-doer-reviewer-base 3.2):
 * a refusal of the same kind as a correction's — the run is never prepared on something else —
 * named for what it is.
 */
export { UpstreamRefusedError } from './refusal.js';

function refuseUpstream(reason: string): never {
  throw new UpstreamRefusedError(reason);
}
function object(value: unknown): Record<string, unknown> | null {
  return isRecord(value) ? value : null;
}
function string(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 4096;
}

/** Absent is legacy input; a present malformed required reference is never silently ignored. */
export function designCorrectionIn(value?: unknown): DesignCorrectionExecution | undefined {
  if (value === undefined) return undefined;
  const data = object(value);
  const operationKey = correctionExecutionSchema.shape.operationKey.safeParse(
    data?.['operationKey'],
  );
  if (data === null || !operationKey.success) refuse('correction operation identity is malformed');
  return { operationKey: operationKey.data, base: correctionDeliveryIn(data['base']) };
}
export function reviewedDeliveriesIn(value?: unknown): CorrectionDelivery[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) refuse('reviewed delivery references are malformed');
  return value.map((entry) => correctionDeliveryIn(entry));
}
// Through the one delivery-reference schema (`@rogo/api-schemas`), which the web reads it by too.
function correctionDeliveryIn(value: unknown): CorrectionDelivery {
  const parsed = deliveryReferenceSchema.safeParse(value);
  if (!parsed.success) refuse('accepted delivery reference is malformed');
  return parsed.data;
}

/** A run's persisted upstream ids (`inputData.upstream`); absent is a run told none. */
export function upstreamRefsIn(value?: unknown): UpstreamRef[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) refuseUpstream('upstream references are malformed');
  return value.map((entry) => upstreamRefIn(entry));
}

/** A reviewer's persisted producer id (`inputData.reviewed`); absent for a doer. */
export function reviewedRefIn(value?: unknown): UpstreamRef | undefined {
  return value === undefined ? undefined : upstreamRefIn(value);
}

export function stepSourceRefsIn(value?: unknown): StepSourceRef[] | undefined {
  if (value === undefined) return undefined;
  const parsed = z.array(stepSourceRefSchema).safeParse(value);
  if (!parsed.success) refuseUpstream('step source references are malformed');
  return parsed.data;
}

function upstreamRefIn(value: unknown): UpstreamRef {
  const parsed = upstreamRefSchema.safeParse(value);
  if (!parsed.success) refuseUpstream('upstream reference is malformed');
  return parsed.data;
}

export interface ExactDesignRunInput extends CompletionExecutionFacts {
  activityRecordId: string;
  changeRequestId: string;
  phaseId: string | null;
  activityType: string;
  stepKey: string;
  designCorrection?: DesignCorrectionExecution;
  reviewedDeliveries?: readonly CorrectionDelivery[];
  upstream?: readonly UpstreamRef[];
  reviewed?: UpstreamRef;
  stepSources?: readonly StepSourceRef[];
}
export interface ExactDesignRunReferences extends CompletionExecutionFacts {
  designCorrection?: DesignCorrectionExecution;
  reviewedDeliveries?: CorrectionDelivery[];
  upstream?: UpstreamRef[];
  reviewed?: UpstreamRef;
  stepSources?: StepSourceRef[];
  memberKey: string | null;
}

const completionExecutionSchema = z.object({
  aggregateLevel: z.string().min(1).optional(),
  phaseDeliveries: z
    .strictObject({
      level: z.string().min(1),
      references: z.array(upstreamRefSchema),
    })
    .optional(),
  completionInput: completionInputSchema.optional(),
  completionPolicy: completionDeclarationSchema.optional(),
  completionGeneration: completionBindingSchema.shape.generation.unwrap().optional(),
});

/** Present malformed dispatch facts fail closed; absence is the named legacy path. */
export function completionExecutionFactsIn(value: unknown): CompletionExecutionFacts {
  const parsed = completionExecutionSchema.safeParse(value ?? {});
  if (!parsed.success) refuseUpstream('completion execution references are malformed');
  return completionExecutionFieldsOf(parsed.data);
}

/** Current-run references are immutable persisted input, shared by prompt and merge readers. */
export function exactDesignRunReferences(
  context: ExactDesignRunInput,
  records: readonly ActivityRecordRow[] | null,
): ExactDesignRunReferences {
  const matches = records?.filter((record) => record.id === context.activityRecordId) ?? [];
  const own = matches.length === 1 ? matches[0] : undefined;
  const storedCorrection = designCorrectionIn(own?.inputData?.['designCorrection']);
  const storedReviewed = reviewedDeliveriesIn(own?.inputData?.['reviewedDeliveries']);
  const storedUpstream = upstreamRefsIn(own?.inputData?.['upstream']);
  const storedProducer = reviewedRefIn(own?.inputData?.['reviewed']);
  const storedSources = stepSourceRefsIn(own?.inputData?.['stepSources']);
  const storedCompletion = completionExecutionFactsIn(own?.inputData);
  const currentCompletion = completionExecutionFieldsOf(context);
  const completion = { ...storedCompletion, ...currentCompletion };
  const designCorrection = context.designCorrection ?? storedCorrection;
  const reviewedDeliveries = context.reviewedDeliveries ?? storedReviewed;
  const upstream = context.upstream ?? storedUpstream;
  const reviewed = context.reviewed ?? storedProducer;
  const stepSources = context.stepSources ?? storedSources;
  if (
    designCorrection === undefined &&
    reviewedDeliveries === undefined &&
    upstream === undefined &&
    reviewed === undefined &&
    stepSources === undefined &&
    Object.keys(completion).length === 0
  )
    return { memberKey: null };
  assertExactRunOwner(context, own, designCorrection !== undefined);
  assertSameRunReference(storedCorrection, context.designCorrection);
  assertSameRunReference(storedReviewed, context.reviewedDeliveries);
  assertSameRunReference(storedUpstream, context.upstream);
  assertSameRunReference(storedProducer, context.reviewed);
  assertSameRunReference(storedSources, context.stepSources);
  for (const key of Object.keys(currentCompletion)) {
    assertSameRunReference(
      Object.getOwnPropertyDescriptor(storedCompletion, key)?.value,
      Object.getOwnPropertyDescriptor(currentCompletion, key)?.value,
    );
  }
  const memberKey = correctionMemberKey(own.inputData);
  const folderMember = parseMemberStepId(parseStepKey(context.stepKey)?.stepId ?? '');
  if ((folderMember?.key ?? null) !== memberKey)
    refuse('current panel member ownership contradicts its step');
  return {
    ...completion,
    ...(designCorrection === undefined ? {} : { designCorrection }),
    ...(reviewedDeliveries === undefined ? {} : { reviewedDeliveries: [...reviewedDeliveries] }),
    ...(upstream === undefined ? {} : { upstream: [...upstream] }),
    ...(reviewed === undefined ? {} : { reviewed }),
    ...(stepSources === undefined ? {} : { stepSources: [...stepSources] }),
    memberKey,
  };
}
function assertExactRunOwner(
  context: ExactDesignRunInput,
  own: ActivityRecordRow | undefined,
  correction: boolean,
): asserts own is ActivityRecordRow {
  if (
    own?.changeRequestId !== context.changeRequestId ||
    own.activityType !== context.activityType ||
    own.inputData?.['stepKey'] !== context.stepKey ||
    own.phaseId !== context.phaseId ||
    (correction && context.phaseId !== null)
  )
    refuse('current run has no exact persisted owner');
}
function assertSameRunReference(stored: unknown, current: unknown): void {
  if (
    current !== undefined &&
    (stored === undefined || payloadDigest(stored) !== payloadDigest(current))
  )
    refuse('current run references contradict their persisted input');
}
function correctionMemberKey(inputData: Record<string, unknown> | null): string | null {
  const panel = object(inputData?.['panel']);
  return panel?.['role'] === 'member' && typeof panel['key'] === 'string' ? panel['key'] : null;
}

/** Materialize digests only from the explicitly accepted record, then run the same strict validator. */
export function materializeDesignDelivery(
  identity: Pick<CorrectionDelivery, 'stepKey' | 'activityType' | 'recordId'>,
  input: ExactDesignDeliveryInput,
): CorrectionDelivery {
  const candidates = input.records.filter((record) => record.id === identity.recordId);
  const record = candidates.length === 1 ? candidates[0] : undefined;
  const output = record?.outputData;
  const delivery = output == null ? null : readDoerDelivery(output);
  const contractId = delivery?.contractId ?? null;
  const stored = contractId === null ? null : protocolContractLookup(contractId);
  const payload = stored?.readPayload(delivery?.read.payloads.stored) ?? null;
  if (payload === null || delivery === null)
    refuse(`explicit accepted delivery has no readable stored payload${of(identity.recordId)}`);
  const rawLedger = delivery.obligations.storedLedger;
  const ledger = rawLedger == null ? null : obligationLedgerSchema.safeParse(rawLedger);
  if (ledger !== null && !ledger.success)
    refuse(`explicit accepted delivery obligation ledger is malformed${of(identity.recordId)}`);
  // Both digests as saved: the ledger's, and the payload's fingerprint where the record has one.
  const reference = {
    ...identity,
    payloadDigest: savedOrComputedPayloadDigest(delivery.delivered.payloadDigest, payload),
    ledgerDigest: ledger?.success === true ? ledger.data.digest : null,
  };
  return exactDesignDelivery(reference, input).reference;
}

export function exactDesignDelivery(
  reference: CorrectionDelivery,
  input: ExactDesignDeliveryInput,
): ExactDesignDelivery {
  // Validate structural input again: persisted JSON is a runtime boundary, even for typed callers.
  const ref = correctionDeliveryIn(reference);
  const candidates = input.records.filter((record) => record.id === ref.recordId);
  const record = candidates.length === 1 ? candidates[0] : undefined;
  if (
    record?.changeRequestId !== input.changeRequestId ||
    record.phaseId !== null ||
    record.activityType !== ref.activityType ||
    record.status !== 'success' ||
    record.deliveryError != null ||
    record.completedAt === null
  )
    refuse(`exact accepted delivery is missing, foreign, or unsuccessful${of(ref.recordId)}`);
  validateOwner(ref, record, input.definition);
  const output = record.outputData;
  const delivery = output === null ? null : readDoerDelivery(output);
  const contractId = delivery?.contractId ?? null;
  if (contractId === null || output === null || delivery?.shape !== 'structured')
    refuse(`exact delivery has no structured contract${of(ref.recordId)}`);
  const contract = getStructuredContract(contractId);
  if (
    (contract.activityType !== ref.activityType &&
      contract.alsoServes?.includes(ref.activityType) !== true) ||
    contract.reviewProtocol?.side !== 'doer'
  )
    refuse(`exact delivery contract belongs to another producer${of(ref.recordId)}`);
  const stored = protocolContractLookup(contractId);
  const payload = stored?.readPayload(delivery.read.payloads.stored) ?? null;
  if (
    payload === null ||
    !payloadIdentityHolds(ref.payloadDigest, {
      saved: delivery.delivered.payloadDigest,
      parsed: payload,
      stored: delivery.read.payloads.stored,
    })
  )
    refuse(`exact delivery payload is missing, malformed, or has changed${of(ref.recordId)}`);
  validateLedger(delivery.obligations.storedLedger, ref.ledgerDigest, ref.recordId);
  return { reference: ref, record, payload };
}

// The record a refusal names, appended to its reason (C17: the person reading the park can tell
// which record it was).
function of(recordId: string): string {
  return ` (record ${recordId})`;
}

/**
 * A doer payload's fingerprint as a reference records it: the one its record saved
 * (`delivered.payloadDigest`); for a record written before the writer saved one, the digest of the
 * payload as its stored schema reads it (`materializeDesignDelivery`, a revise base, a checkpoint).
 * Matching a reference against a record is `payloadIdentityHolds`.
 */
export function savedOrComputedPayloadDigest(saved: string | null, payload: unknown): string {
  return saved ?? payloadDigest(payload);
}

/**
 * Whether a payload is the one a reference names, saved compared with saved: the record's saved
 * fingerprint where it has one — that, and only that. A record written before the writer saved one
 * matches a digest of its payload as stored (the bytes a capture of the raw payload digested) or
 * as its stored schema reads it (what `materializeDesignDelivery` digests) — never anything looser.
 */
export function payloadIdentityHolds(
  expected: string,
  payload: { saved: string | null; parsed: unknown; stored: unknown },
): boolean {
  if (payload.saved !== null) return payload.saved === expected;
  return payloadDigest(payload.parsed) === expected || payloadDigest(payload.stored) === expected;
}
function validateOwner(
  ref: CorrectionDelivery,
  record: ActivityRecordRow,
  definition: DefinitionSnapshot | null,
): void {
  if (definition === null || !ref.stepKey.startsWith('cr/'))
    refuse(`exact delivery frozen owner is unavailable${of(ref.recordId)}`);
  const step = definition.cr.steps.find((step) => `cr/${step.id}` === ref.stepKey);
  if (step?.kind !== 'activity' || step.activityType !== ref.activityType)
    refuse(`exact delivery does not belong to the frozen producer${of(ref.recordId)}`);
  const data = record.inputData;
  const stepKey = data?.['stepKey'];
  const parsed = typeof stepKey === 'string' ? parseStepKey(stepKey) : null;
  const panel = data?.['panel'];
  const panelData = object(panel);
  if (
    parsed === null ||
    parseMemberStepId(parsed.stepId) !== null ||
    (panel !== undefined &&
      (panelData?.['role'] !== 'consolidator' ||
        !Array.isArray(panelData['memberRecordIds']) ||
        !panelData['memberRecordIds'].every((id) => string(id))))
  )
    refuse(`exact delivery is a panel member or has no accepted owner${of(ref.recordId)}`);
  if (
    (data?.['changeRequestId'] !== undefined &&
      data['changeRequestId'] !== record.changeRequestId) ||
    (data?.['activityType'] !== undefined && data['activityType'] !== ref.activityType)
  )
    refuse(`exact delivery input ownership contradicts its record${of(ref.recordId)}`);
  validateStepOwner(ref, String(stepKey), definition, false);
}
function validateStepOwner(
  ref: CorrectionDelivery,
  stepKey: string,
  definition: DefinitionSnapshot | null,
  allowMember: boolean,
): void {
  const step = definition?.cr.steps.find((step) => `cr/${step.id}` === ref.stepKey);
  const parsed = parseStepKey(stepKey);
  if (step?.kind !== 'activity' || parsed === null)
    refuse(`correction target frozen owner is unavailable${of(ref.recordId)}`);
  const member = parseMemberStepId(parsed.stepId);
  if (member !== null && !allowMember)
    refuse(`a panel member is not the accepted consolidated delivery${of(ref.recordId)}`);
  const stepId = member?.stepId ?? parsed.stepId;
  const opening = activityStepId(step.id, ref.activityType);
  if (stepId === opening) return;
  const gate = definition?.cr.steps.find(
    (candidate) => activityStepId(candidate.id, ref.activityType) === stepId,
  );
  if (
    gate?.kind !== 'gate_cycle' ||
    gate.config.producerActivityType !== ref.activityType ||
    gate.stepIndex <= step.stepIndex
  )
    refuse(`exact delivery was accepted under another frozen step${of(ref.recordId)}`);
  const producers =
    definition?.cr.steps.filter(
      (candidate) =>
        candidate.kind === 'activity' &&
        candidate.activityType === ref.activityType &&
        candidate.stepIndex < gate.stepIndex,
    ) ?? [];
  if (producers.length !== 1 || producers[0]?.id !== step.id)
    refuse(`exact delivery frozen opening is ambiguous${of(ref.recordId)}`);
}

// The saved ledger is the accepted one (`verifyLedger`, the ledger module's one check: saved
// compared with saved, an item's digest never rebuilt — CR-16: a rebuild without `stage` refused
// every staged design ledger). The ledger is read as stored (`obligations.storedLedger`, the
// reader's: absent, malformed and valid told apart, which the parsed `obligations.ledger` — null
// unless it parses — cannot).
function validateLedger(value: unknown, expected: string | null, recordId: string): void {
  const check = verifyLedger(value, expected);
  if (check.ok) return;
  if (check.problem === 'missing') {
    refuse(`exact delivery obligation ledger is missing${of(recordId)}`);
  }
  refuse(`exact delivery obligation ledger is malformed or has changed${of(recordId)}`);
}

/**
 * The one legacy converter (plan-review-on-the-shared-doer-reviewer-base 3.2): an old-shape run
 * input's `reviewedDeliveries` — the accepted deliveries an unpatched workflow captured before a
 * plan review — as the run's upstream by id. Each reference is held to today's checks
 * (`exactDesignDelivery`: the record, its ownership, its saved digests), and read with its payload
 * as its stored schema read it, as the captured read always was. Its level is the one the record
 * states (`identity.levelId`); null on a record written before it stated one.
 */
export function legacyUpstreamOf(
  references: readonly CorrectionDelivery[],
  input: ExactDesignDeliveryInput,
): LegacyUpstreamDelivery[] {
  const seen = new Set<string>();
  return references.map((reference) => {
    if (seen.has(reference.activityType))
      refuse(`reviewed producer identity is ambiguous${of(reference.recordId)}`);
    seen.add(reference.activityType);
    const delivery = exactDesignDelivery(reference, input);
    const output = { ...delivery.record.outputData, payload: delivery.payload };
    return {
      activityType: reference.activityType,
      level: readDoerDelivery(output, { side: 'doer' }).identity.levelId,
      delivery: { recordId: reference.recordId, output },
    };
  });
}

/** One delivery a legacy run input named, read by id: its producer, its level, its read. */
export interface LegacyUpstreamDelivery {
  readonly activityType: string;
  readonly level: string | null;
  readonly delivery: UpstreamDelivery;
}

/**
 * The accepted delivery an upstream reference names, among the change request's current-run
 * records (plan-review-on-the-shared-doer-reviewer-base 3.2): exactly one record of that id, of
 * this change request, delivered successfully, no panel member's, a doer's record of a registered
 * doer contract, and of the level the reference names where the record states one. Refuses naming
 * the level and the record (C17); never falls back to another record.
 */
export function upstreamDeliveryOf(
  ref: UpstreamRef,
  records: readonly ActivityRecordRow[],
  changeRequestId: string,
): ActivityRecordRow {
  const named = `upstream ${ref.level} delivery${of(ref.recordId)}`;
  const candidates = records.filter((record) => record.id === ref.recordId);
  const record = candidates.length === 1 ? candidates[0] : undefined;
  if (
    record?.changeRequestId !== changeRequestId ||
    record.status !== 'success' ||
    record.deliveryError != null ||
    record.completedAt === null ||
    record.outputData === null
  )
    refuseUpstream(`${named} is missing, foreign, or unsuccessful`);
  if (object(record.inputData?.['panel'])?.['role'] === 'member')
    refuseUpstream(`${named} is a panel member, not the accepted delivery`);
  const delivery = readDoerDelivery(record.outputData, { side: 'doer' });
  const contract =
    delivery.contractId === null ? null : protocolContractLookup(delivery.contractId);
  if (contract?.reviewProtocol.side !== 'doer') refuseUpstream(`${named} is no doer's delivery`);
  const level = delivery.identity.levelId;
  if (level !== null && level !== ref.level) refuseUpstream(`${named} is the ${level} level's`);
  return record;
}

export function stepSourceDeliveryOf(
  ref: StepSourceRef & { recordId: string },
  records: readonly ActivityRecordRow[],
  changeRequestId: string,
): ActivityRecordRow {
  const named = `${ref.activityType} step source${of(ref.recordId)}`;
  const candidates = records.filter((record) => record.id === ref.recordId);
  const record = candidates.length === 1 ? candidates[0] : undefined;
  if (
    record?.changeRequestId !== changeRequestId ||
    record.activityType !== ref.activityType ||
    record.phaseId !== null ||
    record.status !== 'success' ||
    record.deliveryError != null ||
    record.completedAt === null ||
    record.outputData === null
  )
    refuseUpstream(`${named} is missing, foreign, or unsuccessful`);
  if (object(record.inputData?.['panel'])?.['role'] === 'member')
    refuseUpstream(`${named} is a panel member, not the accepted delivery`);
  return record;
}

/** Required correction bases take precedence over the legacy same-gate search. */
export function exactDesignReviseBase(
  correction: DesignCorrectionExecution,
  failedList: readonly FailedEntry[],
  input: ExactDesignDeliveryInput & {
    activityType: string;
    stepKey: string;
    panelRole?: 'member' | 'consolidator';
  },
): ReviseBase {
  if (failedList.length === 0) refuse('required correction has no failed subset');
  if (input.activityType !== correction.base.activityType)
    refuse('correction was addressed to another producer');
  validateStepOwner(correction.base, input.stepKey, input.definition, input.panelRole === 'member');
  const delivery = exactDesignDelivery(correction.base, input);
  return reviseBaseFromDelivery(delivery.record, delivery.payload, failedList);
}
