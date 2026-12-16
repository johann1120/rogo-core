import { materializeCrFixture } from '../../../_helpers/projected-cr-fixture.js';
// Park auto-resume (_plans/jev/jev-pilots-implementation.md 7.2, 7.4) on the fakes, through
// ParkTriage as the `rogo-decisions` consumer drives it: off by default — an answer that would pass
// every check records nothing, reads nothing and sends nothing; on (`park_triage` listed and
// thresholds set for the answering model) one Resume as `system:decisions`, recorded on the
// decision's row before it is sent; never for a fallback with no threshold of its own, a gate's
// park, a merge conflict, an answer under either threshold or a provider cooling down; once per
// park, never again on the same (level, phase, step); and stale — recorded, nothing sent — when the
// park is over by the time of the signal: a person's Resume, a redo, a pause, a later phase parked
// at the same index, or a restart between the record and the signal.

import { pino } from 'pino';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  considerParkResume,
  DECISIONS_ACTOR,
} from '../../../../src/change-requests/core/decide/act/park-resume.js';
import { FakeParkResumer } from '../../../../src/change-requests/core/decide/act/ports/__fakes__/FakeParkResumer.js';
import {
  type DecisionAction,
  registerDecisionActions,
  resetDecisionActions,
} from '../../../../src/change-requests/core/decide/act/ports/DecisionActions.port.js';
import {
  registerParkResumer,
  resetParkResumer,
} from '../../../../src/change-requests/core/decide/act/ports/ParkResumer.port.js';
import {
  configureDecide,
  type DecideSettings,
} from '../../../../src/change-requests/core/decide/decide.js';
import { ParkTriage } from '../../../../src/change-requests/core/decide/park-triage/ParkTriage.js';
import {
  parkToTriage,
  type TriagedPark,
} from '../../../../src/change-requests/core/decide/park-triage/state.js';
import { FakeDecisionLog } from '../../../../src/change-requests/core/decide/ports/__fakes__/FakeDecisionLog.js';
import {
  defaultAnswer,
  FakeDecisionModel,
} from '../../../../src/change-requests/core/decide/ports/__fakes__/FakeDecisionModel.js';
import { FakeParkFacts } from '../../../../src/change-requests/core/decide/ports/__fakes__/FakeParkFacts.js';
import {
  registerDecisionLog,
  resetDecisionLog,
} from '../../../../src/change-requests/core/decide/ports/DecisionLog.port.js';
import {
  type DecisionModelReply,
  type DecisionModelRequest,
  registerDecisionModel,
  resetDecisionModel,
} from '../../../../src/change-requests/core/decide/ports/DecisionModel.port.js';
import {
  type ParkFacts,
  registerParkFacts,
  resetParkFacts,
} from '../../../../src/change-requests/core/decide/ports/ParkFacts.port.js';
import type { Answer } from '../../../../src/change-requests/core/decide/types.js';
import { BASE_CONFLICT_REASON } from '../../../../src/change-requests/core/domain/base-conflict.js';
import type { WorkflowEventType } from '../../../../src/change-requests/core/domain/workflow.js';
import { buildDefaultDefinition } from '../../../../src/change-requests/core/pipeline/CodeWorkflowDefinitionService.js';
import {
  registerCrChangeNotifier,
  resetCrChangeNotifier,
} from '../../../../src/change-requests/core/ports/CrChangeNotifier.port.js';
import {
  registerRedoRequests,
  resetRedoRequests,
} from '../../../../src/change-requests/core/ports/RedoRequests.port.js';
import {
  registerModelUses,
  resetModelUses,
} from '../../../../src/models/core/ports/ModelUses.port.js';
import {
  registerSubscriptionStore,
  resetSubscriptionStore,
} from '../../../../src/models/core/ports/SubscriptionStore.port.js';
import type { EventLogRow } from '../../../../src/shared/core/domain/event-log.js';
import { FakeModelUses } from '../../../../src/shared/core/ports/__fakes__/FakeModelUses.js';
import { fakeEntry } from '../../../../src/shared/core/ports/__fakes__/FakeProviderRegistry.js';
import { FakeSubscriptionStore } from '../../../../src/shared/core/ports/__fakes__/FakeSubscriptionStore.js';
import { clearActThresholds, setActThresholds } from '../../../_helpers/act-switches.js';
import { TestDecisionActions, TestRedoRequests } from '../../../_helpers/store-records.js';

const logger = pino({ level: 'silent' });
const JEV = fakeEntry({
  id: 'e-jev',
  providerId: 'typesafe',
  servedName: 'jev-1.13.0',
  label: 'Jev 1.13',
  family: 'jev',
  contextWindow: 64_000,
});
const JEV_KEY = 'typesafe/jev-1.13.0';
const BACKUP = fakeEntry({
  id: 'e-backup',
  providerId: 'local',
  servedName: 'system-one-local',
  label: 'Local System One',
  family: 'jev',
  contextWindow: 64_000,
});
const BACKUP_KEY = 'local/system-one-local';
const DEFINITION = { cr: buildDefaultDefinition('cr'), phase: buildDefaultDefinition('phase') };
const PHASE_A = 'phase-row-1';
const PHASE_B = 'phase-row-2';
const THRESHOLDS = { next_action: 0.9, resume_alone_passes: 0.8 };

const SETTINGS: DecideSettings = {
  timeoutMs: 1000,
  maxInFlight: 8,
  act: [],
  captureContent: false,
  random: () => 0,
};
const ON: DecideSettings = { ...SETTINGS, act: ['park_triage'] };

let n = 0;
function row(
  crId: string,
  eventType: WorkflowEventType,
  at: number,
  eventData: Record<string, unknown>,
  o: { eventId?: string; entityId?: string } = {},
): EventLogRow {
  n += 1;
  return {
    id: `row-${String(n)}`,
    ...(o.eventId !== undefined && { eventId: o.eventId }),
    eventType,
    changeRequestId: crId,
    correlationId: 'corr-1',
    occurredAt: new Date(at),
    entityType: o.entityId === undefined ? 'change_request' : 'implementation_phase',
    entityId: o.entityId ?? crId,
    eventData,
    createdAt: new Date(at),
  };
}

const INTO_BLOCKED = (crId: string, at: number): EventLogRow =>
  row(crId, 'cr.state.changed', at, { fromStatus: 'planning', toStatus: 'blocked' });
const OUT_OF_BLOCKED = (crId: string, at: number): EventLogRow =>
  row(crId, 'cr.state.changed', at, {
    fromStatus: 'blocked',
    toStatus: 'planning',
    reason: 'resume from block',
  });

// release_planner's own step failed at the CR's step 5: an error park.
function crPark(crId: string, at: number, eventId: string, o: Record<string, unknown> = {}) {
  return row(
    crId,
    'cr.blocked',
    at,
    {
      stepIndex: 6,
      activityType: 'release_planner',
      blockKind: 'error',
      reason: 'release_planner failed: 429 Too Many Requests from the provider',
      ...o,
    },
    { eventId },
  );
}

// The developer's own step failed in a phase: an error park at the phase's step 1.
function phasePark(crId: string, at: number, eventId: string, phaseId: string) {
  return row(
    crId,
    'cr.blocked',
    at,
    {
      stepIndex: 1,
      activityType: 'developer',
      blockKind: 'error',
      reason: 'developer failed: 503 from the provider',
    },
    { eventId, entityId: phaseId },
  );
}

function factsOf(crId: string, events: EventLogRow[], status = 'blocked'): ParkFacts {
  const fixture = {
    changeRequest: { id: crId, status, title: 'Pay by card', requirements: 'Card.' },
    scope: { clientId: 'client-1', customerId: 'customer-1', repositoryId: 'repo-1' },
    events,
    records: [],
    definition: DEFINITION,
    phases: [
      { id: PHASE_A, number: 1, name: 'Card API', description: null },
      { id: PHASE_B, number: 2, name: 'Card page', description: null },
    ],
  };
  return {
    ...fixture,
    view: materializeCrFixture({
      crId: fixture.changeRequest.id,
      status: fixture.changeRequest.status,
      definition: fixture.definition,
      events: fixture.events,
      records: fixture.records,
      phases: fixture.phases.map((phase) => ({ ...phase, status: 'in_progress' })),
    }).view,
  };
}

// The model's answer: `next_action` with `p` on `top` (the rest spread), Resume alone at `alone`.
function answering(
  o: { top?: string; p?: number; alone?: number } = {},
): (req: DecisionModelRequest) => Promise<DecisionModelReply> {
  const top = o.top ?? 'resume';
  const p = o.p ?? 0.95;
  return (req: DecisionModelRequest) => {
    const answers: Record<string, Answer> = {};
    for (const q of req.questions) {
      if (q.id === 'next_action' && q.kind === 'choice') {
        const rest = q.options.filter((x) => x.key !== top);
        answers[q.id] = {
          kind: 'choice',
          choice: top,
          probabilities: Object.fromEntries([
            [top, p],
            ...rest.map((x) => [x.key, (1 - p) / rest.length]),
          ]),
          confidence: 0.9,
        };
      } else if (q.id === 'resume_alone_passes') {
        answers[q.id] = { kind: 'noul', pYes: o.alone ?? 0.9 };
      } else {
        answers[q.id] = defaultAnswer(q);
      }
    }
    return Promise.resolve({
      ok: true,
      modelVersion: req.model.servedName,
      answers,
      inputTokens: 300,
      outputTokens: 0,
      costUsd: 0.000_012_6,
    });
  };
}

function switchOn(): void {
  configureDecide(ON);
  setActThresholds('park_triage', { [JEV_KEY]: THRESHOLDS });
}

describe('park auto-resume', () => {
  let model: FakeDecisionModel;
  let log: FakeDecisionLog;
  let facts: FakeParkFacts;
  let actions: TestDecisionActions;
  let resumer: FakeParkResumer;
  let subscriptions: FakeSubscriptionStore;
  let redos: TestRedoRequests;
  let uses: FakeModelUses;
  let triage: ParkTriage;
  let subscriptionReads: number;

  beforeEach(async () => {
    model = new FakeDecisionModel();
    log = new FakeDecisionLog();
    facts = new FakeParkFacts();
    actions = new TestDecisionActions(log);
    resumer = new FakeParkResumer();
    subscriptions = new FakeSubscriptionStore();
    await subscriptions.ensure(['claude_code', 'dsh']);
    subscriptionReads = 0;
    const list = subscriptions.list.bind(subscriptions);
    subscriptions.list = () => {
      subscriptionReads += 1;
      return list();
    };
    redos = new TestRedoRequests();
    uses = new FakeModelUses([JEV, BACKUP]);
    await uses.set('decide.park_triage', { entryId: 'e-jev', fallbackEntryIds: [] }, 'test');
    registerDecisionModel(model);
    registerDecisionLog(log);
    registerModelUses(uses);
    registerParkFacts(facts);
    registerDecisionActions(actions);
    registerParkResumer(resumer);
    registerSubscriptionStore(subscriptions);
    registerRedoRequests(redos);
    registerCrChangeNotifier({ bump: () => Promise.resolve(1) });
    configureDecide(SETTINGS);
    triage = new ParkTriage({ logger, captureContent: false });
  });

  afterEach(() => {
    clearActThresholds();
    configureDecide(SETTINGS);
    resetDecisionModel();
    resetDecisionLog();
    resetModelUses();
    resetParkFacts();
    resetDecisionActions();
    resetParkResumer();
    resetSubscriptionStore();
    resetRedoRequests();
    resetCrChangeNotifier();
  });

  // A CR at an error park, announced to the triage.
  async function parked(crId = 'cr-1', eventId = `cr-${crId}:41`): Promise<EventLogRow> {
    const p = crPark(crId, 1100, eventId);
    facts.facts.set(crId, factsOf(crId, [INTO_BLOCKED(crId, 1000), p]));
    await triage.onParked(p);
    await triage.settled();
    return p;
  }

  // An acting answer about a park, `between` run right after its record: the action's detail.
  async function staleWhen(
    between: (action: DecisionAction) => void | Promise<void>,
  ): Promise<string> {
    model.script(JEV_KEY, answering());
    actions.afterRecord = async (action) => {
      await between(action);
    };
    await parked();
    expect(resumer.sent).toEqual([]);
    const [action] = await actions.forChangeRequest('cr-1');
    expect(action?.outcome).toBe('stale');
    return action?.detail ?? '';
  }

  const decisionOf = (eventId: string): string => {
    const found = [...log.rows.values()].find((r) => r.subject.key === eventId);
    if (found === undefined) throw new Error(`no decision for ${eventId}`);
    return found.id;
  };

  describe('off by default', () => {
    it('an answer that would pass every check records nothing, reads nothing, sends nothing', async () => {
      model.script(JEV_KEY, answering());
      await parked();
      expect([...log.rows.values()].map((r) => r.outcome)).toEqual(['ok']);
      expect(actions.actions.size).toBe(0);
      expect(resumer.sent).toEqual([]);
      expect(subscriptionReads).toBe(0);
    });

    it('listed with no threshold, or a threshold not listed, is still off', async () => {
      configureDecide(ON);
      model.script(JEV_KEY, answering());
      await parked('cr-1');
      configureDecide(SETTINGS);
      setActThresholds('park_triage', { [JEV_KEY]: THRESHOLDS });
      model.script(JEV_KEY, answering());
      await parked('cr-2');
      expect(actions.actions.size).toBe(0);
      expect(resumer.sent).toEqual([]);
      expect(subscriptionReads).toBe(0);
    });
  });

  describe('on', () => {
    beforeEach(() => {
      switchOn();
    });

    it('sends one Resume as system:decisions, recorded on the decision before it is sent', async () => {
      model.script(JEV_KEY, answering());
      const seen: { recorded: boolean; sent: number }[] = [];
      actions.afterRecord = () => {
        seen.push({ recorded: true, sent: resumer.sent.length });
        return Promise.resolve();
      };
      await parked();

      expect(seen).toEqual([{ recorded: true, sent: 0 }]);
      expect(resumer.sent).toEqual([{ changeRequestId: 'cr-1', by: DECISIONS_ACTOR }]);
      expect(DECISIONS_ACTOR).toBe('system:decisions');
      expect(await actions.forChangeRequest('cr-1')).toEqual([
        {
          decisionId: decisionOf('cr-cr-1:41'),
          purpose: 'park_triage',
          changeRequestId: 'cr-1',
          kind: 'resume',
          parkEventId: 'cr-cr-1:41',
          level: 'cr',
          phaseId: null,
          stepIndex: 6,
          by: 'system:decisions',
          recordedAt: expect.any(Date) as Date,
          outcome: 'sent',
          detail: null,
          settledAt: expect.any(Date) as Date,
        },
      ]);
    });

    it('one number for both questions acts the same', async () => {
      clearActThresholds();
      setActThresholds('park_triage', { [JEV_KEY]: 0.85 });
      model.script(JEV_KEY, answering({ p: 0.9, alone: 0.86 }));
      await parked();
      expect(resumer.sent).toHaveLength(1);
    });

    it('never on a fallback’s answer with no threshold of its own', async () => {
      await uses.set(
        'decide.park_triage',
        { entryId: 'e-jev', fallbackEntryIds: ['e-backup'] },
        'test',
      );
      model.script(JEV_KEY, { ok: false, reason: 'failed', detail: '503' });
      model.script(BACKUP_KEY, answering());
      await parked();
      const [decision] = [...log.rows.values()];
      expect(decision?.model).toBe(BACKUP_KEY);
      expect(actions.actions.size).toBe(0);
      expect(resumer.sent).toEqual([]);
      expect(subscriptionReads).toBe(0);
    });

    it('acts on a fallback’s answer once it has a threshold of its own', async () => {
      setActThresholds('park_triage', { [BACKUP_KEY]: THRESHOLDS });
      await uses.set(
        'decide.park_triage',
        { entryId: 'e-jev', fallbackEntryIds: ['e-backup'] },
        'test',
      );
      model.script(JEV_KEY, { ok: false, reason: 'failed', detail: '503' });
      model.script(BACKUP_KEY, answering());
      await parked();
      expect(resumer.sent).toHaveLength(1);
    });

    it('never with a threshold for one of the two questions only', async () => {
      clearActThresholds();
      setActThresholds('park_triage', { [JEV_KEY]: { next_action: 0.9 } });
      model.script(JEV_KEY, answering({ p: 0.99, alone: 0.99 }));
      await parked('cr-1');
      clearActThresholds();
      setActThresholds('park_triage', { [JEV_KEY]: { resume_alone_passes: 0.8 } });
      model.script(JEV_KEY, answering({ p: 0.99, alone: 0.99 }));
      await parked('cr-2');
      expect(actions.actions.size).toBe(0);
      expect(resumer.sent).toEqual([]);
    });

    it('never when Resume is not the top option, even above a low threshold', async () => {
      clearActThresholds();
      setActThresholds('park_triage', {
        [JEV_KEY]: { next_action: 0.4, resume_alone_passes: 0.5 },
      });
      model.script(JEV_KEY, async (req) => {
        const base = await answering()(req);
        if (!base.ok) return base;
        const next = req.questions.find((q) => q.id === 'next_action');
        const keys = next?.kind === 'choice' ? next.options.map((o) => o.key) : [];
        const rest = keys.filter((k) => k !== 'resume' && k !== 'redo:3');
        return {
          ...base,
          answers: {
            ...base.answers,
            next_action: {
              kind: 'choice',
              choice: 'redo:3',
              probabilities: Object.fromEntries([
                ['redo:3', 0.5],
                ['resume', 0.45],
                ...rest.map((k) => [k, 0.05 / rest.length]),
              ]),
              confidence: 0.4,
            },
          },
        };
      });
      await parked();
      expect(actions.actions.size).toBe(0);
      expect(resumer.sent).toEqual([]);
    });

    it('not under either threshold, nor when Resume is not the top option', async () => {
      model.script(JEV_KEY, answering({ p: 0.89 }));
      await parked('cr-1');
      model.script(JEV_KEY, answering({ alone: 0.79 }));
      await parked('cr-2');
      model.script(JEV_KEY, answering({ top: 'redo:3', p: 0.95 }));
      await parked('cr-3');
      expect(actions.actions.size).toBe(0);
      expect(resumer.sent).toEqual([]);
    });

    it('never on a gate’s park', async () => {
      model.script(JEV_KEY, answering());
      const p = crPark('cr-1', 1100, 'cr-cr-1:41', {
        stepIndex: 3,
        activityType: null,
        gate: { phaseId: null, producer: 'solution_architect' },
        reason: 'design_review_l1 failed: 429 from the provider',
      });
      facts.facts.set('cr-1', factsOf('cr-1', [INTO_BLOCKED('cr-1', 1000), p]));
      await triage.onParked(p);
      await triage.settled();
      expect(log.rows.size).toBe(1);
      expect(resumer.sent).toEqual([]);
    });

    it('never on a merge-conflict park: never triaged, and refused on its own too', async () => {
      model.script(JEV_KEY, answering());
      const reason = `${BASE_CONFLICT_REASON}main in 2 files: a.ts, b.ts`;
      const p = crPark('cr-1', 1100, 'cr-cr-1:41', { stepIndex: 9, activityType: null, reason });
      facts.facts.set('cr-1', factsOf('cr-1', [INTO_BLOCKED('cr-1', 1000), p]));
      await triage.onParked(p);
      await triage.settled();
      expect(log.rows.size).toBe(0);
      expect(resumer.sent).toEqual([]);

      // Handed an acting answer about such a park anyway, it refuses before reading anything.
      const conflict: TriagedPark = {
        park: {
          eventId: 'cr-cr-1:41',
          at: new Date(1100),
          blockKind: 'error',
          reason,
          stepIndex: 9,
          activityType: null,
          phaseId: null,
          gate: null,
          ranOutOfCycles: false,
        },
        level: 'cr',
        phase: null,
        step: null,
        gatePark: false,
        actions: [],
        activityRecordId: null,
      };
      const outcome = await considerParkResume(
        {
          changeRequestId: 'cr-1',
          park: conflict,
          result: {
            status: 'answered',
            decisionId: 'd-1',
            model: JEV_KEY,
            modelVersion: 'jev-1.13.0',
            mode: 'act',
            answers: {
              next_action: {
                kind: 'choice',
                choice: 'resume',
                probabilities: { resume: 0.99, unknown: 0.01 },
                confidence: 0.98,
              },
              resume_alone_passes: { kind: 'noul', pYes: 0.99 },
            },
          },
        },
        { logger },
      );
      expect(outcome).toEqual({ resumed: false, why: 'merge_conflict' });
      expect(subscriptionReads).toBe(0);
      expect(actions.actions.size).toBe(0);
    });

    it('not while a provider cools down, read from the subscriptions; an expired one holds nothing', async () => {
      await subscriptions.setCooldown('dsh', {
        until: new Date(Date.now() + 60_000),
        reason: 'rate_limited',
      });
      model.script(JEV_KEY, answering());
      await parked('cr-1');
      expect(actions.actions.size).toBe(0);
      expect(resumer.sent).toEqual([]);
      // No delayed variant: once cool, that park is still a person's.
      await subscriptions.setCooldown('dsh', {
        until: new Date(Date.now() - 1),
        reason: 'rate_limited',
      });
      model.script(JEV_KEY, answering());
      await parked('cr-2');
      expect(resumer.sent).toEqual([{ changeRequestId: 'cr-2', by: DECISIONS_ACTOR }]);
    });

    it('not when the provider state cannot be read', async () => {
      subscriptions.list = () => Promise.reject(new Error('db down'));
      model.script(JEV_KEY, answering());
      await parked();
      expect(actions.actions.size).toBe(0);
      expect(resumer.sent).toEqual([]);
    });

    it('once per park, however often it is announced', async () => {
      model.script(JEV_KEY, answering());
      const p = await parked();
      await triage.onParked(p);
      await triage.settled();
      facts.blockedIds = ['cr-1'];
      const next = new ParkTriage({ logger, captureContent: false });
      await next.backstop();
      await next.settled();
      expect(resumer.sent).toHaveLength(1);
      expect(actions.actions.size).toBe(1);
    });

    it('never again on a second park on the same (level, phase, step); a later phase is its own', async () => {
      model.script(JEV_KEY, answering());
      const first = phasePark('cr-1', 1100, 'cr-cr-1:41', PHASE_A);
      facts.facts.set('cr-1', factsOf('cr-1', [INTO_BLOCKED('cr-1', 1000), first]));
      await triage.onParked(first);
      await triage.settled();
      expect(resumer.sent).toHaveLength(1);

      // Resumed, it parked again on the same step of the same phase.
      model.script(JEV_KEY, answering());
      const again = phasePark('cr-1', 3100, 'cr-cr-1:77', PHASE_A);
      const history = [INTO_BLOCKED('cr-1', 1000), first, OUT_OF_BLOCKED('cr-1', 2000)];
      facts.facts.set('cr-1', factsOf('cr-1', [...history, INTO_BLOCKED('cr-1', 3000), again]));
      await triage.onParked(again);
      await triage.settled();
      expect(resumer.sent).toHaveLength(1);
      expect(log.rows.size).toBe(2);
      expect(actions.actions.size).toBe(1);

      // The next phase parked at the same index: another step.
      model.script(JEV_KEY, answering());
      const later = phasePark('cr-1', 5100, 'cr-cr-1:99', PHASE_B);
      facts.facts.set(
        'cr-1',
        factsOf('cr-1', [
          ...history,
          INTO_BLOCKED('cr-1', 3000),
          again,
          OUT_OF_BLOCKED('cr-1', 4000),
          INTO_BLOCKED('cr-1', 5000),
          later,
        ]),
      );
      await triage.onParked(later);
      await triage.settled();
      expect(resumer.sent).toHaveLength(2);
      expect((await actions.forChangeRequest('cr-1')).map((a) => [a.phaseId, a.stepIndex])).toEqual(
        [
          [PHASE_A, 1],
          [PHASE_B, 1],
        ],
      );
    });

    describe('stale: the park is over by the time of the signal', () => {
      it('a later phase is parked at the same index', async () => {
        model.script(JEV_KEY, answering());
        const first = phasePark('cr-1', 1100, 'cr-cr-1:41', PHASE_A);
        facts.facts.set('cr-1', factsOf('cr-1', [INTO_BLOCKED('cr-1', 1000), first]));
        // A person resumed phase 1, and phase 2 parked on its own step 1 before the signal.
        actions.afterRecord = () => {
          facts.facts.set(
            'cr-1',
            factsOf('cr-1', [
              INTO_BLOCKED('cr-1', 1000),
              first,
              OUT_OF_BLOCKED('cr-1', 1200),
              INTO_BLOCKED('cr-1', 1300),
              phasePark('cr-1', 1400, 'cr-cr-1:52', PHASE_B),
            ]),
          );
          return Promise.resolve();
        };
        await triage.onParked(first);
        await triage.settled();
        expect(resumer.sent).toEqual([]);
        expect((await actions.forChangeRequest('cr-1'))[0]).toMatchObject({
          phaseId: PHASE_A,
          stepIndex: 1,
          outcome: 'stale',
          detail: 'the change request is parked on another park',
        });
      });

      it('the park cannot be re-read', async () => {
        const detail = await staleWhen(() => {
          facts.of = () => Promise.reject(new Error('db down'));
        });
        expect(detail).toBe('the park could not be re-read: db down');
      });
    });

    it('a restart between the record and the signal: never retried, the park stays a person’s', async () => {
      model.script(JEV_KEY, answering());
      const p = crPark('cr-1', 1100, 'cr-cr-1:41');
      facts.facts.set('cr-1', factsOf('cr-1', [INTO_BLOCKED('cr-1', 1000), p]));
      // The first process records its action and stops before the re-check and the signal.
      actions.afterRecord = () =>
        new Promise<void>(() => {
          // The process is gone.
        });
      const before = new ParkTriage({ logger, captureContent: false });
      await before.onParked(p);
      await expect.poll(() => actions.actions.size).toBe(1);
      expect(resumer.sent).toEqual([]);

      // The next process: the park announced again, and the backstop.
      actions.afterRecord = null;
      facts.blockedIds = ['cr-1'];
      const after = new ParkTriage({ logger, captureContent: false });
      await after.onParked(p);
      await after.backstop();
      await after.settled();

      expect(resumer.sent).toEqual([]);
      const [action] = await actions.forChangeRequest('cr-1');
      expect(action?.outcome).toBeNull();

      // And handed the answer directly, it finds the record and does nothing.
      const found = parkToTriage(factsOf('cr-1', [INTO_BLOCKED('cr-1', 1000), p]), 'cr-cr-1:41');
      if ('skip' in found) throw new Error(found.skip);
      const decision = [...log.rows.values()][0];
      expect(
        await considerParkResume(
          {
            changeRequestId: 'cr-1',
            park: found,
            result: {
              status: 'answered',
              decisionId: decision?.id ?? '',
              model: JEV_KEY,
              modelVersion: 'jev-1.13.0',
              mode: 'act',
              answers: decision?.answers ?? {},
            },
          },
          { logger },
        ),
      ).toEqual({ resumed: false, why: 'acted_already' });
      expect(resumer.sent).toEqual([]);
    });

    it('a signal that fails is recorded failed; a record that fails sends nothing', async () => {
      resumer.fail = new Error('temporal unreachable');
      model.script(JEV_KEY, answering());
      await parked('cr-1');
      expect((await actions.forChangeRequest('cr-1'))[0]).toMatchObject({
        outcome: 'failed',
        detail: 'temporal unreachable',
      });

      resumer.fail = null;
      actions.record = () => Promise.reject(new Error('db down'));
      model.script(JEV_KEY, answering());
      await parked('cr-2');
      expect(resumer.sent).toEqual([]);
    });
  });
});
