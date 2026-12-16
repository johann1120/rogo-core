import type { CrProgressState } from '@rogo/api-schemas';
import { getLogger } from '../../../../logger.js';
import { frozenValue } from '../../../../platform/core/domain/settings/frozen.js';
import { DESIGN_CORRECTION_EVIDENCE_MAX_BYTES } from '../../../../platform/core/domain/settings/workflow.js';
import type { DesignCorrectionBatch } from '../../review-protocol/design-correction.js';
import { decodeDesignCorrectionBatch } from '../../review-protocol/design-correction-evidence.js';
import { currentStepKey } from '../../state/status.js';
import {
  type DesignCorrectionPreparationPorts,
  type PrepareDesignCorrectionInput,
  validateFrozenBatch,
} from './prepare.js';

export interface LoadDesignCorrectionInput extends PrepareDesignCorrectionInput {
  targetKey?: string;
}
export type LoadDesignCorrectionResult =
  | { ok: true; batch: DesignCorrectionBatch }
  | { ok: false; reason: string };
type Ports = Pick<
  DesignCorrectionPreparationPorts,
  'crStates' | 'crEvidence' | 'frozenSettings' | 'changeRequests'
>;

// A cold workflow restore must validate immutable evidence against its current canonical owner.
export async function loadDesignCorrectionBatch(
  input: LoadDesignCorrectionInput,
  ports: Ports,
): Promise<LoadDesignCorrectionResult> {
  const current = async (): Promise<CrProgressState | null> => {
    const projection = await ports.crStates.read(input.changeRequestId);
    const state = projection?.state;
    const operation = state?.designCorrection;
    if (
      state?.crId !== input.changeRequestId ||
      state.lifecycle.kind !== 'active' ||
      state.generation !== input.generation ||
      state.executionEpoch !== input.executionEpoch ||
      input.ref.kind !== 'record_bundle' ||
      operation?.ref.kind !== 'record_bundle' ||
      operation.ref.id !== input.ref.id ||
      operation.generation !== input.generation ||
      operation.executionEpoch !== input.executionEpoch ||
      state.inputs.some((entry) => entry.kind === 'cancel' || entry.kind === 'redo')
    )
      return null;
    if (input.targetKey !== undefined) {
      const step = Object.getOwnPropertyDescriptor(state.steps, input.targetKey)?.value as
        | CrProgressState['steps'][string]
        | undefined;
      if (
        operation.stage !== 'reopened' ||
        currentStepKey(state) !== input.targetKey ||
        step?.status !== 'running' ||
        step.incomingCorrection?.ref.id !== input.ref.id ||
        step.incomingCorrection.targetKey !== input.targetKey
      )
        return null;
    } else if (operation.stage !== 'prepared') return null;
    return state;
  };
  const state = await current();
  if (state === null) return { ok: false, reason: 'Design correction owner changed' };
  const frozen = await ports.frozenSettings.read(input.changeRequestId);
  if ((await current()) === null) return { ok: false, reason: 'Design correction owner changed' };
  const raw = await ports.crEvidence.load(input.changeRequestId, input.ref.id);
  if ((await current()) === null) return { ok: false, reason: 'Design correction owner changed' };
  if (
    Buffer.byteLength(JSON.stringify(raw), 'utf8') >
    frozenValue(frozen, DESIGN_CORRECTION_EVIDENCE_MAX_BYTES)
  )
    return { ok: false, reason: 'Design correction evidence exceeds its frozen storage bound' };
  let batch: DesignCorrectionBatch;
  try {
    batch = decodeDesignCorrectionBatch(raw['batch']);
    await validateFrozenBatch(input, state, batch, ports, input.targetKey === undefined);
  } catch (error) {
    // The decode or validation error kept (run-logging 8.5); the answer is the same.
    getLogger().warn(
      { err: error, evidenceId: input.ref.id, stage: 'load' },
      'design_correction.evidence_invalid',
    );
    return { ok: false, reason: 'Design correction evidence differs from its frozen definition' };
  }
  if ((await current()) === null) return { ok: false, reason: 'Design correction owner changed' };
  if (
    JSON.stringify(state.designCorrection?.targetKeys) !==
    JSON.stringify(batch.targets.map((target) => target.stepKey))
  )
    return { ok: false, reason: 'Design correction target ownership differs' };
  return { ok: true, batch };
}
