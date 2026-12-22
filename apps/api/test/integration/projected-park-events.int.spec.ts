import type { CrProgressState } from '@rogo/api-schemas';
import { pino } from 'pino';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { portFactsExtraSources } from '../../src/change-requests/core/agent-interface/facts-extra.js';
import { AgentSignals } from '../../src/change-requests/core/agent-interface/signals.js';
import { configureDecide } from '../../src/change-requests/core/decide/decide.js';
import {
  projectedParkEvent,
  withProjectedParks,
} from '../../src/change-requests/core/decide/park-triage/history.js';
import { ParkTriage } from '../../src/change-requests/core/decide/park-triage/ParkTriage.js';
import { FakeDecisionModel } from '../../src/change-requests/core/decide/ports/__fakes__/FakeDecisionModel.js';
import { registerDecisionModel } from '../../src/change-requests/core/decide/ports/DecisionModel.port.js';
import { getPipelineView } from '../../src/change-requests/core/ports/PipelineView.port.js';
import { projectionEvent } from '../../src/change-requests/core/state/projection.js';
import {
  asLogRow,
  DecisionsConsumer,
} from '../../src/change-requests/infrastructure/events/DecisionsConsumer.js';
import { registerModelUses } from '../../src/models/core/ports/ModelUses.port.js';
import type { EventLogRow } from '../../src/shared/core/domain/event-log.js';
import { FakeModelUses } from '../../src/shared/core/ports/__fakes__/FakeModelUses.js';
import { fakeEntry } from '../../src/shared/core/ports/__fakes__/FakeProviderRegistry.js';
import { setProjectedControlFixture } from '../_helpers/cr-state-controls.js';
import { EVERYONE } from '../_helpers/tool-call.js';
import {
  buildTestApp,
  resetAllPorts,
  seedChangeRequest,
  TEST_IDS,
  type TestHarness,
} from './_setup.js';

const logger = pino({ level: 'silent' });
function checkpoint(state: CrProgressState) {
  return projectionEvent(
    structuredClone(state),
    'design_review',
    'blocked',
    '2026-10-23T12:00:00.000Z',
    'corr-history',
  );
}
describe('projected park event consumers', () => {
  let h: TestHarness;
  let model: FakeDecisionModel;
  beforeEach(async () => {
    h = buildTestApp();
    model = new FakeDecisionModel();
    registerDecisionModel(model);
    const entry = fakeEntry({
      id: 'history-model',
      providerId: 'typesafe',
      servedName: 'history-model',
      label: 'History model',
      contextWindow: 64_000,
      family: 'jev',
    });
    const uses = new FakeModelUses([entry]);
    await uses.set('decide.park_triage', { entryId: entry.id, fallbackEntryIds: [] }, 'test');
    registerModelUses(uses);
    configureDecide({ timeoutMs: 1000, maxInFlight: 8, act: [], captureContent: false });
  });
  afterEach(() => {
    resetAllPorts();
  });
  async function parked(reason = 'first exhausted review') {
    const cr = await seedChangeRequest(h, { status: 'blocked', title: 'Projected event' });
    const state = setProjectedControlFixture(h.store, cr.id, {
      status: 'blocked',
      stepIndex: 3,
      park: { kind: 'exhausted', reason },
    });
    return { crId: cr.id, state, event: checkpoint(state) };
  }
  it('loads an archived park reason from its original evidence after the current park changes', async () => {
    const first = await parked();
    const row = asLogRow(first.event);
    const second = setProjectedControlFixture(h.store, first.crId, {
      status: 'blocked',
      stepIndex: 5,
      park: { kind: 'error', reason: 'later provider error' },
    });
    expect(second.park?.id).not.toBe(first.state.park?.id);
    const archived = await projectedParkEvent(row);
    expect(archived).toMatchObject({
      eventId: first.state.park?.id,
      eventType: 'cr.blocked',
      entityId: first.crId,
      eventData: {
        reason: 'first exhausted review',
        ranOutOfCycles: true,
        blockKind: 'error',
        stepIndex: 3,
        gate: { phaseId: null, producer: 'solution_architect' },
      },
    });
    expect(archived?.eventData['reason']).not.toBe('later provider error');
  });
  it('normalizes repeated checkpoints and a legacy announcement into one park identity', async () => {
    const f = await parked();
    const first = asLogRow(f.event);
    const legacy = await projectedParkEvent(first);
    if (legacy === null) throw new Error('missing historical park');
    const repeated = asLogRow(checkpoint({ ...f.state, seq: f.state.seq + 1 }));
    const events = await withProjectedParks([first, repeated, legacy]);
    expect(events.filter((row) => row.eventType === 'cr.blocked')).toEqual([legacy]);
    expect(events.filter((row) => row.eventType === 'cr.state.changed')).toHaveLength(2);
  });
  it('routes a state checkpoint through outcome observation and real triage exactly once per park', async () => {
    const f = await parked();
    const triage = new ParkTriage({ logger, captureContent: false });
    const observed: EventLogRow[] = [];
    const consumer = new DecisionsConsumer(triage, {
      observe: (row) => {
        observed.push(row);
        return Promise.resolve();
      },
    });
    await consumer.consume(f.event);
    await triage.settled();
    await consumer.consume(checkpoint({ ...f.state, seq: f.state.seq + 1 }));
    await triage.settled();
    expect(observed.map((row) => row.eventType)).toEqual([
      'cr.state.changed',
      'cr.blocked',
      'cr.state.changed',
      'cr.blocked',
    ]);
    expect([...h.decisionLog.rows.values()].map((row) => row.subject)).toEqual([
      { kind: 'park', key: f.state.park?.id },
    ]);
    expect(model.requests).toHaveLength(1);
  });
  it('ignores non-park checkpoints and refuses to triage a retired park from delayed delivery', async () => {
    const f = await parked();
    const triage = new ParkTriage({ logger, captureContent: false });
    setProjectedControlFixture(h.store, f.crId, { status: 'design', stepIndex: 2, park: null });
    expect(await triage.onParked(asLogRow(f.event))).toEqual({
      triaged: false,
      why: 'no_current_park',
    });
    expect(await triage.onParked(asLogRow(checkpoint({ ...f.state, park: null })))).toEqual({
      triaged: false,
      why: 'not a park',
    });
    expect(model.requests).toEqual([]);
  });
  it('publishes one AgentSignals cause for a v9 park and rereads current progress on redelivery', async () => {
    const f = await parked();
    const published: string[] = [];
    const signals = new AgentSignals({
      outbox: h.signalOutbox,
      publish: (event) => {
        published.push(event.type);
        return Promise.resolve();
      },
      customerOf: () => Promise.resolve(TEST_IDS.customerId),
      customers: () => Promise.resolve([TEST_IDS.customerId]),
      inFlight: () =>
        getPipelineView().inFlight({
          repositoryIds: [TEST_IDS.repositoryId],
          doneSince: new Date(0),
        }),
      endingOf: () => Promise.resolve(null),
      endedSince: () => Promise.resolve([]),
      pendingApproval: () => Promise.resolve(null),
      factsExtra: portFactsExtraSources,
      logger,
    });
    expect(await signals.onEvent(f.event, EVERYONE)).toBe(1);
    expect(await signals.onEvent(f.event, EVERYONE)).toBe(0);
    expect(h.signalOutbox.rows).toHaveLength(1);
    expect(published).toEqual(['cr.signal.needs_you']);
    setProjectedControlFixture(h.store, f.crId, { status: 'design', stepIndex: 2, park: null });
    expect(await signals.onEvent(f.event, EVERYONE)).toBe(0);
    expect(published).toHaveLength(1);
  });
});
