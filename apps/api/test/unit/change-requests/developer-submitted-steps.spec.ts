// Every step's final status in `submit_file_changes` (pipeline-efficiency #17).
//
// CR-3 spent 39 `report_step` calls — 29 of them requests that did nothing
// else — telling the submit gate where each step ended. The submission now
// carries it (`steps`), and `report_step` is live progress only. What this
// spec holds:
//   • the gate requires final statuses in the submission; live reports never
//     substitute for a missing final entry;
//   • the submission's `steps` get the refusals a live report gets (unknown
//     id, blocked without a reason) and none of the order ones;
//   • a step settled only in the submission reaches the file and the event
//     through the writer `report_step` uses, once, and a step already reported
//     is not written again;
//   • a retry that finds the submission keeps the file's state rather than
//     resetting it.

import type { PlanFile, SubmitFileChangesInput } from '@rogo/api-schemas';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  SessionToolContext,
  SessionToolDefinition,
} from '../../../src/agent-execution/core/ports/session-tools.js';
import type { DeveloperGateContext } from '../../../src/change-requests/core/activities/developer/gate.js';
import { developerGateReason } from '../../../src/change-requests/core/activities/developer/gate.js';
import { developerContract } from '../../../src/change-requests/core/activities/developer/index.js';
import type { CrStepReportedData } from '../../../src/change-requests/core/domain/workflow.js';
import { getPlanFileStore } from '../../../src/change-requests/core/ports/PlanFileStore.port.js';
import type { ContractToolsInput } from '../../../src/change-requests/core/structured-contract/index.js';
import {
  composeContractSession,
  DraftState,
} from '../../../src/change-requests/core/structured-contract/index.js';
import { FakeArtifactPersister } from '../../../src/shared/core/ports/__fakes__/FakeArtifactPersister.js';
import { buildTestApp, resetAllPorts, type TestHarness } from '../../integration/_setup.js';

const CR_ID = '00000000-0000-4000-8000-000000000531';
const WORKTREE = '/fake/worktree';
const CR_DOCS = `${WORKTREE}/_rogo/change-requests/CR-531-cr-531`;
const PHASE_ROW = 'phase-row-1';
const RECORD = 'rec-1';

function step(id: string, title: string): PlanFile['phases'][number]['steps'][number] {
  return {
    id,
    title,
    does: [`Do ${title}`],
    files: [`src/${id.toLowerCase()}.ts`],
    doneMeans: [`${title} is true`],
    after: [],
    status: 'pending',
  };
}

function plan(): PlanFile {
  return {
    version: 1,
    cr: 'CR-531',
    summary: 'Three steps',
    status: 'in_progress',
    phases: [
      {
        id: 'P1',
        title: 'Phase one',
        status: 'in_progress',
        satisfies: ['R1'],
        files: ['src/s1.ts', 'src/s2.ts', 'src/s3.ts'],
        beyondCode: [],
        steps: [step('S1', 'first'), step('S2', 'second'), step('S3', 'third')],
      },
    ],
  };
}

function toolsInput(harness: TestHarness): ContractToolsInput {
  return {
    worktreePath: WORKTREE,
    crDocsDir: CR_DOCS,
    activityRecordId: RECORD,
    changeRequestId: CR_ID,
    phaseId: PHASE_ROW,
    planPhaseId: 'P1',
    persister: new FakeArtifactPersister(harness.store),
    priorOutputs: {},
  };
}

function seed(harness: TestHarness): void {
  const at = new Date('2020-01-01');
  harness.store.changeRequests.set(CR_ID, {
    id: CR_ID,
    repositoryId: 'repo-1',
    crNumber: 531,
    slug: 'cr-531',
    title: 'steps',
    description: null,
    status: 'implementation',
    kind: null,
    targetBranch: 'develop',
    autoMerge: true,
    featureBranchName: 'feature/cr-531',
    worktreePath: WORKTREE,
    prUrl: null,
    createdBy: null,
    createdAt: at,
    updatedAt: at,
    revision: 0,
  });
  harness.store.activityRecords.set(RECORD, {
    id: RECORD,
    changeRequestId: CR_ID,
    phaseId: PHASE_ROW,
    activityType: 'developer',
    agentId: null,
    status: 'running',
    attemptNumber: 1,
    maxAttempts: 3,
    inputData: null,
    outputData: null,
    errorMessage: null,
    correlationId: 'corr-1',
    deliveredSha: null,
    startedAt: at,
    completedAt: null,
    createdAt: at,
    updatedAt: at,
  });
}

const TOOL_CTX = {
  callId: 'call-1',
  emitEvent: () => {
    // The projection's `deliverable.submitted` — not what this spec is about.
  },
} as unknown as SessionToolContext;

function payload(steps?: SubmitFileChangesInput['steps']): SubmitFileChangesInput {
  return {
    summary: ['did the work'],
    fileChanges: [
      { filePath: 'src/s1.ts', operation: 'create', isTest: false, summary: ['added it'] },
    ],
    ...(steps !== undefined && { steps }),
  };
}

function gateCtx(overrides: Partial<DeveloperGateContext> = {}): DeveloperGateContext {
  return {
    listing: null,
    pathExists: () => true,
    areaIndex: {
      format: 'none',
      areas: [],
      definitions: [],
      hubs: [],
      warnings: [],
      errors: [],
      hierarchyErrors: [],
    },
    plannedStepIds: ['S1', 'S2', 'S3'],
    draft: new DraftState<SubmitFileChangesInput>('developer@1'),
    ...overrides,
  };
}

function reportedIn(calls: { step: string; status: string }[]): DraftState<SubmitFileChangesInput> {
  const state = new DraftState<SubmitFileChangesInput>('developer@1');
  for (const call of calls) state.recordToolCall('report_step', call);
  return state;
}

describe('the submit gate — final statuses in the durable submission', () => {
  it('accepts every step settled in the submission alone', () => {
    const steps = [
      { step: 'S1', status: 'done' as const },
      { step: 'S2', status: 'blocked' as const, note: 'the API is not there' },
      { step: 'S3', status: 'done' as const },
    ];
    expect(developerGateReason(payload(steps), gateCtx())).toBeNull();
  });

  it('refuses live reports without final submission steps', () => {
    const draft = reportedIn([
      { step: 'S1', status: 'done' },
      { step: 'S2', status: 'done' },
      { step: 'S3', status: 'blocked' },
    ]);
    expect(developerGateReason(payload(), gateCtx({ draft }))).toMatch(/S1, S2, S3/);
  });

  it('refuses final steps omitted even when reported live', () => {
    const draft = reportedIn([
      { step: 'S1', status: 'done' },
      { step: 'S2', status: 'started' },
    ]);
    const steps = [
      { step: 'S2', status: 'done' as const },
      { step: 'S3', status: 'done' as const },
    ];
    expect(developerGateReason(payload(steps), gateCtx({ draft }))).toMatch(/Step\(s\) S1/);
  });

  it('refuses a step settled by neither, naming it and where to put it', () => {
    const draft = reportedIn([{ step: 'S1', status: 'done' }]);
    const reason = developerGateReason(
      payload([{ step: 'S2', status: 'done' }]),
      gateCtx({ draft }),
    );
    expect(reason).toMatch(/Step\(s\) S1, S3 of this phase have not been reported/);
    expect(reason).toContain('steps');
  });

  it('requires complete final statuses before a draft is bound', () => {
    expect(developerGateReason(payload(), gateCtx({ draft: null }))).toMatch(/S1, S2, S3/);
    expect(
      developerGateReason(
        payload([
          { step: 'S1', status: 'done' },
          { step: 'S2', status: 'done' },
          { step: 'S3', status: 'done' },
        ]),
        gateCtx({ draft: null }),
      ),
    ).toBeNull();
  });

  it('refuses a step id the phase does not have, naming the ones it does', () => {
    const steps = [
      { step: 'S1', status: 'done' as const },
      { step: 's2', status: 'done' as const },
      { step: 'S3', status: 'done' as const },
    ];
    expect(developerGateReason(payload(steps), gateCtx())).toMatch(
      /steps names s2, which this phase does not have\. Its steps are S1, S2, S3/,
    );
  });

  it('refuses a step listed twice', () => {
    const steps = [
      { step: 'S1', status: 'done' as const },
      { step: 'S1', status: 'blocked' as const, note: 'x' },
      { step: 'S2', status: 'done' as const },
      { step: 'S3', status: 'done' as const },
    ];
    expect(developerGateReason(payload(steps), gateCtx())).toMatch(/lists S1 more than once/);
  });

  it('refuses a blocked step with no reason — the refusal report_step gives', () => {
    const steps = [
      { step: 'S1', status: 'done' as const },
      { step: 'S2', status: 'blocked' as const, note: '  ' },
      { step: 'S3', status: 'done' as const },
    ];
    expect(developerGateReason(payload(steps), gateCtx())).toMatch(/marks S2 blocked with no note/);
  });

  // Final statuses, not a running commentary: no `started` first, any order.
  it('applies no order rule to the submission', () => {
    const steps = [
      { step: 'S3', status: 'done' as const },
      { step: 'S1', status: 'done' as const },
      { step: 'S2', status: 'done' as const },
    ];
    expect(developerGateReason(payload(steps), gateCtx())).toBeNull();
  });

  it('holds nothing to steps where the phase has none', () => {
    const steps = [{ step: 'S9', status: 'blocked' as const }];
    expect(developerGateReason(payload(steps), gateCtx({ plannedStepIds: [] }))).toBeNull();
  });

  // The stored shape grew a field without a contract bump: a payload stored
  // before it still parses, and one carrying it round-trips.
  it('parses a stored payload with and without steps', () => {
    expect(developerContract.storedSchema?.safeParse(payload()).success).toBe(true);
    const parsed = developerContract.storedSchema?.safeParse(
      payload([{ step: 'S1', status: 'done' }]),
    );
    expect(parsed?.success).toBe(true);
    expect(parsed?.data?.steps).toEqual([{ step: 'S1', status: 'done' }]);
  });
});

async function fileSteps(): Promise<PlanFile['phases'][number]['steps']> {
  return (await getPlanFileStore().read(WORKTREE, CR_DOCS, CR_ID))?.phases[0]?.steps ?? [];
}

describe('submit_file_changes — the statuses reach the file', () => {
  let harness: TestHarness;
  beforeEach(async () => {
    harness = buildTestApp();
    seed(harness);
    await getPlanFileStore().write(WORKTREE, CR_DOCS, plan(), CR_ID);
  });
  afterEach(() => {
    resetAllPorts();
    vi.restoreAllMocks();
  });

  // The session as the engine composes it: normalise → gate → the tool.
  function compose(): {
    submit: SessionToolDefinition;
    reportStep: SessionToolDefinition;
    state: DraftState<SubmitFileChangesInput>;
  } {
    const input = toolsInput(harness);
    const ctx = gateCtx({ draft: null });
    const session = composeContractSession({
      contract: developerContract,
      activityRecordId: RECORD,
      worktreePath: WORKTREE,
      crDocsDir: CR_DOCS,
      changeRequestId: CR_ID,
      phaseId: PHASE_ROW,
      planPhaseId: 'P1',
      priorOutputs: {},
      gateContext: ctx,
      persister: input.persister,
      renderContext: {
        crNumber: 531,
        crSlug: 'cr-531',
        crTitle: 'steps',
        degraded: false,
        today: '2026-09-25',
      },
    });
    const tool = (name: string): SessionToolDefinition => {
      const found = session.sessionTools.tools.find((t) => t.name === name);
      if (!found) throw new Error(`${name} missing`);
      return found;
    };
    return {
      submit: tool('submit_file_changes'),
      reportStep: tool('report_step'),
      state: session.state as DraftState<SubmitFileChangesInput>,
    };
  }

  function events(): CrStepReportedData[] {
    return harness.store.publishedEvents
      .filter((e) => e.type === 'cr.step.reported')
      .map((e) => e.data as unknown as CrStepReportedData);
  }

  it('writes a step settled only in the submission as report_step would have', async () => {
    const { submit } = compose();
    const update = vi.spyOn(getPlanFileStore(), 'update');

    await submit.handler(
      payload([
        { step: 'S1', status: 'done' },
        { step: 'S2', status: 'blocked', note: 'the API is not there' },
        { step: 'S3', status: 'done' },
      ]),
      TOOL_CTX,
    );

    const steps = await fileSteps();
    expect(steps.map((s) => [s.id, s.status])).toEqual([
      ['S1', 'done'],
      ['S2', 'blocked'],
      ['S3', 'done'],
    ]);
    expect(steps[1]?.note).toBe('the API is not there');
    for (const step of steps) expect(step.doneAt).toBeDefined();
    // One write for the submission, one event per step — the page ticks.
    expect(update).toHaveBeenCalledTimes(1);
    expect(events().map((e) => [e.stepId, e.status])).toEqual([
      ['S1', 'done'],
      ['S2', 'blocked'],
      ['S3', 'done'],
    ]);
    expect(events()[1]?.note).toBe('the API is not there');
  });

  it('does not write again a step report_step already settled', async () => {
    const { submit, reportStep } = compose();
    await reportStep.handler({ step: 'S1', status: 'started' }, TOOL_CTX);
    await reportStep.handler({ step: 'S1', status: 'done' }, TOOL_CTX);
    const s1DoneAt = (await fileSteps())[0]?.doneAt;
    const before = events().length;

    await submit.handler(
      payload([
        { step: 'S1', status: 'done' },
        { step: 'S2', status: 'done' },
        { step: 'S3', status: 'done' },
      ]),
      TOOL_CTX,
    );

    // S1 once (by report_step), S2 and S3 once each (by the submission).
    expect(
      events()
        .slice(before)
        .map((e) => e.stepId),
    ).toEqual(['S2', 'S3']);
    const steps = await fileSteps();
    expect(steps.map((s) => s.status)).toEqual(['done', 'done', 'done']);
    expect(steps[0]?.doneAt).toBe(s1DoneAt);
    expect(steps[0]?.startedAt).toBeDefined();
  });

  it('refuses split statuses until the final payload includes the live-reported step', async () => {
    const { submit, reportStep } = compose();
    await reportStep.handler({ step: 'S1', status: 'started' }, TOOL_CTX);
    await reportStep.handler({ step: 'S1', status: 'done' }, TOOL_CTX);

    await expect(
      submit.handler(
        payload([
          { step: 'S2', status: 'done' },
          { step: 'S3', status: 'done' },
        ]),
        TOOL_CTX,
      ),
    ).rejects.toThrow(/Step\(s\) S1/);
    expect((await fileSteps()).map((s) => s.status)).toEqual(['done', 'pending', 'pending']);
    await expect(
      submit.handler(
        payload([
          { step: 'S1', status: 'done' },
          { step: 'S2', status: 'done' },
          { step: 'S3', status: 'done' },
        ]),
        TOOL_CTX,
      ),
    ).resolves.toEqual({ submitted: true });
    expect((await fileSteps()).map((s) => s.status)).toEqual(['done', 'done', 'done']);
  });

  it('writes nothing for a submission the gate refuses', async () => {
    const { submit } = compose();
    await expect(
      submit.handler(payload([{ step: 'S1', status: 'done' }]), TOOL_CTX),
    ).rejects.toThrow(/S2, S3/);
    expect((await fileSteps()).map((s) => s.status)).toEqual(['pending', 'pending', 'pending']);
    expect(events()).toEqual([]);
  });

  it('cuts a long note at a sentence in the stored submission, the file and the event', async () => {
    const { submit, state } = compose();
    const first = `${'a'.repeat(200)}.`;
    const note = `${first} ${'b'.repeat(200)}. ${'c'.repeat(200)}.`;

    await submit.handler(
      payload([
        { step: 'S1', status: 'blocked', note },
        { step: 'S2', status: 'done' },
        { step: 'S3', status: 'done' },
      ]),
      TOOL_CTX,
    );

    const kept = `${first} […]`;
    expect(state.submitted()?.steps?.[0]?.note).toBe(kept);
    expect((await fileSteps())[0]?.note).toBe(kept);
    expect(events()[0]?.note).toBe(kept);
  });

  it('never fails an accepted submission over the file write', async () => {
    const { submit, state } = compose();
    vi.spyOn(getPlanFileStore(), 'update').mockRejectedValue(new Error('disk full'));

    await expect(
      submit.handler(
        payload([
          { step: 'S1', status: 'done' },
          { step: 'S2', status: 'done' },
          { step: 'S3', status: 'done' },
        ]),
        TOOL_CTX,
      ),
    ).resolves.toEqual({ submitted: true });
    expect(state.submitted()).toBeDefined();
  });
});

describe('a retry that finds the submission (invariant 7)', () => {
  let harness: TestHarness;
  beforeEach(() => {
    harness = buildTestApp();
    seed(harness);
  });
  afterEach(() => {
    resetAllPorts();
  });

  it('keeps the file, and writes the submitted statuses the file is missing', async () => {
    // A run that submitted with no report_step call and died before the write:
    // S1 made it to the file, S2 and S3 did not.
    const worked = plan();
    const phase = worked.phases[0];
    if (!phase) throw new Error('fixture');
    const s1 = phase.steps[0];
    if (!s1) throw new Error('fixture');
    phase.steps[0] = { ...s1, status: 'done', doneAt: '2026-09-25T00:00:00.000Z' };
    await getPlanFileStore().write(WORKTREE, CR_DOCS, worked, CR_ID);

    const state = new DraftState<SubmitFileChangesInput>('developer@1');
    state.recordSubmission(
      payload([
        { step: 'S1', status: 'done' },
        { step: 'S2', status: 'done' },
        { step: 'S3', status: 'blocked', note: 'no fixture for it' },
      ]),
    );

    await developerContract.onRunStart?.(toolsInput(harness), state);

    const steps = (await getPlanFileStore().read(WORKTREE, CR_DOCS, CR_ID))?.phases[0]?.steps ?? [];
    expect(steps.map((s) => [s.id, s.status])).toEqual([
      ['S1', 'done'],
      ['S2', 'done'],
      ['S3', 'blocked'],
    ]);
    expect(steps[0]?.doneAt).toBe('2026-09-25T00:00:00.000Z');
    const published = harness.store.publishedEvents
      .filter((e) => e.type === 'cr.step.reported')
      .map((e) => (e.data as unknown as CrStepReportedData).stepId);
    expect(published).toEqual(['S2', 'S3']);
  });
});
