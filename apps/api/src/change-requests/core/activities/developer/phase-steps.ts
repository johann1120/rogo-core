// The developer's phase, step by step (model-step-tools 8.4): each step of its plan phase as the
// plan file holds it now — what it does, its files, its doneMeans, its status and note — and the
// statuses and notes the phase's earlier developer attempts submitted, so a retry starts where the
// last one stopped instead of re-reading the plan file by hand. Read through the plan file's one
// reader (`IPlanFileStore`) and the CR store's attempts; nothing here writes (`report_step` does).
// The steps listed are the ones the phase owes (`owedSteps`); a skipped one is listed apart, with
// its reason and who, so the developer sees it and leaves it.

import { readDelivery } from '@rogo/api-schemas';
import { isRecord } from '@rogo/api-schemas/primitives';

import { owedSteps } from '../../pipeline/owed-steps/owed-steps.js';
import { getCrStore } from '../../ports/CrStore.port.js';
import { getPlanFileStore } from '../../ports/PlanFileStore.port.js';

export interface PhaseStepsInput {
  readonly changeRequestId: string;
  readonly activityRecordId: string;
  readonly activityType: string;
  readonly worktreePath: string;
  readonly crDocsDir: string;
  readonly phaseId: string | null;
  readonly planPhaseId: string | null;
}

export class PhaseStepsRefused extends Error {
  override readonly name = 'PhaseStepsRefused';
}

interface EarlierStep {
  readonly attempt: string;
  readonly step: string;
  readonly status: string;
  readonly note?: string;
}

// The `steps` an earlier attempt submitted, each with its status and note.
function submittedStepsOf(recordId: string, outputData: unknown): EarlierStep[] {
  const delivery = readDelivery(outputData);
  const payload = delivery.side === 'doer' ? delivery.payload : null;
  const steps = isRecord(payload) ? payload['steps'] : undefined;
  if (!Array.isArray(steps)) return [];
  return steps.filter(isRecord).flatMap((entry) =>
    typeof entry['step'] === 'string' && typeof entry['status'] === 'string'
      ? [
          {
            attempt: recordId,
            step: entry['step'],
            status: entry['status'],
            ...(typeof entry['note'] === 'string' && { note: entry['note'] }),
          },
        ]
      : [],
  );
}

/** The running phase's steps as the plan file holds them, with the earlier attempts' reports. */
export async function phaseStepsOf(input: PhaseStepsInput): Promise<unknown> {
  if (input.planPhaseId === null)
    throw new PhaseStepsRefused('No plan phase is running: this run works no phase of the plan.');
  const plan = await getPlanFileStore().read(
    input.worktreePath,
    input.crDocsDir,
    input.changeRequestId,
  );
  const phase = plan?.phases.find((entry) => entry.id === input.planPhaseId);
  if (phase === undefined)
    throw new PhaseStepsRefused(`The plan file holds no phase ${input.planPhaseId}.`);
  const { owed, skipped } = await owedSteps({
    changeRequestId: input.changeRequestId,
    planPhaseId: input.planPhaseId,
    steps: phase.steps,
  });
  const records = await getCrStore().attempts.list(input.changeRequestId);
  const earlier = records
    .filter(
      (record) =>
        record.id !== input.activityRecordId &&
        record.activityType === input.activityType &&
        record.phaseId === input.phaseId,
    )
    .flatMap((record) => submittedStepsOf(record.id, record.outputData));
  return {
    phase: { id: phase.id, title: phase.title, status: phase.status },
    ...(skipped.length > 0 && {
      skipped: skipped.map((skip) => ({
        id: skip.stepId,
        reason: skip.reason,
        by: skip.byName ?? skip.by,
        at: skip.at,
      })),
    }),
    steps: owed.map((step) => ({
      id: step.id,
      title: step.title,
      does: step.does,
      files: step.files,
      doneMeans: step.doneMeans,
      after: step.after,
      status: step.status,
      ...(step.note !== undefined && { note: step.note }),
      ...(step.verifiedBy !== undefined && { verifiedBy: step.verifiedBy }),
      earlier: earlier
        .filter((report) => report.step === step.id)
        .map(({ attempt, status, note }) => ({
          attempt,
          status,
          ...(note !== undefined && { note }),
        })),
    })),
  };
}
