// The Dispatcher's pause and resume (_plans/functional-areas/functional-area-hierarchy.md 1.10):
// the control route's own signals behind the run's own word, so the Dispatcher never touches a
// park. The change request's row, the workflow's `getStatus` answer and its status log are the
// in-memory fakes; the signal itself (`sendControlSignal`) is mocked, so a spec reads what would
// have gone out, and as whom.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CrStatus } from '../../../src/change-requests/core/domain/workflow.js';
import { workflowIdFor } from '../../../src/change-requests/core/domain/workflow-id.js';
import {
  registerChangeRequestService,
  resetChangeRequestService,
} from '../../../src/change-requests/core/ports/ChangeRequestService.port.js';
import {
  registerCrEvidence,
  resetCrEvidence,
} from '../../../src/change-requests/core/ports/CrEvidence.port.js';
import {
  registerCrStateReader,
  resetCrStateReader,
} from '../../../src/change-requests/core/ports/CrStateReader.port.js';
import {
  ControlDispatcherControl,
  PAUSE_GATE_REASON,
} from '../../../src/change-requests/features/dispatcher-control.js';
import type { CrStatusQueryResult } from '../../../src/change-requests/infrastructure/temporal/workflows/signals-queries.js';
import { CrNotControllableError } from '../../../src/shared/core/domain/errors.js';
import type { ChangeRequest } from '../../../src/shared/core/domain/types.js';
import { FakeChangeRequestService } from '../../../src/shared/core/ports/__fakes__/FakeChangeRequestService.js';
import { FakeCrStateProjection } from '../../../src/shared/core/ports/__fakes__/FakeCrStateProjection.js';
import { FakeEventLogRepository } from '../../../src/shared/core/ports/__fakes__/FakeEventLogRepository.js';
import { FakeWorkflowEngine } from '../../../src/shared/core/ports/__fakes__/FakeWorkflowEngine.js';
import {
  createInMemoryStore,
  type InMemoryStore,
} from '../../../src/shared/core/ports/__fakes__/store.js';
import {
  registerEventLogRepository,
  resetEventLogRepository,
} from '../../../src/shared/core/ports/EventLogRepository.port.js';
import {
  registerWorkflowEngine,
  resetWorkflowEngine,
} from '../../../src/shared/core/ports/WorkflowEngine.port.js';
import { HttpError } from '../../../src/shared/features/_shared/httpErrors.js';
import { setProjectedControlFixture } from '../../_helpers/cr-state-controls.js';
import { TestCrEvidence } from '../../_helpers/store-facts.js';

const sendControlSignal = vi.hoisted(() => vi.fn());
vi.mock('../../../src/change-requests/features/control.js', () => ({ sendControlSignal }));

const CR = 'cr-dispatch-1';
const BY = 'system:dispatcher';
const GATE = { stepIndex: 3, phaseId: null, producer: 'solution_architect', activityRecordIds: [] };

let store: InMemoryStore;
let control: ControlDispatcherControl;
let clock = Date.parse('2026-10-10T08:00:00Z');

// What a case sets up: the change request's row (none when absent), the workflow's `getStatus`
// answer (no answer when absent) and its status writes, oldest first.
interface Given {
  readonly row?: CrStatus;
  readonly live?: Partial<CrStatusQueryResult>;
  readonly writes?: readonly (readonly [CrStatus, string])[];
}

function row(status: CrStatus): void {
  store.changeRequests.set(CR, { id: CR, status } as unknown as ChangeRequest);
  setProjectedControlFixture(store, CR, { status });
}

function live(fields: Partial<CrStatusQueryResult>): void {
  const answer: CrStatusQueryResult = {
    status: 'design',
    currentStepIndex: 2,
    currentActivityType: 'solution_architect',
    currentPhaseId: null,
    currentPhaseIndex: 0,
    totalPhases: 0,
    isPaused: false,
    resumeRequested: false,
    errorMessage: null,
    definitionHash: 'hash',
    rejectedSignals: [],
    parkedGate: null,
    ...fields,
  };
  setProjectedControlFixture(store, CR, {
    status: answer.status,
    isPaused: answer.isPaused,
    stepIndex: answer.parkedGate?.stepIndex ?? 2,
    ...(answer.steppedIn == null
      ? {}
      : {
          park: {
            kind: 'stepped_in' as const,
            sourceRef: { kind: 'step_in' as const, id: answer.steppedIn.stepInId },
          },
        }),
    ...(answer.status === 'blocked' ? { park: { kind: 'error' as const } } : {}),
    ...(answer.parkedGate === null ? {} : { park: { kind: 'gate_blocked' as const } }),
  });
}

// One status write as the state service appends it: `cr.state.changed`, with the reason the
// workflow's `transitionTo` gave. Each one a minute after the last.
function statusWrite(toStatus: CrStatus, reason: string): void {
  clock += 60_000;
  const at = new Date(clock);
  store.eventLog.push({
    id: `ev-${String(store.eventLog.length)}`,
    eventType: 'cr.state.changed',
    changeRequestId: CR,
    correlationId: 'corr',
    occurredAt: at,
    entityType: 'change_request',
    entityId: CR,
    eventData: { fromStatus: 'design', toStatus, reason },
    createdAt: at,
  });
}

function given(setup: Given): void {
  if (setup.row !== undefined) row(setup.row);
  if (setup.live !== undefined) live(setup.live);
  for (const [toStatus, reason] of setup.writes ?? []) statusWrite(toStatus, reason);
  const latestReason = setup.writes?.at(-1)?.[1];
  if (
    setup.live !== undefined &&
    latestReason?.startsWith('step ') === true &&
    latestReason.includes('blocked:')
  ) {
    setProjectedControlFixture(store, CR, {
      status: setup.live.status ?? setup.row,
      isPaused: setup.live.isPaused,
      park: { kind: 'error', reason: latestReason },
    });
  }
}

// Paused at its pause gate: the flag, the status, and the gate's own write.
const PAUSED_AT_GATE: Given = {
  row: 'paused',
  live: { status: 'paused', isPaused: true },
  writes: [
    ['design', 'step 2 started'],
    ['paused', PAUSE_GATE_REASON],
  ],
};

beforeEach(() => {
  store = createInMemoryStore();
  registerChangeRequestService(new FakeChangeRequestService(store));
  registerCrStateReader(new FakeCrStateProjection(store));
  registerCrEvidence(new TestCrEvidence(store));
  registerWorkflowEngine(new FakeWorkflowEngine(store));
  registerEventLogRepository(new FakeEventLogRepository(store));
  sendControlSignal.mockReset();
  sendControlSignal.mockResolvedValue({ workflowId: workflowIdFor(CR), signal: 'pause' });
  control = new ControlDispatcherControl();
});

afterEach(() => {
  resetCrStateReader();
  resetCrEvidence();
  resetChangeRequestService();
  resetWorkflowEngine();
  resetEventLogRepository();
});

describe('ControlDispatcherControl.pause', () => {
  it('sends the pause, as the actor it is given, to a running change request', async () => {
    given({ row: 'design', live: { status: 'design' } });

    await expect(control.pause(CR, BY)).resolves.toEqual({ sent: true });
    expect(sendControlSignal).toHaveBeenCalledWith(CR, 'pause', BY);
  });

  it('uses the checkpoint when the compatibility status disagrees', async () => {
    given({ row: 'design', live: { status: 'design' } });
    const cr = store.changeRequests.get(CR);
    if (cr === undefined) throw new Error('fixture missing');
    store.changeRequests.set(CR, { ...cr, status: 'completed' });
    await expect(control.pause(CR, BY)).resolves.toEqual({ sent: true });
    expect(sendControlSignal).toHaveBeenCalledWith(CR, 'pause', BY);
  });

  it.each<[string, Given, RegExp]>([
    ['no change request', {}, /no such change request/],
    ['a draft', { row: 'draft' }, /has not started/],
    ['a closed change request', { row: 'completed' }, /is completed/],
    [
      'a run already paused',
      { row: 'design', live: { status: 'design', isPaused: true } },
      /paused already/,
    ],
    [
      'a run still leaving its pause gate',
      { row: 'paused', live: { status: 'paused', isPaused: true } },
      /paused already/,
    ],
    ['a parked run', { row: 'blocked', live: { status: 'blocked' } }, /parked/],
    [
      'a run parked at a review gate',
      { row: 'design_review', live: { status: 'design_review', parkedGate: GATE } },
      /parked/,
    ],
    [
      'a run its workflow says is closed',
      { row: 'final_review', live: { status: 'failed' } },
      /is failed/,
    ],
  ])('refuses %s, sending nothing', async (_name, setup, refused) => {
    given(setup);

    await expect(control.pause(CR, BY)).resolves.toEqual({
      sent: false,
      refused: expect.stringMatching(refused),
    });
    expect(sendControlSignal).not.toHaveBeenCalled();
  });

  it("answers the control service's refusals as refusals, and rejects on any other failure", async () => {
    given({ row: 'design', live: { status: 'design' } });

    sendControlSignal.mockRejectedValueOnce(new CrNotControllableError(CR, 'workflow stuck'));
    await expect(control.pause(CR, BY)).resolves.toEqual({
      sent: false,
      refused: `CR ${CR} cannot be controlled: workflow stuck`,
    });

    sendControlSignal.mockRejectedValueOnce(new HttpError(404, 'NOT_FOUND', 'gone'));
    await expect(control.pause(CR, BY)).resolves.toEqual({ sent: false, refused: 'gone' });

    sendControlSignal.mockRejectedValueOnce(new Error('temporal down'));
    await expect(control.pause(CR, BY)).rejects.toThrow('temporal down');
  });
});

describe('ControlDispatcherControl.resume', () => {
  it('uses projected pause intent when historical events show no pause', async () => {
    given({
      row: 'paused',
      live: { status: 'paused', isPaused: true },
      writes: [['design', 'step 2 started']],
    });
    await expect(control.resume(CR, BY)).resolves.toEqual({ sent: true });
  });
  it('fails closed when its durable projection is unavailable', async () => {
    given({ row: 'design' });
    store.crProjections.delete(CR);
    await expect(control.resume(CR, BY)).rejects.toThrow('no durable state projection');
    expect(sendControlSignal).not.toHaveBeenCalled();
  });
  it('sends the resume, as the actor it is given, to a run waiting at its pause gate', async () => {
    given(PAUSED_AT_GATE);

    await expect(control.resume(CR, BY)).resolves.toEqual({ sent: true });
    expect(sendControlSignal).toHaveBeenCalledWith(CR, 'resume', BY);
  });

  it('resumes a pause that came after an earlier park was over', async () => {
    given({
      row: 'paused',
      live: { status: 'paused', isPaused: true },
      writes: [
        ['paused', 'step 2 blocked: tests failed'],
        ['design', 'resume from block'],
        ['paused', PAUSE_GATE_REASON],
      ],
    });

    await expect(control.resume(CR, BY)).resolves.toEqual({ sent: true });
  });

  it.each<[string, Given, RegExp]>([
    ['a draft', { row: 'draft' }, /has not started/],
    ['a closed change request', { row: 'cancelled' }, /is cancelled/],
    // A pause of a parked run writes nothing until its Resume: the status stays `blocked`.
    [
      'a parked run paused after it parked',
      { row: 'blocked', live: { status: 'blocked', isPaused: true } },
      /release its park/,
    ],
    [
      'a run parked at a review gate',
      { row: 'paused', live: { status: 'paused', isPaused: true, parkedGate: GATE } },
      /release its park/,
    ],
    // `statusOf` ranks a pause above a park: only the write's reason tells them apart.
    [
      'a run that parked while paused',
      {
        row: 'paused',
        live: { status: 'paused', isPaused: true },
        writes: [
          ['design', 'step 2 started'],
          ['paused', 'step 2 blocked: verification failed'],
        ],
      },
      /release its park/,
    ],
  ])('refuses %s, sending nothing', async (_name, setup, refused) => {
    given(setup);

    await expect(control.resume(CR, BY)).resolves.toEqual({
      sent: false,
      refused: expect.stringMatching(refused),
    });
    expect(sendControlSignal).not.toHaveBeenCalled();
  });

  // A person resumed it: the refusal says so, and the Dispatcher closes its record of the pause.
  it('refuses a run that is not paused, saying it is not paused, sending nothing', async () => {
    given({ row: 'design', live: { status: 'design' } });

    await expect(control.resume(CR, BY)).resolves.toEqual({
      sent: false,
      refused: expect.stringMatching(/not paused/),
      notPaused: true,
    });
    expect(sendControlSignal).not.toHaveBeenCalled();
  });

  it("answers the control service's refusal as a refusal", async () => {
    given(PAUSED_AT_GATE);
    sendControlSignal.mockRejectedValueOnce(new CrNotControllableError(CR, 'cancelled'));

    await expect(control.resume(CR, BY)).resolves.toEqual({
      sent: false,
      refused: `CR ${CR} cannot be controlled: cancelled`,
    });
  });
});

// 04-join-any-session: a person's step-in is no park the Dispatcher may touch — while it waits on
// the person, or while it is paused on top (the status then reads `paused`).
describe('ControlDispatcherControl on a stepped-in run', () => {
  const STEPPED_IN = { stepInId: 'si-1' };

  it('refuses to pause it, sending nothing', async () => {
    given({ row: 'stepped_in', live: { status: 'stepped_in', steppedIn: STEPPED_IN } });
    await expect(control.pause(CR, BY)).resolves.toEqual({
      sent: false,
      refused: 'the workflow is parked: its park waits for a person',
    });
    expect(sendControlSignal).not.toHaveBeenCalled();
  });

  it('refuses to resume it while paused on top of the step-in, sending nothing', async () => {
    given({
      row: 'paused',
      live: { status: 'paused', isPaused: true, steppedIn: STEPPED_IN },
      writes: [
        ['stepped_in', 'step 2 stepped in'],
        ['paused', PAUSE_GATE_REASON],
      ],
    });
    await expect(control.resume(CR, BY)).resolves.toEqual({
      sent: false,
      refused: 'the workflow is parked: a Resume would release its park',
    });
    expect(sendControlSignal).not.toHaveBeenCalled();
  });
});
