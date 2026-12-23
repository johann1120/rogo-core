import type { CrStateInput, CrStateInputKind, CrStateRejected } from '@rogo/api-schemas';
import { isRecord } from '@rogo/api-schemas/primitives';
import * as wf from '@temporalio/workflow';
import type { CrInputReceipt } from '../../../core/ports/CrControlInputs.port.js';
import { acceptInput, refusalFor } from '../../../core/state/index.js';
import type { StateRuntime } from './state-runtime.js';
import { workflowLog } from './workflow-log.js';

export type StateInputReceipt = CrInputReceipt;

export const crInputUpdate = wf.defineUpdate<StateInputReceipt, [CrStateInput]>('crInput');
export const getStateQuery = wf.defineQuery<{
  state: import('@rogo/api-schemas').CrProgressState;
  generation: number;
  seq: number;
  updatedAt: string | null;
  // Whether the run has read its progress from the store yet (one-cr-store 8.3).
  read: boolean;
}>('getState');

const KINDS: readonly CrStateInputKind[] = [
  'resume',
  'grant_rounds',
  'decide_finding',
  'override',
  'verdict',
  'ask_answer',
  'carry_on',
  'redo',
  'stop_release',
  'pause',
  'unpause',
  'cancel',
  'preview_available',
  'session_cap',
  'step_in',
];

function id(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 300;
}
function natural(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}
function stepKey(value: unknown): boolean {
  return (
    typeof value === 'string' &&
    value.length <= 650 &&
    /^(?:cr\/[^/]+|phase:[^/]+\/[^/]+)$/.test(value)
  );
}
function source(value: unknown): boolean {
  if (!isRecord(value) || !id(value['id']) || typeof value['kind'] !== 'string') return false;
  const kinds = [
    'activity_record',
    'record_bundle',
    'failed_list',
    'ticket',
    'ask',
    'step_in',
    'redo_request',
    'control',
    'event',
    'produced_document',
  ];
  return (
    kinds.includes(value['kind']) &&
    Object.keys(value).every((key) => ['kind', 'id', 'field', 'count'].includes(key)) &&
    (value['field'] === undefined ||
      (typeof value['field'] === 'string' &&
        value['field'].length > 0 &&
        value['field'].length <= 150)) &&
    (value['count'] === undefined || natural(value['count']))
  );
}
function position(value: unknown): boolean {
  if (!isRecord(value) || !natural(value['cycle']) || !natural(value['seq'])) return false;
  return (
    Object.keys(value).every((key) => ['stepKey', 'cycle', 'seq'].includes(key)) &&
    (value['stepKey'] === null || stepKey(value['stepKey']))
  );
}
export function validateInputShape(value: unknown): asserts value is CrStateInput {
  if (!isRecord(value)) throw new TypeError('invalid CR input envelope');
  const checks = [
    id(value['id']),
    source(value['source']),
    natural(value['generation']),
    value['parkId'] === null || id(value['parkId']),
    position(value['position']),
    typeof value['kind'] === 'string' && (KINDS as readonly string[]).includes(value['kind']),
  ];
  if (checks.includes(false)) throw new TypeError('invalid CR input envelope');
  const fields = new Set([
    'id',
    'source',
    'generation',
    'parkId',
    'position',
    'kind',
    ...extraFields(String(value['kind'])),
  ]);
  if (Object.keys(value).some((field) => !fields.has(field)))
    throw new TypeError('unexpected CR input field');
  validateSpecificInput(value);
}

function extraFields(kind: string): string[] {
  switch (kind) {
    case 'decide_finding': {
      return ['by', 'findingId', 'deliveryRecordId', 'decision', 'reason'];
    }
    case 'grant_rounds': {
      return ['budget', 'rounds'];
    }
    case 'override': {
      return ['by', 'reasonRef'];
    }
    case 'verdict': {
      return ['activityType', 'outcome'];
    }
    case 'ask_answer': {
      return ['askId'];
    }
    case 'carry_on':
    case 'step_in': {
      return ['stepInId'];
    }
    case 'redo': {
      return ['targetStepKey', 'requestId'];
    }
    case 'stop_release': {
      return ['epoch'];
    }
    case 'session_cap': {
      return ['activityType', 'sessionId', 'reason'];
    }
    default: {
      return [];
    }
  }
}

function validateSpecificInput(value: Record<string, unknown>): void {
  switch (value['kind']) {
    case 'decide_finding': {
      validateFindingDecision(value);
      break;
    }
    case 'grant_rounds': {
      validateGrant(value);
      break;
    }
    case 'verdict': {
      validateVerdict(value);
      break;
    }
    case 'ask_answer': {
      if (!id(value['askId'])) throw new TypeError('invalid ask answer');
      break;
    }
    case 'carry_on':
    case 'step_in': {
      if (!id(value['stepInId'])) throw new TypeError('invalid step-in');
      break;
    }
    case 'redo': {
      if (!stepKey(value['targetStepKey']) || !id(value['requestId']))
        throw new TypeError('invalid redo');
      break;
    }
    case 'stop_release': {
      if (!natural(value['epoch'])) throw new TypeError('invalid stop release');
      break;
    }
    case 'override': {
      if (!id(value['by']) || !source(value['reasonRef'])) throw new TypeError('invalid override');
      break;
    }
    case 'session_cap': {
      if (
        !id(value['activityType']) ||
        !id(value['sessionId']) ||
        typeof value['reason'] !== 'string' ||
        !['budget', 'max_turns', 'gate_defect'].includes(value['reason'])
      )
        throw new TypeError('invalid session cap');
      break;
    }
  }
}

function validateFindingDecision(value: Record<string, unknown>): void {
  const finding = value['findingId'];
  const reason = value['reason'];
  if (
    !id(value['by']) ||
    !id(value['deliveryRecordId']) ||
    typeof finding !== 'string' ||
    !finding.trim() ||
    finding.length > 400 ||
    typeof reason !== 'string' ||
    !reason.trim() ||
    reason.length > 2000 ||
    (value['decision'] !== 'require_fix' && value['decision'] !== 'accept_dispute')
  )
    throw new TypeError('invalid finding decision');
}

function validateGrant(value: Record<string, unknown>): void {
  if (
    (value['budget'] !== 'review' && value['budget'] !== 'checks') ||
    typeof value['rounds'] !== 'number' ||
    !Number.isSafeInteger(value['rounds']) ||
    value['rounds'] < 1
  )
    throw new TypeError('invalid round grant');
}
function validateVerdict(value: Record<string, unknown>): void {
  if (
    !id(value['activityType']) ||
    typeof value['outcome'] !== 'string' ||
    !['approved', 'rejected', 'completed', 'abandoned'].includes(value['outcome'])
  )
    throw new TypeError('invalid verdict');
}

export function refusalOf(
  runtime: StateRuntime,
  input: CrStateInput,
): CrStateRejected['reason'] | null {
  return refusalFor(runtime.state, input);
}

export function installStateUpdates(runtime: StateRuntime): void {
  wf.setHandler(
    crInputUpdate,
    async (input) => {
      // The run's first read decides what it holds (one-cr-store 8.3).
      await runtime.ready;
      const duplicate = runtime.state.inputs.find((queued) => queued.id === input.id);
      if (duplicate !== undefined) {
        const same = JSON.stringify(duplicate) === JSON.stringify(input);
        logInput(runtime, input, same, same ? 'duplicate' : 'source_conflict');
        await runtime.checkpoint();
        return {
          accepted: same,
          inputId: input.id,
          generation: runtime.state.generation,
          seq: runtime.state.seq,
          ...(same ? {} : { reason: 'source_conflict' }),
        };
      }
      // A durable receipt is checked before live validation, so a duplicate stays accepted
      // after the park retired and across continue-as-new. Loading does not mutate state.
      const settling = runtime.applyingReceipt(input);
      if (settling !== null) return settling;
      const loaded = await runtime.inputDelivery(input);
      const appliedDuringLoad = runtime.applyingReceipt(input);
      if (appliedDuringLoad !== null) return appliedDuringLoad;
      if (loaded.receipt !== null && loaded.disposition !== 'pending') return loaded.receipt;
      // No await between live validation and enqueue.
      const accepted = acceptInput(runtime.state, input);
      if (accepted.receipt.accepted) runtime.noteCheckpoint('input.accepted');
      runtime.state = accepted.state;
      logInput(
        runtime,
        input,
        accepted.receipt.accepted,
        accepted.receipt.accepted ? undefined : accepted.receipt.reason,
      );
      await runtime.checkpoint();
      if (accepted.receipt.accepted && input.kind === 'cancel') runtime.onCancelAccepted?.();
      return accepted.receipt;
    },
    { validator: validateInputShape },
  );
  wf.setHandler(getStateQuery, () => runtime.queryState());
}

// One line per input the workflow takes or turns away (run-logging 4.1): an exact duplicate is
// detail, a refusal names its reason.
function logInput(
  runtime: StateRuntime,
  input: CrStateInput,
  accepted: boolean,
  reason: string | undefined,
): void {
  const attrs = {
    changeRequestId: runtime.state.crId,
    inputId: input.id,
    inputKind: input.kind,
    source: input.source.kind,
    inputParkId: input.parkId,
    parkId: runtime.state.park?.id ?? null,
    ...(reason !== undefined && { reason }),
  };
  if (accepted) workflowLog(reason === 'duplicate' ? 'debug' : 'info', 'cr.input.accepted', attrs);
  else workflowLog('warn', 'cr.input.refused', attrs);
}
