// The `park_resume` row and the model's classification of an unknown error
// (_plans/dispatcher-keeps-work-moving.md 3.4, 3.6), over the real park triage chain on the fakes:
// a park triaged by `ParkTriage` (its answer stored on the decision log), then read by `unblock_cr`.
//
//   - The park_resume row stays off while `resolveMode` is not `act` (ROGO_DECIDE_ACT, a threshold
//     for the answering model): nothing is sent, the answer is only shown.
//   - Switched on, it acts through `considerParkResume` — one implementation — as
//     `system:decisions`, recorded on the decision before it is sent, and on unblock's history.
//   - A model's class (park triage's `error_class`) names the table's row, and never acts alone:
//     a suggestion, sent only once a person approves it.

import { pino } from 'pino';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DECISIONS_ACTOR } from '../../../../src/change-requests/core/decide/act/park-resume.js';
import { FakeParkResumer } from '../../../../src/change-requests/core/decide/act/ports/__fakes__/FakeParkResumer.js';
import {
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
import { DEFAULT_UNBLOCK_CONFIG } from '../../../../src/change-requests/core/unblock/config.js';
import { UnblockService } from '../../../../src/change-requests/core/unblock/UnblockService.js';
import { FakeActionHistory } from '../../../../src/dispatch/core/ports/__fakes__/FakeActionHistory.js';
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
import { materializeCrFixture } from '../../../_helpers/projected-cr-fixture.js';
import { TestDecisionActions, TestRedoRequests } from '../../../_helpers/store-records.js';
import { FakeUnblockActs, failure, park, stuck } from './_helpers.js';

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
const DEFINITION = { cr: buildDefaultDefinition('cr'), phase: buildDefaultDefinition('phase') };
const OFF: DecideSettings = {
  timeoutMs: 1000,
  maxInFlight: 8,
  act: [],
  captureContent: false,
  random: () => 0,
};
const ON: DecideSettings = { ...OFF, act: ['park_triage'] };
const CR_ID = 'cr-1';
const EVENT_ID = 'cr-cr-1:41';

function row(
  eventType: WorkflowEventType,
  at: number,
  eventData: Record<string, unknown>,
  eventId?: string,
): EventLogRow {
  return {
    id: `row-${String(at)}`,
    ...(eventId !== undefined && { eventId }),
    eventType,
    changeRequestId: CR_ID,
    correlationId: 'corr-1',
    occurredAt: new Date(at),
    entityType: 'change_request',
    entityId: CR_ID,
    eventData,
    createdAt: new Date(at),
  };
}

const PARK = row(
  'cr.blocked',
  1100,
  {
    stepIndex: 6,
    activityType: 'release_planner',
    blockKind: 'error',
    reason: 'release_planner failed: the run ended with no submit',
  },
  EVENT_ID,
);

function parkFacts(): ParkFacts {
  const events = [
    row('cr.state.changed', 1000, { fromStatus: 'planning', toStatus: 'blocked' }),
    PARK,
  ];
  const fixture = {
    changeRequest: { id: CR_ID, status: 'blocked', title: 'Pay by card', requirements: 'Card.' },
    scope: { clientId: 'client-1', customerId: 'customer-1', repositoryId: 'repo-1' },
    events,
    records: [],
    definition: DEFINITION,
    phases: [],
  };
  return {
    ...fixture,
    view: materializeCrFixture({
      crId: CR_ID,
      status: 'blocked',
      definition: DEFINITION,
      events,
      records: [],
      phases: [],
    }).view,
  };
}

// Park triage's answer: Resume at `p`, Resume alone at `alone`, the provider error `errorClass`.
function answering(o: { p?: number; alone?: number; errorClass?: string } = {}) {
  const p = o.p ?? 0.95;
  return (req: DecisionModelRequest): Promise<DecisionModelReply> => {
    const answers: Record<string, Answer> = {};
    for (const q of req.questions) {
      if (q.id === 'next_action' && q.kind === 'choice') {
        const rest = q.options.filter((x) => x.key !== 'resume');
        answers[q.id] = {
          kind: 'choice',
          choice: 'resume',
          probabilities: Object.fromEntries([
            ['resume', p],
            ...rest.map((x) => [x.key, (1 - p) / rest.length]),
          ]),
          confidence: 0.9,
        };
      } else if (q.id === 'resume_alone_passes') {
        answers[q.id] = { kind: 'noul', pYes: o.alone ?? 0.9 };
      } else if (q.id === 'error_class' && q.kind === 'choice' && o.errorClass !== undefined) {
        const top = o.errorClass;
        const rest = q.options.filter((x) => x.key !== top);
        answers[q.id] = {
          kind: 'choice',
          choice: top,
          probabilities: Object.fromEntries([
            [top, 0.9],
            ...rest.map((x) => [x.key, 0.1 / rest.length]),
          ]),
          confidence: 0.8,
        };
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
      costUsd: 0,
    });
  };
}

describe('unblock_cr: the park_resume row and a model’s class', () => {
  let model: FakeDecisionModel;
  let log: FakeDecisionLog;
  let facts: FakeParkFacts;
  let decisionActions: TestDecisionActions;
  let resumer: FakeParkResumer;
  let acts: FakeUnblockActs;
  let history: FakeActionHistory;
  let service: UnblockService;

  // The facts `unblock_cr` reads for the parked change request: a step that ended with no submit,
  // a failure of no known class.
  const unknown = stuck({
    park: park({
      eventId: EVENT_ID,
      at: new Date(1100),
      stepIndex: 6,
      activityType: 'release_planner',
      reason: 'release_planner failed: the run ended with no submit',
    }),
    failure: failure({ kind: 'model', source: 'no_submit', detail: 'no_submit' }),
  });

  beforeEach(async () => {
    model = new FakeDecisionModel();
    log = new FakeDecisionLog();
    facts = new FakeParkFacts();
    decisionActions = new TestDecisionActions(log);
    resumer = new FakeParkResumer();
    acts = new FakeUnblockActs();
    history = new FakeActionHistory(() => new Date(10_000));
    const subscriptions = new FakeSubscriptionStore();
    await subscriptions.ensure(['claude_code', 'dsh']);
    const uses = new FakeModelUses([JEV]);
    await uses.set('decide.park_triage', { entryId: 'e-jev', fallbackEntryIds: [] }, 'test');
    registerDecisionModel(model);
    registerDecisionLog(log);
    registerModelUses(uses);
    registerParkFacts(facts);
    registerDecisionActions(decisionActions);
    registerParkResumer(resumer);
    registerSubscriptionStore(subscriptions);
    registerRedoRequests(new TestRedoRequests());
    registerCrChangeNotifier({ bump: () => Promise.resolve(1) });
    configureDecide(OFF);
    facts.facts.set(CR_ID, parkFacts());
    service = new UnblockService({
      facts: { of: () => Promise.resolve(unknown) },
      history,
      acts,
      resumer,
      parks: facts,
      redos: new TestRedoRequests(),
      decisionLog: log,
      logger,
      config: { ...DEFAULT_UNBLOCK_CONFIG, graceMs: 0, rows: { transient: true } },
      now: () => new Date(10_000),
    });
  });

  afterEach(() => {
    clearActThresholds();
    configureDecide(OFF);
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

  // The park triaged as the `rogo-decisions` consumer triages it, its answer stored.
  async function triaged(
    answer: (req: DecisionModelRequest) => Promise<DecisionModelReply> = answering(),
  ): Promise<void> {
    model.script(JEV_KEY, answer);
    const triage = new ParkTriage({ logger, captureContent: false });
    await triage.onParked(PARK);
    await triage.settled();
  }

  it('the park_resume row stays off while resolveMode is not act', async () => {
    await triaged();
    const read = await service.unblock({ changeRequestId: CR_ID, mode: 'read', by: 'person-1' });
    expect(read.row).not.toBe('park_resume');
    expect(read.classification?.model).toMatchObject({
      purpose: 'park_triage',
      model: JEV_KEY,
      answers: { next_action: 'resume' },
    });
    const acted = await service.unblock({
      changeRequestId: CR_ID,
      mode: 'act',
      by: 'system:dispatcher',
    });
    expect(acted.outcome).not.toBe('acted');
    expect(resumer.sent).toEqual([]);
    expect(decisionActions.actions.size).toBe(0);
  });

  it('switched on, it resumes through considerParkResume as system:decisions', async () => {
    await triaged();
    configureDecide(ON);
    setActThresholds('park_triage', { [JEV_KEY]: { next_action: 0.9, resume_alone_passes: 0.8 } });
    const out = await service.unblock({
      changeRequestId: CR_ID,
      mode: 'act',
      by: 'system:dispatcher',
    });
    expect(out.row).toBe('park_resume');
    expect(out.alone).toBe(true);
    expect(out.outcome).toBe('acted');
    expect(resumer.sent).toEqual([{ changeRequestId: CR_ID, by: DECISIONS_ACTOR }]);
    const [recorded] = await decisionActions.forChangeRequest(CR_ID);
    expect(recorded).toMatchObject({
      parkEventId: EVENT_ID,
      by: 'system:decisions',
      outcome: 'sent',
    });
    expect(history.entries[0]).toMatchObject({ action: 'park_resume', outcome: 'done' });
  });

  it('under its thresholds it stays off, switched on or not', async () => {
    await triaged(answering({ p: 0.6 }));
    configureDecide(ON);
    setActThresholds('park_triage', { [JEV_KEY]: { next_action: 0.9, resume_alone_passes: 0.8 } });
    const out = await service.unblock({
      changeRequestId: CR_ID,
      mode: 'act',
      by: 'system:dispatcher',
    });
    expect(out.row).not.toBe('park_resume');
    expect(resumer.sent).toEqual([]);
  });

  it("a model's class names the row and never acts alone; a person's approval sends it", async () => {
    await triaged(answering({ p: 0.4, errorClass: 'rate_limited' }));
    const alone = await service.unblock({
      changeRequestId: CR_ID,
      mode: 'act',
      by: 'system:dispatcher',
    });
    expect(alone.classification?.source).toBe('model');
    expect(alone.classification?.model?.class).toBe('transient');
    expect(alone.row).toBe('transient');
    // The transient row is switched on, but a model's class is a suggestion.
    expect(alone.alone).toBe(false);
    expect(alone.needsApproval).toBe(true);
    expect(alone.why).toContain('a model classification never acts alone');
    expect(alone.outcome).toBe('suggested');
    expect(acts.calls).toEqual([]);

    const approved = await service.unblock({
      changeRequestId: CR_ID,
      mode: 'act',
      by: 'person-1',
      approvedBy: 'person-1',
    });
    expect(approved.outcome).toBe('acted');
    expect(acts.calls).toEqual([
      {
        act: 'retry_step',
        changeRequestId: CR_ID,
        by: 'person-1',
        request: { failedRecordId: 'rec-1', feedback: null },
      },
    ]);
  });

  it('no answer, no class: escalate', async () => {
    await triaged(() => Promise.resolve({ ok: false, reason: 'failed', detail: '503' }));
    const out = await service.unblock({ changeRequestId: CR_ID, mode: 'read', by: 'person-1' });
    expect(out.action).toBe('escalate');
    expect(out.classification?.class).toBe('unknown');
  });
});
