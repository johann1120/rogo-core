import { isRecord } from '@rogo/api-schemas/primitives';
import * as wf from '@temporalio/workflow';
import type {
  BudgetContinuationReceipt,
  BudgetContinuationSource,
  BudgetContinuationSourceHeader,
} from '../../../../agent-execution/core/ports/BudgetContinuations.port.js';
import { frozenValue } from '../../../../platform/core/domain/settings/frozen.js';
import {
  HEADLESS_CONTINUATION_EVIDENCE_MAX_BYTES,
  HEADLESS_MAX_CONTINUATIONS,
} from '../../../../platform/core/domain/settings/harnesses.js';
import { describeTemporalFailure } from '../../../../shared/infrastructure/temporal/describe-temporal-failure.js';
import {
  budgetContinuationRefusal,
  sameBudgetContinuationOwner,
} from '../../../core/state/budget-continuation.js';
import type { Activities } from '../activities/index.js';
import { entryOf, type StateRuntime } from './state-runtime.js';
import { workflowLog } from './workflow-log.js';

type ContinuationActivities = Pick<Activities, 'loadContinuationSourceHeaderFn'>;
interface Reservation {
  source: BudgetContinuationSource;
  digest: string;
  reservationId: string;
  ordinal: number;
}
interface Ledger {
  version: 1;
  generation: number;
  stepKey: string;
  entries: Reservation[];
}
export const reserveContinuationUpdate = wf.defineUpdate<
  BudgetContinuationReceipt,
  [BudgetContinuationSource]
>('reserveContinuation');
function text(value: unknown, max = 2048): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= max;
}
function natural(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}
function exact(value: Record<string, unknown>, keys: string[]): boolean {
  return (
    Object.keys(value).length === keys.length &&
    keys.every((key) => Object.getOwnPropertyDescriptor(value, key) !== undefined)
  );
}
function validOwner(value: unknown): boolean {
  if (
    !isRecord(value) ||
    !exact(value, [
      'workflowId',
      'changeRequestId',
      'generation',
      'executionEpoch',
      'stepKey',
      'cycle',
      'activityType',
      'activityRecordId',
      'seat',
    ])
  )
    return false;
  const seat = value['seat'];
  return (
    text(value['workflowId']) &&
    text(value['changeRequestId'], 300) &&
    natural(value['generation']) &&
    natural(value['executionEpoch']) &&
    text(value['stepKey'], 650) &&
    /^(?:cr\/[^/]+|phase:[^/]+\/[^/]+)$/.test(value['stepKey']) &&
    natural(value['cycle']) &&
    value['cycle'] > 0 &&
    text(value['activityType'], 300) &&
    text(value['activityRecordId'], 300) &&
    isRecord(seat) &&
    exact(seat, ['kind', 'key']) &&
    ['single', 'panel_member', 'panel_consolidator'].includes(String(seat['kind'])) &&
    text(seat['key'], 300)
  );
}
export function validateContinuationSource(
  value: unknown,
): asserts value is BudgetContinuationSource {
  if (
    !isRecord(value) ||
    !exact(value, [
      'sourceId',
      'owner',
      'contractId',
      'draftRevision',
      'segment',
      'originalDeadlineAt',
      'partialRef',
    ]) ||
    !validOwner(value['owner']) ||
    !text(value['sourceId']) ||
    !text(value['contractId'], 300) ||
    !natural(value['draftRevision']) ||
    value['draftRevision'] < 1 ||
    !natural(value['segment']) ||
    value['segment'] < 1 ||
    !natural(value['originalDeadlineAt'])
  )
    throw new TypeError('invalid continuation source');
  const ref = value['partialRef'];
  const owner = value['owner'] as BudgetContinuationSource['owner'];
  if (
    !isRecord(ref) ||
    !exact(ref, ['kind', 'id']) ||
    ref['kind'] !== 'record_bundle' ||
    !text(ref['id'], 300) ||
    value['sourceId'] !== `${owner.activityRecordId}:submission:${String(value['draftRevision'])}`
  )
    throw new TypeError('invalid continuation source identity');
}
function sourceHeader(source: BudgetContinuationSource): BudgetContinuationSourceHeader {
  return {
    sourceId: source.sourceId,
    owner: source.owner,
    contractId: source.contractId,
    draftRevision: source.draftRevision,
    segment: source.segment,
    originalDeadlineAt: source.originalDeadlineAt,
  };
}
function sameSource(a: BudgetContinuationSourceHeader, b: BudgetContinuationSourceHeader): boolean {
  return (
    a.sourceId === b.sourceId &&
    sameBudgetContinuationOwner(a.owner, b.owner) &&
    a.contractId === b.contractId &&
    a.draftRevision === b.draftRevision &&
    a.segment === b.segment &&
    a.originalDeadlineAt === b.originalDeadlineAt
  );
}
function decodeLedger(
  value: Record<string, unknown>,
  source: BudgetContinuationSource,
  count: number,
): Ledger {
  if (
    value['version'] !== 1 ||
    value['generation'] !== source.owner.generation ||
    value['stepKey'] !== source.owner.stepKey ||
    !Array.isArray(value['entries']) ||
    value['entries'].length !== count ||
    count > 20
  )
    throw new Error('invalid continuation ledger');
  for (const [index, entry] of value['entries'].entries()) {
    if (
      !isRecord(entry) ||
      entry['ordinal'] !== index + 1 ||
      !text(entry['reservationId']) ||
      typeof entry['digest'] !== 'string' ||
      !/^[a-f0-9]{64}$/.test(entry['digest'])
    )
      throw new Error('invalid continuation reservation');
    validateContinuationSource(entry['source']);
    if (
      entry['source'].owner.generation !== source.owner.generation ||
      entry['source'].owner.stepKey !== source.owner.stepKey
    )
      throw new Error('continuation ledger owner differs');
  }
  return value as unknown as Ledger;
}
function refusal(
  runtime: StateRuntime,
  source: BudgetContinuationSource,
): BudgetContinuationReceipt | null {
  const reason = budgetContinuationRefusal(runtime.state, source.owner, runtime.definition);
  if (reason !== null) return { accepted: false, sourceId: source.sourceId, reason };
  if (source.contractId !== 'developer@1')
    return { accepted: false, sourceId: source.sourceId, reason: 'unavailable' };
  if (Date.now() >= source.originalDeadlineAt)
    return { accepted: false, sourceId: source.sourceId, reason: 'deadline' };
  return null;
}
function receipt(
  runtime: StateRuntime,
  source: BudgetContinuationSource,
  entry: Reservation,
): BudgetContinuationReceipt {
  return {
    accepted: true,
    sourceId: source.sourceId,
    reservationId: entry.reservationId,
    ordinal: entry.ordinal,
    generation: runtime.state.generation,
    seq: runtime.state.seq,
  };
}
export async function reserveBudgetContinuation(
  runtime: StateRuntime,
  activities: ContinuationActivities,
  source: BudgetContinuationSource,
): Promise<BudgetContinuationReceipt> {
  validateContinuationSource(source);
  return runtime.exclusive(source.owner.stepKey, async () => {
    const stopped = refusal(runtime, source);
    if (stopped !== null) return stopped;
    try {
      return await reserveCurrent(runtime, activities, source);
    } catch (error) {
      // Refused as unavailable, but never silently (failure-logging-and-diagnosis 2.6).
      workflowLog('warn', 'budget.continuation.reserve.failed', {
        ...describeTemporalFailure(error),
        sourceId: source.sourceId,
        stepKey: source.owner.stepKey,
        changeRequestId: runtime.state.crId,
        correlationId: runtime.state.correlationId,
      });
      return (
        refusal(runtime, source) ?? {
          accepted: false,
          sourceId: source.sourceId,
          reason: 'unavailable',
        }
      );
    }
  });
}
async function reserveCurrent(
  runtime: StateRuntime,
  activities: ContinuationActivities,
  source: BudgetContinuationSource,
): Promise<BudgetContinuationReceipt> {
  const loaded = await activities.loadContinuationSourceHeaderFn({
    source,
    maxBytes: frozenValue(runtime.input.settings ?? null, HEADLESS_CONTINUATION_EVIDENCE_MAX_BYTES),
    correlationId: runtime.state.correlationId,
  });
  const stopped = refusal(runtime, source);
  if (stopped !== null) return stopped;
  if (!sameSource(loaded.header, sourceHeader(source)) || !/^[a-f0-9]{64}$/.test(loaded.digest))
    return { accepted: false, sourceId: source.sourceId, reason: 'source_conflict' };
  const step = entryOf(runtime.state.steps, source.owner.stepKey);
  const count = entryOf(runtime.state.counters, source.owner.stepKey)?.continuations ?? 0;
  const ledger: Ledger =
    step?.continuationRef === undefined
      ? {
          version: 1,
          generation: source.owner.generation,
          stepKey: source.owner.stepKey,
          entries: [],
        }
      : decodeLedger(await runtime.load(step.continuationRef), source, count);
  const afterLoad = refusal(runtime, source);
  if (afterLoad !== null) return afterLoad;
  if (ledger.entries.length !== count) throw new Error('continuation history is missing');
  const existing = ledger.entries.find((entry) => entry.source.sourceId === source.sourceId);
  if (existing !== undefined)
    return sameSource(existing.source, source) &&
      existing.source.partialRef.id === source.partialRef.id &&
      existing.digest === loaded.digest
      ? receipt(runtime, source, existing)
      : { accepted: false, sourceId: source.sourceId, reason: 'source_conflict' };
  const previous = ledger.entries.findLast(
    (entry) => entry.source.owner.activityRecordId === source.owner.activityRecordId,
  )?.source;
  if (previous === undefined && source.segment !== 1)
    return { accepted: false, sourceId: source.sourceId, reason: 'source_conflict' };
  if (
    previous !== undefined &&
    (previous.originalDeadlineAt !== source.originalDeadlineAt ||
      previous.draftRevision >= source.draftRevision ||
      source.segment !== previous.segment + 1)
  )
    return { accepted: false, sourceId: source.sourceId, reason: 'source_conflict' };
  if (count >= frozenValue(runtime.input.settings ?? null, HEADLESS_MAX_CONTINUATIONS))
    return { accepted: false, sourceId: source.sourceId, reason: 'limit' };
  const entry: Reservation = {
    source,
    digest: loaded.digest,
    reservationId: `${source.owner.activityRecordId}:continuation:${String(source.draftRevision)}`,
    ordinal: count + 1,
  };
  const ref = await runtime.save('record_bundle', {
    ...ledger,
    entries: [...ledger.entries, entry],
  });
  const afterSave = refusal(runtime, source);
  if (afterSave !== null) return afterSave;
  runtime.change((state) => {
    const activeStep = entryOf(state.steps, source.owner.stepKey);
    if (activeStep === undefined) throw new Error('continuation step disappeared');
    activeStep.continuationRef = ref;
    const counters = entryOf(state.counters, source.owner.stepKey) ?? {
      continuations: 0,
      interruptResumes: 0,
      retries: 0,
    };
    Reflect.set(state.counters, source.owner.stepKey, { ...counters, continuations: count + 1 });
  });
  await runtime.checkpoint();
  return refusal(runtime, source) ?? receipt(runtime, source, entry);
}
export function installStateContinuations(
  runtime: StateRuntime,
  activities: ContinuationActivities,
): void {
  wf.setHandler(
    reserveContinuationUpdate,
    async (source) => {
      // The run's first read decides what it holds (one-cr-store 8.3).
      await runtime.ready;
      return await reserveBudgetContinuation(runtime, activities, source);
    },
    { validator: validateContinuationSource },
  );
}
