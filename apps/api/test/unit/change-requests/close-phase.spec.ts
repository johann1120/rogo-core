// catch-environment-and-skipped-gate-gaps 0.2 — the closer's original contract.
// Phase 3 deliberately changes which developer results may close; finalizing a
// phase must still leave its status transition to the workflow interpreter.

import type { SubmittedStep } from '@rogo/api-schemas';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CATALOG_AGENT_IDS } from '../../../src/agent-execution/core/assignments/global-default-policy.js';
import type { AgentConfig, AgentContext } from '../../../src/agent-execution/core/domain/agent.js';
import {
  registerPhaseService,
  resetPhaseService,
} from '../../../src/change-requests/core/ports/PhaseService.port.js';
import {
  registerPriorOutputReader,
  resetPriorOutputReader,
} from '../../../src/change-requests/core/ports/PriorOutputReader.port.js';
import { closePhaseHandler } from '../../../src/change-requests/infrastructure/agents/system/close-phase.js';
import { getLogger } from '../../../src/logger.js';
import { FakePriorOutputReader } from '../../../src/shared/core/ports/__fakes__/FakePriorOutputReader.js';
import {
  type ActivityRecordRow,
  createInMemoryStore,
} from '../../../src/shared/core/ports/__fakes__/store.js';
import { storeRuns } from '../../_helpers/store-runs.js';

const config: AgentConfig = {
  id: CATALOG_AGENT_IDS.system,
  name: 'system',
  type: 'system',
  mode: null,
  harness: 'none',
  effort: null,
  model: null,
  modelEntryId: null,
  fallbackEntryIds: [],
  maxTurns: null,
  maxBudgetUsd: null,
  taskBudgetTokens: null,
  permissionMode: null,
  authMode: null,
  contextWindow: null,
  parameters: {},
};

function context(withPhase = true): AgentContext {
  return {
    correlationId: 'corr-close-phase',
    activityType: 'phase_closer',
    activityRecordId: 'rec-1',
    changeRequestId: 'cr-1',
    changeRequestNumber: 1,
    changeRequestTitle: 'Close a phase',
    changeRequestSlug: 'close-a-phase',
    changeRequestBranch: 'feature/cr-1-close-a-phase',
    repositoryId: 'repo-1',
    repositoryName: 'sample-repo',
    worktreePath: '/fake/worktree',
    crDocsDir: '/fake/worktree/_rogo/change-requests/CR-1-close-a-phase',
    activityRole: 'closer',
    activityOutputShape: 'system_result',
    structuredContract: null,
    stepKey: 'phase-1--default-phase-0--phase_closer/cycle-1',
    priorOutputs: {},
    stepParameters: {},
    decisionMemory: [],
    documents: null,
    files: { requirements: null, design: null, plan: null, phasePlan: null },
    reviewComments: [],
    history: '',
    phase: withPhase
      ? {
          phaseId: 'phase-1',
          phaseNumber: 1,
          totalPhases: 1,
          description: 'Implement the change',
          files: [],
          steps: [],
        }
      : null,
    areas: null,
    agentConfig: config,
  };
}

function developerRecord(
  output: Record<string, unknown> | null,
  over: Partial<ActivityRecordRow> = {},
): ActivityRecordRow {
  const at = new Date('2026-10-22T10:00:00Z');
  return {
    id: 'developer-1',
    changeRequestId: 'cr-1',
    phaseId: 'phase-1',
    activityType: 'developer',
    agentId: null,
    status: 'success',
    attemptNumber: 1,
    maxAttempts: 3,
    inputData: null,
    outputData: output,
    errorMessage: null,
    correlationId: null,
    startedAt: at,
    completedAt: at,
    createdAt: at,
    updatedAt: at,
    ...over,
  };
}
function submission(steps: SubmittedStep[]): Record<string, unknown> {
  return { shape: 'structured', contractId: 'developer@1', payload: { steps } };
}

describe('closePhaseHandler — characterization', () => {
  const store = createInMemoryStore();
  const phases = storeRuns({ memory: store, rows: 'any' }).phases;
  const prior = new FakePriorOutputReader(store);

  beforeEach(() => {
    store.implementationPhases.clear();
    store.activityRecords.clear();
    store.supersededPhases.clear();
    prior.clear();
    store.activityRecords.set(
      'developer-1',
      developerRecord(submission([{ step: 'S1', status: 'done' }])),
    );
    registerPriorOutputReader(prior);
    store.implementationPhases.set('phase-1', {
      id: 'phase-1',
      changeRequestId: 'cr-1',
      phaseNumber: 1,
      phaseName: 'Implementation',
      status: 'in_progress',
      description: 'Implement the change',
      commitSha: null,
    });
    registerPhaseService(phases);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetPhaseService();
    resetPriorOutputReader();
  });

  it('fails outside a phase without reading or changing a phase', async () => {
    const find = vi.spyOn(phases, 'findById');
    const transition = vi.spyOn(phases, 'updateStatus');

    expect(await closePhaseHandler(context(false))).toEqual({
      status: 'failed',
      outputData: null,
      artifacts: [],
      errorMessage: 'phase_closer ran outside a phase workflow (no phase context)',
    });
    expect(find).not.toHaveBeenCalled();
    expect(transition).not.toHaveBeenCalled();
  });

  it('succeeds without a commit, warns and leaves phase status to the interpreter', async () => {
    const warn = vi.spyOn(getLogger(), 'warn');
    const transition = vi.spyOn(phases, 'updateStatus');

    expect(await closePhaseHandler(context())).toEqual({
      status: 'success',
      outputData: {
        shape: 'system_result',
        summary: 'phase 1 closed (no commit)',
        commitSha: null,
        phaseNumber: 1,
      },
      artifacts: [],
    });
    // The phase id comes from the frame the handler opens (run-logging 0.3), not the line.
    expect(warn).toHaveBeenCalledExactlyOnceWith({ phaseNumber: 1 }, 'phase_closer.no_commit');
    expect(transition).not.toHaveBeenCalled();
    expect((await phases.findById('phase-1'))?.status).toBe('in_progress');
  });

  it('succeeds with the recorded commit and leaves phase status to the interpreter', async () => {
    await phases.recordCommit('phase-1', 'abc123', 'Implement the change');
    const warn = vi.spyOn(getLogger(), 'warn');
    const transition = vi.spyOn(phases, 'updateStatus');

    expect(await closePhaseHandler(context())).toEqual({
      status: 'success',
      outputData: {
        shape: 'system_result',
        summary: 'phase 1 closed (abc123)',
        commitSha: 'abc123',
        phaseNumber: 1,
      },
      artifacts: [],
    });
    expect(warn).not.toHaveBeenCalled();
    expect(transition).not.toHaveBeenCalled();
    expect((await phases.findById('phase-1'))?.status).toBe('in_progress');
  });

  it('parks blocked final steps with their notes and never changes phase status', async () => {
    const blocked = [
      { step: 'S2', status: 'blocked' as const, note: 'The requirement cannot be met.' },
    ];
    store.activityRecords.set(
      'developer-1',
      developerRecord(submission([{ step: 'S1', status: 'done' }, ...blocked])),
    );
    const transition = vi.spyOn(phases, 'updateStatus');
    const result = await closePhaseHandler(context());
    expect(result.status).toBe('blocked');
    expect(result.outputData).toMatchObject({
      shape: 'system_result',
      blockedSteps: blocked,
      statusesReadable: true,
    });
    expect(result.errorMessage).toContain('steps blocked: S2');
    expect(result.errorMessage).toContain('The requirement cannot be met.');
    expect(transition).not.toHaveBeenCalled();
  });

  it.each([
    null,
    {},
    { shape: 'file_changes', steps: [{ step: 'S1', status: 'done' }] },
    { shape: 'structured', contractId: 'developer@1', payload: {} },
    { shape: 'structured', contractId: 'other@1', payload: { steps: [] } },
    { shape: 'structured', contractId: 'developer@1', payload: { steps: 'done' } },
    {
      shape: 'structured',
      contractId: 'developer@1',
      payload: { steps: [{ step: 'S1', status: 'started' }] },
    },
    submission([
      { step: 'S1', status: 'done' },
      { step: 'S1', status: 'done' },
    ]),
    submission([{ step: 'S1', status: 'blocked' }]),
    submission([{ step: 'S1', status: 'blocked', note: '  ' }]),
  ])('parks unreadable durable statuses: %j', async (output) => {
    store.activityRecords.set('developer-1', developerRecord(output));
    expect(await closePhaseHandler(context())).toMatchObject({
      status: 'blocked',
      errorMessage: 'step statuses unreadable',
      outputData: { shape: 'system_result', blockedSteps: [], statusesReadable: false },
    });
  });

  it('parks when no developer submission exists for this phase', async () => {
    store.activityRecords.clear();
    store.activityRecords.set(
      'other-phase',
      developerRecord(submission([]), { phaseId: 'phase-2' }),
    );
    expect(await closePhaseHandler(context())).toMatchObject({
      status: 'blocked',
      outputData: { statusesReadable: false, blockedSteps: [] },
    });
  });

  it('accepts an explicit empty final list without using display plan statuses', async () => {
    store.activityRecords.set('developer-1', developerRecord(submission([])));
    const ctx = context();
    if (ctx.phase === null) throw new Error('fixture');
    ctx.phase.steps = [
      {
        id: 'S1',
        title: 'Display only',
        does: ['Do it'],
        files: [],
        doneMeans: ['Done'],
        after: [],
        status: 'blocked',
      },
    ];
    expect((await closePhaseHandler(ctx)).status).toBe('success');
  });

  it('uses the latest successful same-phase result, ignoring a newer failed run', async () => {
    store.activityRecords.set(
      'latest',
      developerRecord(submission([{ step: 'S1', status: 'blocked', note: 'Still blocked' }]), {
        id: 'latest',
        completedAt: new Date('2026-10-22T11:00:00Z'),
      }),
    );
    store.activityRecords.set(
      'failed',
      developerRecord(submission([]), {
        id: 'failed',
        status: 'failed',
        completedAt: new Date('2026-10-22T12:00:00Z'),
      }),
    );
    expect(await closePhaseHandler(context())).toMatchObject({
      status: 'blocked',
      outputData: {
        statusesReadable: true,
        blockedSteps: [{ step: 'S1', status: 'blocked', note: 'Still blocked' }],
      },
    });
  });

  it('does not fall back to an older readable success when the latest has no output', async () => {
    store.activityRecords.set(
      'latest',
      developerRecord(null, { id: 'latest', completedAt: new Date('2026-10-22T11:00:00Z') }),
    );
    expect(await closePhaseHandler(context())).toMatchObject({
      status: 'blocked',
      outputData: { statusesReadable: false },
    });
  });

  // run-logging 7.5: one outcome ("step statuses unreadable"), but the line names which of the
  // causes it was — with the zod issues for a schema failure and the error for a thrown read.
  it.each([
    ['no_developer_output', null],
    ['wrong_contract', { shape: 'structured', contractId: 'other@1', payload: { steps: [] } }],
    ['payload_not_object', { shape: 'structured', contractId: 'developer@1', payload: 'steps' }],
    [
      'schema_invalid',
      {
        shape: 'structured',
        contractId: 'developer@1',
        payload: { steps: [{ step: 'S1', status: 'started' }] },
      },
    ],
    [
      'step_duplicate_or_empty',
      submission([
        { step: 'S1', status: 'done' },
        { step: 'S1', status: 'done' },
      ]),
    ],
    ['step_duplicate_or_empty', submission([{ step: ' ', status: 'done' }])],
    ['blocked_without_note', submission([{ step: 'S1', status: 'blocked', note: '  ' }])],
  ])('names the cause of unreadable statuses: %s', async (why, output) => {
    store.activityRecords.set('developer-1', developerRecord(output));
    const warn = vi.spyOn(getLogger(), 'warn');
    expect(await closePhaseHandler(context())).toMatchObject({
      status: 'blocked',
      errorMessage: 'step statuses unreadable',
    });
    const line = warn.mock.calls.find((call) => call[1] === 'phase_closer.statuses_unreadable');
    expect(line?.[0]).toMatchObject({ why, detail: expect.any(String) });
    if (why === 'schema_invalid')
      expect((line?.[0] as { zodIssues?: unknown[] }).zodIssues?.length).toBeGreaterThan(0);
  });

  it('names a thrown read as store_failed, with its error', async () => {
    const failure = new Error('database unavailable');
    vi.spyOn(prior, 'latestOutputsPerPhase').mockRejectedValue(failure);
    const warn = vi.spyOn(getLogger(), 'warn');
    await closePhaseHandler(context());
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ why: 'store_failed', err: failure }),
      'phase_closer.statuses_unreadable',
    );
  });

  it('parks when the durable reader fails', async () => {
    vi.spyOn(prior, 'latestOutputsPerPhase').mockRejectedValue(new Error('database unavailable'));
    expect(await closePhaseHandler(context())).toMatchObject({
      status: 'blocked',
      outputData: { statusesReadable: false },
    });
  });
});
