// Compact saved completion routing; workflows consume no live level declarations.
import { isRecord } from '@rogo/api-schemas/primitives';
import { readStepParkOutcome, type StepParkOutcome } from './step-park-outcome.js';

export function readCompletionPark(
  value: unknown,
): { parkOutcome: StepParkOutcome; reason: string; assessmentDigest: string } | null {
  if (
    !isRecord(value) ||
    typeof value['reason'] !== 'string' ||
    typeof value['assessmentDigest'] !== 'string' ||
    value['reason'].length === 0 ||
    value['assessmentDigest'].length === 0
  )
    return null;
  const parkOutcome = readStepParkOutcome(value['parkOutcome']);
  return parkOutcome === null
    ? null
    : { parkOutcome, reason: value['reason'], assessmentDigest: value['assessmentDigest'] };
}
