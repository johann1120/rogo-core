import type { ActivityRecordRow } from '../../../lib/snapshotTypes';

const LEVEL_STRING = new Map<number, 'L1' | 'L2' | 'L3'>([
  [1, 'L1'],
  [2, 'L2'],
  [3, 'L3'],
]);

// The level the gate told this validator step it is running at
// (`inputData.parameters.assuranceLevel`), a number (1|2|3) — never on the
// payload itself, and never inferred from the activity type string.
export function levelOf(record: ActivityRecordRow | null): 'L1' | 'L2' | 'L3' | null {
  const parameters = record?.inputData?.['parameters'];
  if (typeof parameters !== 'object' || parameters === null || Array.isArray(parameters)) {
    return null;
  }
  const told = (parameters as Record<string, unknown>)['assuranceLevel'];
  return typeof told === 'number' ? (LEVEL_STRING.get(told) ?? null) : null;
}
