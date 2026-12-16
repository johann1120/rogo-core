// `report_step` — the developer's running confirmation (Phase 3,
// `plan-phases-and-steps.md` Design §3), and the submit gate that makes it
// binding.
//
// The three properties that matter, in order of what they protect:
//   • the tool refuses what the plan does not allow (unknown id, out of
//     order, done-before-started, after submit) — as THROWN text, because a
//     thrown handler is what reaches the model as a correction;
//   • the submit gate refuses while a step of this phase is unreported, and
//     reads THIS RUN's draft rather than the file (invariant 7);
//   • the report reaches the file, the event and the revision bump, in that
//     order, so the page ticks.

import type { PlanFile, SubmitFileChangesInput } from '@rogo/api-schemas';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { SessionToolDefinition } from '../../../src/agent-execution/core/ports/session-tools.js';
import type { DeveloperGateContext } from '../../../src/change-requests/core/activities/developer/gate.js';
import { developerGateReason } from '../../../src/change-requests/core/activities/developer/gate.js';
import { developerContract } from '../../../src/change-requests/core/activities/developer/index.js';
import type { CrStepReportedData } from '../../../src/change-requests/core/domain/workflow.js';
import { getCrChangeNotifier } from '../../../src/change-requests/core/ports/CrChangeNotifier.port.js';
import { getPlanFileStore } from '../../../src/change-requests/core/ports/PlanFileStore.port.js';
import type { ContractToolsInput } from '../../../src/change-requests/core/structured-contract/index.js';
import { DraftState } from '../../../src/change-requests/core/structured-contract/index.js';
import { FakeArtifactPersister } from '../../../src/shared/core/ports/__fakes__/FakeArtifactPersister.js';
import { buildTestApp, resetAllPorts, type TestHarness } from '../../integration/_setup.js';

const CR_ID = '00000000-0000-4000-8000-000000000530';
const WORKTREE = '/fake/worktree';
const CR_DOCS = `${WORKTREE}/_rogo/change-requests/CR-530-cr-530`;
const PHASE_ROW = 'phase-row-1';

function plan(overrides: Partial<PlanFile> = {}): PlanFile {
  return {
    version: 1,
    cr: 'CR-530',
    summary: 'Two steps',
    status: 'in_progress',
    phases: [
      {
        id: 'P1',
        title: 'Phase one',
        status: 'in_progress',
        satisfies: ['R1'],
        files: ['src/a.ts', 'src/b.ts'],
        beyondCode: [],
        steps: [
          {
            id: 'S1',
            title: 'First',
            does: ['Do the first thing'],
            files: ['src/a.ts'],
            doneMeans: ['The first thing is true'],
            after: [],
            status: 'pending',
          },
          {
            id: 'S2',
            title: 'Second',
            does: ['Do the second thing'],
            files: ['src/b.ts'],
            doneMeans: ['The second thing is true'],
            after: [],
            status: 'pending',
          },
        ],
      },
    ],
    ...overrides,
  };
}

function toolsInput(harness: TestHarness): ContractToolsInput {
  return {
    worktreePath: WORKTREE,
    crDocsDir: CR_DOCS,
    activityRecordId: 'rec-1',
    changeRequestId: CR_ID,
    phaseId: PHASE_ROW,
    planPhaseId: 'P1',
    persister: new FakeArtifactPersister(harness.store),
    priorOutputs: {},
  };
}

// The tool as the model calls it: raw input in, handler's own refusal out.
function reportStepTool(input: ContractToolsInput): SessionToolDefinition {
  const config = developerContract.buildTools(input);
  const tool = config.sessionTools.tools.find((t) => t.name === 'report_step');
  if (!tool) throw new Error('report_step tool missing');
  return tool;
}

const CTX = {} as never;

async function call(
  tool: SessionToolDefinition,
  raw: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  return (await tool.handler(raw, CTX)) as Record<string, unknown>;
}

function steps(p: PlanFile | null): { id: string; status: string }[] {
  return (p?.phases[0]?.steps ?? []).map((s) => ({ id: s.id, status: s.status }));
}

function reported(harness: TestHarness): CrStepReportedData[] {
  return harness.store.publishedEvents
    .filter((e) => e.type === 'cr.step.reported')
    .map((e) => e.data as unknown as CrStepReportedData);
}

// The draft is mirrored onto the activity record on every report, so the
// record has to exist — the same precondition a real run has.
function seedRecord(harness: TestHarness): void {
  const now = new Date('2020-01-01');
  harness.store.activityRecords.set('rec-1', {
    id: 'rec-1',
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
    startedAt: now,
    completedAt: null,
    createdAt: now,
    updatedAt: now,
  });
}

function seedCr(harness: TestHarness): void {
  harness.store.changeRequests.set(CR_ID, {
    id: CR_ID,
    repositoryId: 'repo-1',
    crNumber: 530,
    slug: 'cr-530',
    title: 'steps',
    description: null,
    status: 'implementation',
    kind: null,
    targetBranch: 'develop',
    autoMerge: true,
    featureBranchName: 'feature/cr-530',
    worktreePath: WORKTREE,
    prUrl: null,
    createdBy: null,
    createdAt: new Date('2020-01-01'),
    updatedAt: new Date('2020-01-01'),
    revision: 0,
  });
}

describe('report_step — the tool', () => {
  let harness: TestHarness;
  beforeEach(async () => {
    harness = buildTestApp();
    seedCr(harness);
    seedRecord(harness);
    await getPlanFileStore().write(WORKTREE, CR_DOCS, plan(), CR_ID);
  });
  afterEach(() => {
    resetAllPorts();
  });

  it('starts a step, and the file says so', async () => {
    const tool = reportStepTool(toolsInput(harness));
    await call(tool, { step: 'S1', status: 'started' });

    const after = await getPlanFileStore().read(WORKTREE, CR_DOCS, CR_ID);
    expect(steps(after)).toEqual([
      { id: 'S1', status: 'in_progress' },
      { id: 'S2', status: 'pending' },
    ]);
    expect(after?.phases[0]?.steps[0]?.startedAt).toBeDefined();
  });

  it('refuses a step id the phase does not have, naming the ones it does', async () => {
    const tool = reportStepTool(toolsInput(harness));
    await expect(call(tool, { step: 'S9', status: 'started' })).rejects.toThrow(/S1, S2/);
  });

  it('refuses done on a step that was never started', async () => {
    const tool = reportStepTool(toolsInput(harness));
    await expect(call(tool, { step: 'S1', status: 'done' })).rejects.toThrow(/never started/);
  });

  it('refuses a step whose predecessor is neither done nor blocked', async () => {
    const tool = reportStepTool(toolsInput(harness));
    await expect(call(tool, { step: 'S2', status: 'started' })).rejects.toThrow(/comes after S1/);
  });

  it('lets a step start once its predecessor is blocked', async () => {
    const tool = reportStepTool(toolsInput(harness));
    await call(tool, { step: 'S1', status: 'started' });
    await call(tool, { step: 'S1', status: 'blocked', note: 'the API is not there' });
    await expect(call(tool, { step: 'S2', status: 'started' })).resolves.toMatchObject({
      step: 'S2',
    });
  });

  it('refuses blocked with no reason', async () => {
    const tool = reportStepTool(toolsInput(harness));
    await call(tool, { step: 'S1', status: 'started' });
    await expect(call(tool, { step: 'S1', status: 'blocked' })).rejects.toThrow(/needs its reason/);
  });

  it('refuses a report after the phase was submitted', async () => {
    const input = toolsInput(harness);
    const config = developerContract.buildTools(input);
    const tool = config.sessionTools.tools.find((t) => t.name === 'report_step');
    if (!tool) throw new Error('report_step tool missing');
    (config.state as DraftState<SubmitFileChangesInput>).recordSubmission({
      fileChanges: [],
      summary: ['x'],
    });
    await expect(call(tool, { step: 'S1', status: 'started' })).rejects.toThrow(
      /already submitted/,
    );
  });

  it('publishes cr.step.reported and bumps the revision', async () => {
    const tool = reportStepTool(toolsInput(harness));
    await call(tool, { step: 'S1', status: 'started' });

    expect(reported(harness)).toEqual([
      expect.objectContaining({
        phaseId: PHASE_ROW,
        planPhaseId: 'P1',
        stepId: 'S1',
        status: 'in_progress',
        activityRecordId: 'rec-1',
      }),
    ]);
    // The bump is what the join-ack compare and the 20 s poll see.
    expect(harness.store.changeRequests.get(CR_ID)?.revision).toBe(1);
    await expect(getCrChangeNotifier().bump(CR_ID, 'step.reported')).resolves.toBe(2);
  });

  it('says what is still outstanding, so the model knows when it can submit', async () => {
    const tool = reportStepTool(toolsInput(harness));
    await call(tool, { step: 'S1', status: 'started' });
    const result = await call(tool, { step: 'S1', status: 'done' });
    expect(result['remaining']).toEqual(['S2']);
  });

  // The note is display prose (pipeline-efficiency #1c). Its 300 cap used to
  // sit in the tool's registered input schema, so the MCP host refused an
  // overrun as a bare -32602 — 8 times on CR-3. Now it is cut where it is kept.
  it('cuts a long note at a sentence, marked, in the file, the event and the draft', async () => {
    const input = toolsInput(harness);
    const config = developerContract.buildTools(input);
    const tool = config.sessionTools.tools.find((t) => t.name === 'report_step');
    if (!tool) throw new Error('report_step tool missing');
    const first = `${'a'.repeat(200)}.`;
    const note = `${first} ${'b'.repeat(200)}. ${'c'.repeat(200)}.`;

    await call(tool, { step: 'S1', status: 'started' });
    await call(tool, { step: 'S1', status: 'blocked', note });

    const kept = `${first} […]`;
    const after = await getPlanFileStore().read(WORKTREE, CR_DOCS, CR_ID);
    expect(after?.phases[0]?.steps[0]?.note).toBe(kept);
    expect(reported(harness).at(-1)?.note).toBe(kept);
    const recorded = config.state.toolCalls().findLast((c) => c.tool === 'report_step');
    expect(recorded?.input['note']).toBe(kept);
  });

  it('keeps a note that fits exactly as it was written', async () => {
    const tool = reportStepTool(toolsInput(harness));
    const note = 'Used the existing helper instead of a new one.';
    await call(tool, { step: 'S1', status: 'started' });
    await call(tool, { step: 'S1', status: 'blocked', note });
    const after = await getPlanFileStore().read(WORKTREE, CR_DOCS, CR_ID);
    expect(after?.phases[0]?.steps[0]?.note).toBe(note);
  });

  it('advertises the note with no length cap the host would enforce', () => {
    const tool = reportStepTool(toolsInput(harness));
    const doc = z.toJSONSchema(z.object(tool.inputSchema), { io: 'input' }) as {
      properties: Record<string, { maxLength?: number; description?: string }>;
    };
    expect(doc.properties['note']?.maxLength).toBeUndefined();
    expect(doc.properties['note']?.description).toMatch(/300 characters/);
    // Ids and paths are data a later step reads, and keep their caps.
    expect(doc.properties['step']?.maxLength).toBe(20);
  });
});

// The same plan after a previous run worked it end to end.
function worked(): PlanFile {
  const p = plan();
  const phase = p.phases[0];
  if (!phase) throw new Error('fixture');
  return {
    ...p,
    phases: [{ ...phase, steps: phase.steps.map((s) => ({ ...s, status: 'done' as const })) }],
  };
}

describe('report_step — reset vs resume (invariant 7)', () => {
  let harness: TestHarness;
  beforeEach(() => {
    harness = buildTestApp();
    seedCr(harness);
    seedRecord(harness);
  });
  afterEach(() => {
    resetAllPorts();
  });

  it('a NEW run puts the phase back to pending and says so once per step', async () => {
    await getPlanFileStore().write(WORKTREE, CR_DOCS, worked(), CR_ID);
    const state = new DraftState<SubmitFileChangesInput>('developer@1');

    await developerContract.onRunStart?.(toolsInput(harness), state);

    const after = await getPlanFileStore().read(WORKTREE, CR_DOCS, CR_ID);
    expect(steps(after)).toEqual([
      { id: 'S1', status: 'pending' },
      { id: 'S2', status: 'pending' },
    ]);
    expect(reported(harness).map((e) => e.stepId)).toEqual(['S1', 'S2']);
  });

  it('a RETRY of the same run leaves the file exactly as it was', async () => {
    await getPlanFileStore().write(WORKTREE, CR_DOCS, worked(), CR_ID);
    const state = new DraftState<SubmitFileChangesInput>('developer@1');
    // What a hydrated draft carries: this run already reported.
    state.recordToolCall('report_step', { step: 'S1', status: 'done' });

    await developerContract.onRunStart?.(toolsInput(harness), state);

    const after = await getPlanFileStore().read(WORKTREE, CR_DOCS, CR_ID);
    expect(steps(after)).toEqual([
      { id: 'S1', status: 'done' },
      { id: 'S2', status: 'done' },
    ]);
    expect(reported(harness)).toEqual([]);
  });
});

const SUBMITTED = {
  summary: ['did the work'],
  fileChanges: [
    { filePath: 'src/a.ts', operation: 'modify' as const, isTest: false, summary: ['changed it'] },
  ],
};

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
    plannedStepIds: ['S1', 'S2'],
    draft: null,
    ...overrides,
  };
}

// A draft carrying exactly the `report_step` calls THIS run made.
function draftWith(calls: { step: string; status: string }[]): DraftState<SubmitFileChangesInput> {
  const state = new DraftState<SubmitFileChangesInput>('developer@1');
  for (const call of calls) state.recordToolCall('report_step', call);
  return state;
}

describe('the submit gate — steps_unreported', () => {
  it('does not count a `started` report as settled', () => {
    const ctx = gateCtx({
      draft: draftWith([
        { step: 'S1', status: 'done' },
        { step: 'S2', status: 'started' },
      ]),
    });
    expect(developerGateReason(SUBMITTED, ctx)).toMatch(/S1, S2/);
  });

  // The whole point of reading the DRAFT rather than the file: a previous
  // run's ticks are still in the file, and they are worth nothing here.
  it('ignores what a previous run reported — an empty draft satisfies nothing', () => {
    const ctx = gateCtx({ draft: draftWith([]) });
    expect(developerGateReason(SUBMITTED, ctx)).toMatch(/S1, S2/);
  });

  it('skips entirely when the phase has no planned steps', () => {
    const ctx = gateCtx({ plannedStepIds: [], draft: draftWith([]) });
    expect(developerGateReason(SUBMITTED, ctx)).toBeNull();
  });
});
