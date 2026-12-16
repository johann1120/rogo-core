import { type CrState, type StationId, stationIndex } from '@rogo/api-schemas';
import type { WorkflowStepRow } from '../../domain/workflow.js';
import type { CrStateProjection, ICrStateReader } from '../../ports/CrStateReader.port.js';
import type {
  ChangeEnding,
  ChangeHistory,
  FinishedActivities,
  FinishedActivity,
  RunningActivity,
} from '../../ports/FinishedActivities.port.js';
import { type PlacedRecord, placedRecords, stationOfStep } from './current-step.js';
import type { ChangeRequestFacts, PipelineFactsReader } from './facts.js';

export interface PipelineFinishedActivitiesDeps {
  facts: Pick<PipelineFactsReader, 'byIds'>;
  states: () => Pick<ICrStateReader, 'readMany'>;
}

function endingOf(cr: ChangeRequestFacts): ChangeEnding {
  if (cr.status === 'completed' || cr.status === 'cancelled' || cr.status === 'failed')
    return cr.status;
  return 'open';
}

function finishedOf(group: readonly PlacedRecord[]): FinishedActivity | null {
  const first = group.at(0);
  const last = group.at(-1);
  if (!first || !last) return null;
  const { status } = last.record;
  if (status !== 'success' && status !== 'failed') return null;
  const cycles = new Set(group.map((placed) => placed.record.cycle ?? 1));
  return {
    station: last.station,
    activityType: last.record.activityType,
    phaseNumber: last.phaseNumber,
    outcome: status === 'success' ? 'done' : 'failed',
    rounds: Math.max(1, cycles.size),
    startedAt: first.record.startedAt?.toISOString() ?? null,
    finishedAt: last.record.completedAt?.toISOString() ?? null,
  };
}

function runningOf(records: readonly PlacedRecord[]): RunningActivity | null {
  const current = records.findLast(({ record }) => record.status === 'in_progress');
  if (!current) return null;
  const { station, phaseNumber, record } = current;
  return {
    station,
    phaseNumber,
    activityType: record.activityType,
    rounds: record.cycle ?? 1,
    startedAt: record.startedAt?.toISOString() ?? null,
  };
}

function ranOf(records: readonly PlacedRecord[]): FinishedActivity[] {
  const groups = new Map<string, PlacedRecord[]>();
  for (const placed of records) {
    const key = [placed.stepId, placed.phaseNumber ?? '', placed.record.activityType].join('|');
    groups.set(key, [...(groups.get(key) ?? []), placed]);
  }
  return [...groups.values()].flatMap((group) => finishedOf(group) ?? []);
}

function activityOf(step: WorkflowStepRow): string | null {
  if (step.kind === 'activity') return step.activityType;
  if (step.kind === 'gate_cycle') return step.config.validatorActivityTypes.at(0) ?? null;
  return null;
}

interface SkippedAt {
  step: WorkflowStepRow | undefined;
  station: StationId | null;
  phaseNumber: number | null;
}

function placeOfKey(cr: ChangeRequestFacts, state: CrState, key: string): SkippedAt {
  const stepId = key.slice(key.lastIndexOf('/') + 1);
  if (key.startsWith('cr/')) {
    const step = cr.definition?.cr.steps.find((candidate) => candidate.id === stepId);
    return { step, station: step ? stationOfStep(step) : null, phaseNumber: null };
  }
  const phaseId = key.slice('phase:'.length, key.lastIndexOf('/'));
  return {
    step: cr.definition?.phase.steps.find((candidate) => candidate.id === stepId),
    station: 'build',
    phaseNumber: state.phases.find((phase) => phase.id === phaseId)?.number ?? null,
  };
}

function skippedOf(cr: ChangeRequestFacts, state: CrState | undefined): FinishedActivity[] {
  if (state === undefined) return [];
  return Object.entries(state.steps).flatMap(([key, fact]): FinishedActivity[] => {
    if (fact.status !== 'skipped') return [];
    const { step, station, phaseNumber } = placeOfKey(cr, state, key);
    const activityType = step ? activityOf(step) : null;
    if (activityType === null || station === null) return [];
    return [
      {
        station,
        activityType,
        phaseNumber,
        outcome: 'skipped',
        rounds: 0,
        startedAt: null,
        finishedAt: null,
      },
    ];
  });
}

function inOrder(activities: readonly FinishedActivity[]): FinishedActivity[] {
  return activities
    .map((activity, index) => ({ activity, index }))
    .toSorted(
      (a, b) =>
        stationIndex(a.activity.station) - stationIndex(b.activity.station) ||
        (a.activity.phaseNumber ?? 0) - (b.activity.phaseNumber ?? 0) ||
        a.index - b.index,
    )
    .map(({ activity }) => activity);
}

export class PipelineFinishedActivities implements FinishedActivities {
  constructor(private readonly deps: PipelineFinishedActivitiesDeps) {}

  async of(changeRequestIds: readonly string[]): Promise<Map<string, ChangeHistory>> {
    const ids = [...new Set(changeRequestIds)];
    if (ids.length === 0) return new Map();
    const facts = await this.deps.facts.byIds(ids);
    const unread = facts.filter((cr) => cr.projection === undefined).map((cr) => cr.id);
    const read = unread.length > 0 ? await this.deps.states().readMany(unread) : [];
    const projections = new Map<string, CrStateProjection>(
      read.map((projection) => [projection.state.crId, projection]),
    );
    return new Map(
      facts.map((cr) => {
        const records = placedRecords(cr);
        const ending = endingOf(cr);
        const state = (cr.projection ?? projections.get(cr.id))?.state;
        return [
          cr.id,
          {
            ending,
            startedAt: cr.startedAt?.toISOString() ?? null,
            running: ending === 'open' ? runningOf(records) : null,
            activities: inOrder([...ranOf(records), ...skippedOf(cr, state)]),
          },
        ];
      }),
    );
  }
}
