// 04-join-any-session: the automatic Resume never acts on a person's step-in. Its adapter reads the
// running workflow's own word first, and a `stepped_in` run is not a park that waits for a Resume
// — only that person's carry-on ends it. Nothing is sent. A run still blocked on its park is
// resumed through the real adapter in test/integration/park-auto-resume.int.spec.ts.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { workflowIdFor } from '../../../src/change-requests/core/domain/workflow-id.js';
import {
  registerChangeRequestService,
  resetChangeRequestService,
} from '../../../src/change-requests/core/ports/ChangeRequestService.port.js';
import {
  registerCrStateReader,
  resetCrStateReader,
} from '../../../src/change-requests/core/ports/CrStateReader.port.js';
import { createCrState } from '../../../src/change-requests/core/state/index.js';
import { ActParkResumer } from '../../../src/change-requests/features/next-actions/park-subject.js';
import type { CrStatusQueryResult } from '../../../src/change-requests/infrastructure/temporal/workflows/signals-queries.js';
import { nextActionsService } from '../../../src/infrastructure/next-action-subjects.js';
import {
  registerNextActions,
  resetNextActions,
} from '../../../src/shared/core/next-actions/service.js';
import { FakeChangeRequestService } from '../../../src/shared/core/ports/__fakes__/FakeChangeRequestService.js';
import { FakeCrStateProjection } from '../../../src/shared/core/ports/__fakes__/FakeCrStateProjection.js';
import { FakeWorkflowEngine } from '../../../src/shared/core/ports/__fakes__/FakeWorkflowEngine.js';
import {
  createInMemoryStore,
  type InMemoryStore,
} from '../../../src/shared/core/ports/__fakes__/store.js';
import {
  registerWorkflowEngine,
  resetWorkflowEngine,
} from '../../../src/shared/core/ports/WorkflowEngine.port.js';
import { EVERYONE } from '../../_helpers/tool-call.js';

const sendControlSignal = vi.hoisted(() => vi.fn());
// The park's redo is not aimable here (no definition): its preview is refused, as `redoPreview`
// refuses a change request with none.
const redoPreview = vi.hoisted(() =>
  vi.fn(async () => {
    const { CrNotControllableError } = await import('../../../src/shared/core/domain/errors.js');
    throw new CrNotControllableError('cr-park-1', 'not-started');
  }),
);
vi.mock('../../../src/change-requests/features/control.js', () => ({
  sendControlSignal,
  redoPreview,
  grantGateBudget: vi.fn(),
  redoFromStep: vi.fn(),
}));

const CR = 'cr-park-1';
let store: InMemoryStore;

function live(fields: Partial<CrStatusQueryResult>): void {
  const answer: CrStatusQueryResult = {
    status: 'blocked',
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
  const state = createCrState({ crId: CR });
  state.steps['cr/design'] = {
    stepIndex: 2,
    kind: 'activity',
    activityType: 'solution_architect',
    statusOnEntry: 'design',
    status: 'running',
    cycle: 1,
  };
  state.position = {
    ...state.position,
    crStepKey: 'cr/design',
    crStepIndex: 2,
    activityType: 'solution_architect',
    cycle: 1,
  };
  state.park = {
    id: 'park-step-in',
    kind: 'stepped_in',
    cause: { kind: 'person', code: 'step_in' },
    reasonRef: null,
    stepKey: 'cr/design',
    cycle: 1,
    since: new Date(0).toISOString(),
    allowedInputs: ['carry_on'],
    sourceRef: { kind: 'step_in', id: answer.steppedIn?.stepInId ?? 'si-1' },
  };
  store.crProjections.set(CR, {
    state,
    generation: 0,
    seq: 0,
    updatedAt: new Date(0).toISOString(),
  });
}

beforeEach(() => {
  store = createInMemoryStore();
  registerWorkflowEngine(new FakeWorkflowEngine(store));
  registerCrStateReader(new FakeCrStateProjection(store));
  registerChangeRequestService(new FakeChangeRequestService(store));
  registerNextActions(nextActionsService());
  sendControlSignal.mockReset();
  sendControlSignal.mockResolvedValue({ workflowId: workflowIdFor(CR), signal: 'resume' });
});
afterEach(() => {
  resetNextActions();
  resetWorkflowEngine();
  resetCrStateReader();
  resetChangeRequestService();
});

describe('ActParkResumer', () => {
  it('refuses a stepped-in run: it waits for a person’s carry-on, not a Resume', async () => {
    live({ status: 'stepped_in', steppedIn: { stepInId: 'si-1' } });
    await expect(new ActParkResumer().resume(CR, 'system:decisions', EVERYONE)).resolves.toEqual({
      sent: false,
      refused: 'the park does not offer Resume',
    });
    expect(sendControlSignal).not.toHaveBeenCalled();
  });
});
