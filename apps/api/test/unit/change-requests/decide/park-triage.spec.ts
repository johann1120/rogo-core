import { materializeCrFixture } from '../../../_helpers/projected-cr-fixture.js';
// ParkTriage (_plans/jev/jev-pilots-implementation.md 4.2, 4.7) on the fakes: a park's row claimed
// `pending` before the model answers and `onParked` resolved then (what the consumer acks after);
// one row per park whoever asks; no row and no bump without a route; a park the log has not
// archived yet; two successive parks; the parks never triaged; the boot backstop; fail-soft.

import { pino } from 'pino';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { configureDecide } from '../../../../src/change-requests/core/decide/decide.js';
import { ParkTriage } from '../../../../src/change-requests/core/decide/park-triage/ParkTriage.js';
import { FakeDecisionLog } from '../../../../src/change-requests/core/decide/ports/__fakes__/FakeDecisionLog.js';
import {
  FakeDecisionModel,
  type ScriptedDecision,
} from '../../../../src/change-requests/core/decide/ports/__fakes__/FakeDecisionModel.js';
import { FakeParkFacts } from '../../../../src/change-requests/core/decide/ports/__fakes__/FakeParkFacts.js';
import {
  registerDecisionLog,
  resetDecisionLog,
} from '../../../../src/change-requests/core/decide/ports/DecisionLog.port.js';
import {
  registerDecisionModel,
  resetDecisionModel,
} from '../../../../src/change-requests/core/decide/ports/DecisionModel.port.js';
import {
  type ParkFacts,
  registerParkFacts,
  resetParkFacts,
} from '../../../../src/change-requests/core/decide/ports/ParkFacts.port.js';
import { TRY_SUBJECT_KIND } from '../../../../src/change-requests/core/decide/types.js';
import type {
  CrChangeReason,
  WorkflowEventType,
} from '../../../../src/change-requests/core/domain/workflow.js';
import { buildDefaultDefinition } from '../../../../src/change-requests/core/pipeline/CodeWorkflowDefinitionService.js';
import {
  registerCrChangeNotifier,
  resetCrChangeNotifier,
} from '../../../../src/change-requests/core/ports/CrChangeNotifier.port.js';
import {
  registerModelUses,
  resetModelUses,
} from '../../../../src/models/core/ports/ModelUses.port.js';
import type { EventLogRow } from '../../../../src/shared/core/domain/event-log.js';
import { FakeModelUses } from '../../../../src/shared/core/ports/__fakes__/FakeModelUses.js';
import { fakeEntry } from '../../../../src/shared/core/ports/__fakes__/FakeProviderRegistry.js';

const logger = pino({ level: 'silent' });
const JEV = fakeEntry({
  id: 'e-jev',
  providerId: 'typesafe',
  servedName: 'jev-1.13.0',
  label: 'Jev 1.13',
  family: 'jev',
  contextWindow: 64_000,
});
const DEFINITION = { cr: buildDefaultDefinition('cr'), phase: buildDefaultDefinition('phase') };

let n = 0;
function row(
  crId: string,
  eventType: WorkflowEventType,
  at: number,
  eventData: Record<string, unknown>,
  eventId?: string,
): EventLogRow {
  n += 1;
  return {
    id: `row-${String(n)}`,
    ...(eventId !== undefined && { eventId }),
    eventType,
    changeRequestId: crId,
    correlationId: 'corr-1',
    occurredAt: new Date(at),
    entityType: 'change_request',
    entityId: crId,
    eventData,
    createdAt: new Date(at),
  };
}

function park(crId: string, at: number, eventId: string, o: Record<string, unknown> = {}) {
  return row(
    crId,
    'cr.blocked',
    at,
    {
      stepIndex: 6,
      activityType: 'release_planner',
      blockKind: 'error',
      reason: 'release_planner hit maxTurns before calling submit_release_plan',
      ...o,
    },
    eventId,
  );
}

function factsOf(crId: string, events: EventLogRow[]): ParkFacts {
  const fixture = {
    changeRequest: { id: crId, status: 'blocked', title: 'Pay by card', requirements: 'Card.' },
    scope: { clientId: 'client-1', customerId: 'customer-1', repositoryId: 'repo-1' },
    events,
    records: [],
    definition: DEFINITION,
    phases: [],
  };
  return {
    ...fixture,
    view: materializeCrFixture({
      crId: fixture.changeRequest.id,
      status: fixture.changeRequest.status,
      definition: fixture.definition,
      events: fixture.events,
      records: fixture.records,
      phases: [],
    }).view,
  };
}

const INTO_BLOCKED = (crId: string, at: number): EventLogRow =>
  row(crId, 'cr.state.changed', at, { fromStatus: 'planning', toStatus: 'blocked' });

// A reply that settles only when the spec says so.
function held(): { reply: ScriptedDecision; release: () => void } {
  const opened: (() => void)[] = [];
  const gate = new Promise<void>((resolve) => {
    opened.push(resolve);
  });
  return {
    reply: async (request) => {
      await gate;
      return await new FakeDecisionModel().decide(request);
    },
    release: () => {
      for (const open of opened) open();
    },
  };
}

describe('ParkTriage', () => {
  let model: FakeDecisionModel;
  let log: FakeDecisionLog;
  let facts: FakeParkFacts;
  let bumps: { crId: string; reason: CrChangeReason }[];
  let triage: ParkTriage;

  beforeEach(async () => {
    model = new FakeDecisionModel();
    log = new FakeDecisionLog();
    facts = new FakeParkFacts();
    bumps = [];
    const uses = new FakeModelUses([JEV]);
    await uses.set('decide.park_triage', { entryId: 'e-jev', fallbackEntryIds: [] }, 'test');
    registerDecisionModel(model);
    registerDecisionLog(log);
    registerModelUses(uses);
    registerParkFacts(facts);
    registerCrChangeNotifier({
      bump: (crId, reason) => {
        bumps.push({ crId, reason });
        return Promise.resolve(1);
      },
    });
    configureDecide({
      timeoutMs: 1000,
      maxInFlight: 8,
      act: [],
      captureContent: false,
      random: () => 0,
    });
    triage = new ParkTriage({ logger, captureContent: false });
  });

  afterEach(() => {
    resetDecisionModel();
    resetDecisionLog();
    resetModelUses();
    resetParkFacts();
    resetCrChangeNotifier();
  });

  it('claims the park’s row before the model answers, resolves then, and bumps the CR when it completes', async () => {
    const p = park('cr-1', 1100, 'cr-cr-1:41');
    facts.facts.set('cr-1', factsOf('cr-1', [INTO_BLOCKED('cr-1', 1000), p]));
    const answer = held();
    model.script('typesafe/jev-1.13.0', answer.reply);

    const outcome = await triage.onParked(p);

    // Resolved with the model still answering: the row is there, pending, and nothing is bumped.
    expect(outcome).toEqual({ triaged: true, eventId: 'cr-cr-1:41' });
    const [claimed] = [...log.rows.values()];
    expect(claimed?.outcome).toBe('pending');
    expect(claimed?.subject).toEqual({ kind: 'park', key: 'cr-cr-1:41' });
    expect(claimed?.subject.kind).not.toBe(TRY_SUBJECT_KIND);
    expect(claimed?.mode).toBe('advise');
    expect(claimed?.changeRequestId).toBe('cr-1');
    expect(claimed?.customerId).toBe('customer-1');
    expect(claimed?.questions.map((q) => q.id)).toEqual([
      'cause',
      'next_action',
      'error_class',
      'resume_alone_passes',
    ]);
    expect(bumps).toEqual([]);

    answer.release();
    await triage.settled();
    expect([...log.rows.values()].map((r) => r.outcome)).toEqual(['ok']);
    expect(bumps).toEqual([{ crId: 'cr-1', reason: 'decision.park_triaged' }]);
  });

  it('asks a park once, however often it is announced', async () => {
    const p = park('cr-1', 1100, 'cr-cr-1:41');
    facts.facts.set('cr-1', factsOf('cr-1', [INTO_BLOCKED('cr-1', 1000), p]));
    await triage.onParked(p);
    await triage.onParked(p);
    await triage.settled();
    expect(model.requests).toHaveLength(1);
    expect(log.rows.size).toBe(1);
  });

  it('triages a park the event log has not archived yet', async () => {
    const p = park('cr-1', 1100, 'cr-cr-1:41');
    const current = factsOf('cr-1', [INTO_BLOCKED('cr-1', 1000), p]);
    facts.facts.set('cr-1', { ...current, events: [INTO_BLOCKED('cr-1', 1000)] });
    expect(await triage.onParked(p)).toEqual({ triaged: true, eventId: 'cr-cr-1:41' });
    await triage.settled();
    expect(log.rows.size).toBe(1);
  });

  it('asks each of two successive parks, and never an older one again', async () => {
    const first = park('cr-1', 1100, 'cr-cr-1:41');
    facts.facts.set('cr-1', factsOf('cr-1', [INTO_BLOCKED('cr-1', 1000), first]));
    await triage.onParked(first);
    const second = park('cr-1', 3100, 'cr-cr-1:77', { stepIndex: 3, activityType: null });
    facts.facts.set(
      'cr-1',
      factsOf('cr-1', [
        INTO_BLOCKED('cr-1', 1000),
        first,
        row('cr-1', 'cr.state.changed', 2000, {
          fromStatus: 'blocked',
          toStatus: 'planning',
          reason: 'resume from block',
        }),
        INTO_BLOCKED('cr-1', 3000),
        second,
      ]),
    );
    await triage.onParked(second);
    // The first park announced again, late: it is no longer the current one.
    expect(await triage.onParked(first)).toEqual({ triaged: false, why: 'not_current' });
    await triage.settled();
    expect([...log.rows.values()].map((r) => r.subject.key)).toEqual(['cr-cr-1:41', 'cr-cr-1:77']);
    expect(model.requests).toHaveLength(2);
  });

  it.each([
    ['a person’s wait', { blockKind: 'human' }, 'human_wait'],
    [
      'a merge conflict with the target branch',
      { reason: 'cr_reviewer produced no verdict: Merge conflict with develop in src/a.ts' },
      'merge_conflict',
    ],
  ])('never triages %s', async (_name, o, why) => {
    const p = park('cr-1', 1100, 'cr-cr-1:41', o);
    facts.facts.set('cr-1', factsOf('cr-1', [INTO_BLOCKED('cr-1', 1000), p]));
    expect(await triage.onParked(p)).toEqual({ triaged: false, why });
    expect(log.rows.size).toBe(0);
    expect(model.requests).toHaveLength(0);
  });

  it('passes over an event that is no park, or names none', async () => {
    const changed = row('cr-1', 'cr.state.changed', 1000, {});
    expect(await triage.onParked(changed)).toEqual({ triaged: false, why: 'not a park' });
    const bare = row('cr-1', 'cr.blocked', 1100, { stepIndex: 5, blockKind: 'error' });
    expect(await triage.onParked(bare)).toEqual({ triaged: false, why: 'no_event_id' });
  });

  it('puts the parked record’s last turns in the state when content is captured, and goes on without them when they cannot be read', async () => {
    const capturing = new ParkTriage({ logger, captureContent: true });
    const p = park('cr-1', 1100, 'cr-cr-1:41');
    const record = {
      id: 'rec-planner',
      phaseId: null,
      activityType: 'release_planner',
      status: 'failed',
      inputData: null,
      outputData: null,
      createdAt: new Date(1050),
    };
    facts.facts.set('cr-1', {
      ...factsOf('cr-1', [INTO_BLOCKED('cr-1', 1000), p]),
      records: [record],
    });
    const projected = facts.facts.get('cr-1');
    if (projected?.view.state.park == null) throw new Error('no fixture park');
    projected.view.state.park.recordIds = [record.id];
    facts.turns.set('rec-planner', ['I read the plan.', 'Calling submit now.']);
    await capturing.onParked(p);
    await capturing.settled();
    expect(model.requests.at(0)?.state['last_turns']).toBe(
      'I read the plan.\n---\nCalling submit now.',
    );

    const second = park('cr-2', 1100, 'cr-cr-2:41');
    facts.facts.set('cr-2', {
      ...factsOf('cr-2', [INTO_BLOCKED('cr-2', 1000), second]),
      records: [{ ...record, id: 'rec-planner-2' }],
    });
    facts.lastTurns = () => Promise.reject(new Error('traces down'));
    expect(await capturing.onParked(second)).toEqual({ triaged: true, eventId: 'cr-cr-2:41' });
    await capturing.settled();
    expect(model.requests.at(1)?.state['last_turns']).toBeUndefined();
  });

  it('fails soft: a read that throws triages nothing and throws nothing', async () => {
    facts.of = () => Promise.reject(new Error('database down'));
    const p = park('cr-1', 1100, 'cr-cr-1:41');
    expect(await triage.onParked(p)).toEqual({ triaged: false, why: 'failed' });
  });

  it('the backstop triages each blocked CR whose current park has no row, and only those', async () => {
    // cr-1: parked, never asked. cr-2: asked already. cr-3: a person's wait. cr-4: gone.
    const p1 = park('cr-1', 1100, 'cr-cr-1:41');
    const p2 = park('cr-2', 1100, 'cr-cr-2:12');
    const p3 = park('cr-3', 1100, 'cr-cr-3:5', { blockKind: 'human' });
    facts.facts.set('cr-1', factsOf('cr-1', [INTO_BLOCKED('cr-1', 1000), p1]));
    facts.facts.set('cr-2', factsOf('cr-2', [INTO_BLOCKED('cr-2', 1000), p2]));
    facts.facts.set('cr-3', factsOf('cr-3', [INTO_BLOCKED('cr-3', 1000), p3]));
    await triage.onParked(p2);
    await triage.settled();
    bumps.length = 0;
    facts.blockedIds = ['cr-1', 'cr-2', 'cr-3'];

    expect(await triage.backstop()).toBe(1);
    await triage.settled();
    expect(
      [...log.rows.values()].map((r) => r.subject.key).toSorted((a, b) => a.localeCompare(b)),
    ).toEqual(['cr-cr-1:41', 'cr-cr-2:12']);
    expect(model.requests).toHaveLength(2);
    expect(bumps).toEqual([{ crId: 'cr-1', reason: 'decision.park_triaged' }]);
  });

  it('the backstop fails soft when the blocked list cannot be read', async () => {
    facts.blocked = () => Promise.reject(new Error('database down'));
    expect(await triage.backstop()).toBe(0);
  });
});
