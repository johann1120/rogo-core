// Explicit fixture writer: each declared mutation also writes the scenario's durable projection.
import type {
  PipelineViewContractHarness,
  PipelineWriter,
} from '../port-contracts/PipelineView.contract.js';
import { type CrFixtureInput, materializeCrFixture } from './projected-cr-fixture.js';

type Materialized = ReturnType<typeof materializeCrFixture>;
interface Scenario extends CrFixtureInput {
  designDeliveries: Map<string, string>;
  records: NonNullable<CrFixtureInput['records']>[number][];
  phases: NonNullable<CrFixtureInput['phases']>[number][];
  tickets: NonNullable<CrFixtureInput['tickets']>[number][];
  events: NonNullable<CrFixtureInput['events']>[number][];
}
export function projectPipelineWriter(
  harness: PipelineViewContractHarness,
  persist: (crId: string, fixture: Materialized) => Promise<void>,
): PipelineViewContractHarness {
  const scenarios = new Map<string, Scenario>();
  const views = new Map<string, Materialized['view']>();
  const source = harness.write;
  function scenario(id: string): Scenario {
    const fixture = scenarios.get(id);
    if (fixture === undefined) throw new Error('Missing declared pipeline scenario');
    return fixture;
  }
  async function project(id: string): Promise<void> {
    const result = materializeCrFixture(scenario(id));
    for (const [activityType, recordId] of scenario(id).designDeliveries) {
      const row = result.definition.cr.steps.find(
        (step) => step.kind === 'activity' && step.activityType === activityType,
      );
      const step =
        row === undefined
          ? undefined
          : new Map(Object.entries(result.projection.state.steps)).get(`cr/${row.id}`);
      if (step === undefined) throw new Error('Declared design delivery has no frozen step');
      step.status = 'success';
      // Its accepted attempt, as the workflow names it (one-cr-store 8.4).
      step.deliveryRecordRef = { kind: 'activity_record', id: recordId };
      delete step.resultRef;
    }
    await persist(id, result);
    views.set(id, result.view);
  }
  const write: PipelineWriter = {
    changeRequest: async (input) => {
      const id = await source.changeRequest(input);
      scenarios.set(id, {
        crId: id,
        status: input.status,
        records: [],
        designDeliveries: new Map(),
        phases: [],
        tickets: [],
        events: [],
        completedAt: input.completedAt ?? null,
        updatedAt: input.createdAt,
        prUrl: input.prUrl ?? null,
        stop: {
          stopAfter: input.stopAfter ?? null,
          stoppedAt: input.stoppedAt ?? null,
          releasedBy: input.releasedBy ?? null,
          releasedAt: input.releasedAt ?? null,
        },
      });
      await project(id);
      return id;
    },
    record: async (crId, input) => {
      const id = await source.record(crId, input);
      scenario(crId).records.push({
        ...input,
        id,
        createdAt: input.startedAt,
        inputData: { stepKey: input.stepKey, parameters: { cycle: input.cycle ?? 1 } },
      });
      await project(crId);
      return id;
    },
    designDelivery: async (crId, activityType, recordId) => {
      if (
        !scenario(crId).records.some(
          (record) =>
            record.id === recordId &&
            record.activityType === activityType &&
            record.status === 'success',
        )
      )
        throw new Error('Declared design delivery is not this CR successful producer');
      scenario(crId).designDeliveries.set(activityType, recordId);
      await project(crId);
    },
    phase: async (crId, input) => {
      const id = await source.phase(crId, input);
      if (input.superseded !== true)
        scenario(crId).phases.push({ id, number: input.number, status: 'in_progress' });
      await project(crId);
      return id;
    },
    ticket: async (crId, input) => {
      const id = await source.ticket(crId, input);
      scenario(crId).tickets.push({ ...input, id });
      await project(crId);
      return id;
    },
    event: async (crId, input) => {
      await source.event(crId, input);
      scenario(crId).events.push({
        eventType: input.type,
        occurredAt: input.occurredAt,
        eventData: input.data,
        entityId: input.phaseId ?? crId,
      });
      await project(crId);
    },
    session: (id, input) => source.session(id, input),
  };
  return {
    ...harness,
    write,
    loadStateView: (projection) => {
      const view = views.get(projection.state.crId);
      if (view === undefined) throw new Error('Missing declared pipeline projection');
      return Promise.resolve(view);
    },
  };
}
