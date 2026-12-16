import { phaseStepId, stepKey } from '../../src/change-requests/core/deliverables/layout.js';
import {
  crFacts,
  recordFacts,
  StaticPipelineFacts,
} from '../../src/change-requests/core/pipeline/in-flight/__fakes__/build-facts.js';
import type {
  ChangeRequestFacts,
  RecordFacts,
} from '../../src/change-requests/core/pipeline/in-flight/facts.js';
import { PipelineFinishedActivities } from '../../src/change-requests/core/pipeline/in-flight/finished-activities.js';
import type { CrStateProjection } from '../../src/change-requests/core/ports/CrStateReader.port.js';
import type { FinishedActivity } from '../../src/change-requests/core/ports/FinishedActivities.port.js';
import { type ContractChange, describeFinishedActivities } from './FinishedActivities.contract.js';

const PHASE_STEP: ReadonlyMap<string, string> = new Map([
  ['phase_planner', 'default-phase-0'],
  ['developer', 'default-phase-1'],
  ['local_verification', 'default-phase-2'],
]);
const CR_STEP: ReadonlyMap<string, string> = new Map([
  ['detailed_design', 'cr/default-cr-4'],
  ['detailed_design_review_l1', 'cr/default-cr-5'],
]);

function keyOf(activityType: string, phaseNumber: number | null, cycle: number): string | null {
  const step = PHASE_STEP.get(activityType);
  if (phaseNumber === null || step === undefined) return null;
  return stepKey(phaseStepId(phaseNumber, step), cycle);
}

function recordsOf(activity: FinishedActivity): RecordFacts[] {
  return Array.from({ length: activity.rounds }, (_, index) => {
    const last = index === activity.rounds - 1;
    const started = activity.startedAt === null ? null : new Date(activity.startedAt);
    const finished = activity.finishedAt === null ? null : new Date(activity.finishedAt);
    return recordFacts(
      activity.activityType,
      keyOf(activity.activityType, activity.phaseNumber, index + 1),
      {
        status: last && activity.outcome === 'failed' ? 'failed' : 'success',
        cycle: index + 1,
        startedAt: started === null ? null : new Date(started.getTime() + index),
        completedAt: last ? finished : started,
        createdAt: new Date((started ?? new Date(0)).getTime() + index),
      },
    );
  });
}

function factsOf(change: ContractChange): ChangeRequestFacts {
  const ran = change.history.activities.filter((activity) => activity.outcome !== 'skipped');
  const current = change.history.running;
  const running = (current ? [current] : []).map((entry) =>
    recordFacts(entry.activityType, keyOf(entry.activityType, entry.phaseNumber, 1), {
      status: 'in_progress',
      startedAt: entry.startedAt === null ? null : new Date(entry.startedAt),
      completedAt: null,
      createdAt: new Date('2026-12-01T12:00:00.000Z'),
    }),
  );
  const steps = Object.fromEntries(
    change.history.activities
      .filter((activity) => activity.outcome === 'skipped')
      .map((activity) => [CR_STEP.get(activity.activityType) ?? '', { status: 'skipped' }]),
  );
  const status = change.history.ending === 'open' ? 'implementation' : change.history.ending;
  return crFacts({
    id: change.id,
    startedAt: change.history.startedAt === null ? null : new Date(change.history.startedAt),
    status,
    records: [...ran.flatMap((activity) => recordsOf(activity)), ...running],
    projection: {
      state: { crId: change.id, steps, phases: [] },
    } as unknown as CrStateProjection,
  });
}

describeFinishedActivities(
  'PipelineFinishedActivities',
  (changes) =>
    new PipelineFinishedActivities({
      facts: new StaticPipelineFacts(changes.map((change) => factsOf(change))),
      states: () => ({ readMany: () => Promise.resolve([]) }),
    }),
);
