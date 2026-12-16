import type { PlanFile, SubmittedStep } from '@rogo/api-schemas';
import { submittedStepSchema } from '@rogo/api-schemas';
import { normalizeRepoPath } from '@rogo/api-schemas/primitives';

import type { FailedEntry } from '../../review-protocol/failed-list.js';
import type { ReviseBase } from '../../review-protocol/revise-base.js';

// Status comes from the exact accepted base, never the mutable plan's current statuses.
// Only the current phase's declared step files grant code bounds. A prior round's plan entries
// are rebuilt so a completed step or another phase cannot carry an old grant forward.
export function withPlannedStepFailures(
  revise: ReviseBase,
  input: {
    phaseId: string | null;
    planPhaseId: string | null;
    plan: Pick<PlanFile, 'phases'> | null;
  },
): ReviseBase {
  const original = revise.failedList.filter((entry) => entry.source !== 'plan');
  const phase =
    input.phaseId !== null && revise.basePhaseId === input.phaseId
      ? input.plan?.phases.find((candidate) => candidate.id === input.planPhaseId)
      : undefined;
  const blocked = new Map(
    submittedSteps(revise.basePayload)
      .filter((step) => step.status === 'blocked')
      .map((step) => [step.step, step]),
  );
  const entries: FailedEntry[] = [];
  for (const step of phase?.steps ?? []) {
    const previous = blocked.get(step.id);
    if (previous === undefined) continue;
    blocked.delete(step.id);
    const note = previous.note?.trim();
    entries.push({
      source: 'plan',
      phaseId: phase?.id ?? '',
      stepId: step.id,
      deliveryRecordId: revise.baseRecordId,
      reason:
        note === undefined || note === ''
          ? 'The base delivery left this planned step blocked.'
          : note,
      files: [...new Set(step.files.flatMap((file) => concreteFile(file)))],
    });
  }
  if (entries.length === 0 && original.length === revise.failedList.length) return revise;
  return { ...revise, failedList: [...original, ...entries] };
}

function submittedSteps(payload: unknown): SubmittedStep[] {
  if (typeof payload !== 'object' || payload === null) return [];
  const steps = Object.getOwnPropertyDescriptor(payload, 'steps')?.value as unknown;
  if (!Array.isArray(steps)) return [];
  return steps.flatMap((step) => {
    const parsed = submittedStepSchema.safeParse(step);
    return parsed.success ? [parsed.data] : [];
  });
}

// A scope pattern's trailing star grants a prefix. Plan files are exact paths, so malformed
// paths and globs grant nothing rather than accidentally opening the whole worktree: a file is a
// repo path (`normalizeRepoPath`), not the root, with no `*` and no control character in it.
function concreteFile(value: string): string[] {
  const file = normalizeRepoPath(value);
  if (file === null || file === '' || file.includes('*') || /\p{Cc}/u.test(file)) return [];
  return [file];
}
