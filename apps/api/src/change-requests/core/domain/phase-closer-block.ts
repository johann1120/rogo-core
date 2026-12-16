import { type SubmittedStep, submittedStepSchema } from '@rogo/api-schemas';

// Acceptance names one closer attempt and the exact statuses it could not pass.
// A Resume creates a fresh attempt, so the old acceptance cannot follow it.
export interface PhaseCloserBlock {
  activityRecordId: string;
  steps: SubmittedStep[];
  statusesReadable: boolean;
}

// Persisted events are unknown input. Workflow code imports the type only;
// schema validation belongs to the API-side event readers.
export function readPhaseCloserBlock(value: unknown): PhaseCloserBlock | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const input = value as Record<string, unknown>;
  if (
    typeof input['activityRecordId'] !== 'string' ||
    input['activityRecordId'].trim() === '' ||
    typeof input['statusesReadable'] !== 'boolean' ||
    !Array.isArray(input['steps'])
  )
    return null;
  const steps: SubmittedStep[] = [];
  const seen = new Set<string>();
  for (const value of input['steps']) {
    const parsed = submittedStepSchema.safeParse(value);
    if (
      !parsed.success ||
      parsed.data.status !== 'blocked' ||
      (parsed.data.note ?? '').trim() === '' ||
      seen.has(parsed.data.step)
    )
      return null;
    seen.add(parsed.data.step);
    steps.push(parsed.data);
  }
  if (input['statusesReadable'] ? steps.length === 0 : steps.length > 0) return null;
  return {
    activityRecordId: input['activityRecordId'],
    steps,
    statusesReadable: input['statusesReadable'],
  };
}
