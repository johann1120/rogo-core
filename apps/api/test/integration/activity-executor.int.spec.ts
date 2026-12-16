// The production ActivityExecutor (`new ActivityExecutor(publisher)`, as wiring.ts builds it, its
// attempts through the CR store over a stub Prisma: `executorOver`) over the in-memory port fakes.
// Its attempts' Prisma calls — the activity record's create, upsert, update and reads — go to a stub backed by the harness store's `activityRecords`, so the record
// the executor writes is the one the fake ports (the artifact persister, the snapshot) read back.
// The FakeActivityExecutor the rest of the integration suite runs is not under test here.

import { Prisma, type PrismaClient } from '@prisma/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentResult } from '../../src/agent-execution/core/domain/agent.js';
import { getActivityAssignmentService } from '../../src/agent-execution/core/ports/ActivityAssignmentService.port.js';
import { getAgentFactory } from '../../src/agent-execution/core/ports/AgentFactory.port.js';
import { getAgentService } from '../../src/agent-execution/core/ports/AgentService.port.js';
import { activityStepId } from '../../src/change-requests/core/deliverables/layout.js';
import type {
  ExecuteActivityInput,
  GatherContextParams,
} from '../../src/change-requests/core/domain/inputs.js';
import type { ExecuteActivityResult } from '../../src/change-requests/core/ports/ActivityExecutor.port.js';
import { getArtifactPersister } from '../../src/change-requests/core/ports/ArtifactPersister.port.js';
import { registerContextGatherer } from '../../src/change-requests/core/ports/ContextGatherer.port.js';
import { getCrFolderExport } from '../../src/change-requests/core/ports/CrFolderExport.port.js';
import { getPhaseService } from '../../src/change-requests/core/ports/PhaseService.port.js';
import { getPriorOutputReader } from '../../src/change-requests/core/ports/PriorOutputReader.port.js';
import type { ActivityExecutor } from '../../src/change-requests/infrastructure/agents/execution/activity-executor.js';
import { correlationStore } from '../../src/logger.js';
import {
  ChangeRequestNotFoundError,
  NoAgentAssignedError,
  UnknownActivityError,
} from '../../src/shared/core/domain/errors.js';
import type { FakeAgentFactory } from '../../src/shared/core/ports/__fakes__/FakeAgentFactory.js';
import { FakeEventPublisher } from '../../src/shared/core/ports/__fakes__/FakeEventPublisher.js';
import type { FakeGitService } from '../../src/shared/core/ports/__fakes__/FakeGitService.js';
import type { FakePriorOutputReader } from '../../src/shared/core/ports/__fakes__/FakePriorOutputReader.js';
import {
  type ActivityRecordRow,
  fakeUuid,
  type InMemoryStore,
  worktreeKey,
} from '../../src/shared/core/ports/__fakes__/store.js';
import { getGitService } from '../../src/shared/core/ports/GitService.port.js';
import { createCrWithBranch } from '../_helpers/change-requests.js';
import { executorOver } from '../_helpers/executor-over.js';
import {
  buildTestApp,
  recordedBranch,
  resetAllPorts,
  TEST_IDS,
  type TestHarness,
} from './_setup.js';

type Where = Record<string, unknown>;

// `Prisma.DbNull` is how a JSON column is cleared; the row keeps a plain null.
function written(data: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(data).map(([key, value]) => [key, value === Prisma.DbNull ? null : value]),
  );
}

function matches(row: ActivityRecordRow, where: Where): boolean {
  return Object.entries(where).every(([key, wanted]) => {
    const value: unknown = new Map(Object.entries(row)).get(key);
    if (typeof wanted === 'object' && wanted !== null && 'in' in wanted) {
      return (wanted as { in: unknown[] }).in.includes(value);
    }
    return value === wanted;
  });
}

// The `activityRecord` delegate the executor calls, over the store's map.
function storePrisma(store: InMemoryStore): PrismaClient {
  const create = (data: Record<string, unknown>): ActivityRecordRow => {
    const now = new Date();
    const row = {
      maxAttempts: 3,
      outputData: null,
      errorMessage: null,
      deliveredSha: null,
      completedAt: null,
      createdAt: now,
      updatedAt: now,
      ...written(data),
    } as unknown as ActivityRecordRow;
    store.activityRecords.set(row.id, row);
    return row;
  };
  const update = (id: string, data: Record<string, unknown>): ActivityRecordRow => {
    const row = store.activityRecords.get(id);
    if (row === undefined) throw new Error(`activity record ${id} not found`);
    const next = { ...row, ...written(data), updatedAt: new Date() };
    store.activityRecords.set(id, next);
    return next;
  };
  return {
    activityRecord: {
      create: ({ data }: { data: Record<string, unknown> }) => Promise.resolve(create(data)),
      upsert: (args: {
        where: { id: string };
        create: Record<string, unknown>;
        update: Record<string, unknown>;
      }) =>
        Promise.resolve(
          store.activityRecords.has(args.where.id)
            ? update(args.where.id, args.update)
            : create(args.create),
        ),
      update: ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) =>
        Promise.resolve(update(where.id, data)),
      findUnique: ({ where }: { where: { id: string } }) =>
        Promise.resolve(store.activityRecords.get(where.id) ?? null),
      findMany: ({ where }: { where: Where }) =>
        Promise.resolve(
          [...store.activityRecords.values()]
            .filter((row) => matches(row, where))
            .toSorted((a, b) => (a.startedAt?.getTime() ?? 0) - (b.startedAt?.getTime() ?? 0)),
        ),
    },
  } as unknown as PrismaClient;
}

async function seedCr(): Promise<{ id: string; branch: string; correlationId: string }> {
  const cr = await createCrWithBranch(
    {
      repositoryId: TEST_IDS.repositoryId,
      title: 'Add health probe',
      requirements: '# Add /health\n\nReturn 200.\n',
    },
    'tester',
  );
  return { id: cr.id, branch: recordedBranch(cr), correlationId: `corr_${fakeUuid()}` };
}

describe('ActivityExecutor', () => {
  let harness: TestHarness;
  let executor: ActivityExecutor;
  const execute = (input: ExecuteActivityInput): Promise<ExecuteActivityResult> =>
    executor.execute(input);
  beforeEach(() => {
    harness = buildTestApp();
    executor = executorOver(new FakeEventPublisher(harness.store), storePrisma(harness.store));
  });
  afterEach(() => {
    vi.restoreAllMocks();
    resetAllPorts();
  });

  it('happy path: writes activityRecord + agentSession rows, returns success', async () => {
    const { id, correlationId } = await seedCr();

    const result = await execute({
      correlationId,
      activityType: 'solution_architect',
      changeRequestId: id,
    });

    expect(result.result.status).toBe('success');
    expect(result.result.outputData).toEqual({
      shape: 'auto_approved',
      summary: 'Null agent — review level inactive',
      reason: 'Null agent — review level inactive',
    });

    expect(harness.store.activityRecords.size).toBe(1);
    const [record] = [...harness.store.activityRecords.values()];
    expect(record).toBeDefined();
    if (!record) throw new Error('record missing');
    expect(record.status).toBe('success');
    expect(record.correlationId).toBe(correlationId);
    expect(record.inputData).toEqual({
      activityType: 'solution_architect',
      changeRequestId: id,
      phaseId: null,
      stepKey: `${activityStepId(record.id, 'solution_architect')}/cycle-1`,
      parameters: {},
      execution: {
        agentId: TEST_IDS.nullAgentId,
        mode: null,
        harness: 'none',
        model: null,
        effort: null,
        // The lineage that ran and the subscription link it ran on (subscription-fallback D9).
        family: null,
        link: 0,
      },
    });
    expect(record.activityType).toBe('solution_architect');

    expect(harness.store.agentSessions.size).toBe(1);
    const [session] = [...harness.store.agentSessions.values()];
    expect(session).toBeDefined();
    if (!session) throw new Error('session missing');
    expect(session.activityRecordId).toBe(record.id);
    expect(session.status).toBe('success');
    expect(session.tokensInput).toBe(0);
    expect(session.tokensOutput).toBe(0);
    expect(session.apiCostUsd).toBe(0);

    // cr-live-updates — the page hears "moved" once the row exists and again
    // once post-run has landed, and the row's revision counts both.
    const changed = harness.store.publishedEvents
      .filter((e) => e.type === 'cr.changed' && e.changeRequestId === id)
      .map((e) => e.data['reason']);
    expect(changed).toEqual(['activity.started', 'activity.completed']);
    expect(harness.store.changeRequests.get(id)?.revision).toBe(2);
  });

  // A phase step's id is the template's (`default-phase-2` in every phase), so
  // keyed by it alone phase 2's review opened onto phase 1's approved verdict
  // and resolved itself with it (CR-8, 2026-09-11). The phase number is part
  // of the key.
  it('keys a phase step folder by the phase, so phase 2 never reads phase 1', async () => {
    const { id, correlationId } = await seedCr();
    const phases = getPhaseService();
    const p1 = await phases.create({ changeRequestId: id, phaseNumber: 1, phaseName: 'server' });
    const p2 = await phases.create({ changeRequestId: id, phaseNumber: 2, phaseName: 'web' });

    for (const phase of [p1, p2]) {
      await execute({
        correlationId,
        activityType: 'solution_architect',
        changeRequestId: id,
        phaseId: phase.id,
        stepId: 'default-phase-2',
      });
    }

    const keys = [...harness.store.activityRecords.values()].map((r) => r.inputData?.['stepKey']);
    expect(keys).toEqual([
      'phase-1--default-phase-2--solution_architect/cycle-1',
      'phase-2--default-phase-2--solution_architect/cycle-1',
    ]);
  });

  it('refuses a phase step whose phase row is missing', async () => {
    const { id, correlationId } = await seedCr();
    await expect(
      execute({
        correlationId,
        activityType: 'solution_architect',
        changeRequestId: id,
        phaseId: fakeUuid(),
        stepId: 'default-phase-2',
      }),
    ).rejects.toThrow(/not found — cannot key its step folder/);
  });

  // The facts the WORKFLOW tells an activity — planning triage's
  // `designWasSkipped`, design's `revision`, review's `revisionId` — are the
  // ones it may never infer. They used to live only in this call's arguments,
  // so anything re-deriving the activity's context later could not see them:
  // opening an interactive session on planning_triage passed `{}` and its
  // contract refused ("Session failed to start"), while design and review
  // absorbed the gap silently as a null revision. Persist them on the record,
  // which is what outlives the call.
  it('persists the workflow-told parameters on the record, readable afterwards', async () => {
    const { id, correlationId } = await seedCr();

    await execute({
      correlationId,
      activityType: 'solution_architect',
      changeRequestId: id,
      parameters: { designWasSkipped: false, revision: 2 },
    });

    const [record] = [...harness.store.activityRecords.values()];
    if (!record) throw new Error('record missing');
    expect(record.inputData?.['parameters']).toEqual({ designWasSkipped: false, revision: 2 });

    // And the read path a later context-rebuild uses returns exactly them.
    await expect(getArtifactPersister().readStepParameters(record.id)).resolves.toEqual({
      designWasSkipped: false,
      revision: 2,
    });
  });

  // `false` is a real answer and must survive. A truthiness-based persist
  // would drop it and leave the contract saying the parameter is missing.
  it('keeps a falsy parameter rather than dropping it', async () => {
    const { id, correlationId } = await seedCr();

    await execute({
      correlationId,
      activityType: 'solution_architect',
      changeRequestId: id,
      parameters: { designWasSkipped: false },
    });

    const [record] = [...harness.store.activityRecords.values()];
    if (!record) throw new Error('record missing');
    await expect(getArtifactPersister().readStepParameters(record.id)).resolves.toEqual({
      designWasSkipped: false,
    });
  });

  // A record written before parameters were persisted reads as `{}` — and the
  // contracts that REQUIRE one reject that themselves, naming the parameter.
  // Better than this inventing a default nobody chose.
  it('reads {} for a record with no parameters recorded', async () => {
    const { id, correlationId } = await seedCr();
    await execute({
      correlationId,
      activityType: 'solution_architect',
      changeRequestId: id,
    });

    const [record] = [...harness.store.activityRecords.values()];
    if (!record) throw new Error('record missing');
    await expect(getArtifactPersister().readStepParameters(record.id)).resolves.toEqual({});
  });

  // The gate's cycle is a parameter too (Phase 12): design and review read it as the revision
  // under review, so it is recorded beside what the workflow told, and read back with them.
  it("records the gate's cycle among the parameters", async () => {
    const { id, correlationId } = await seedCr();
    await execute({
      correlationId,
      activityType: 'solution_architect',
      changeRequestId: id,
      cycle: 2,
      parameters: { revision: 2 },
    });

    const [record] = [...harness.store.activityRecords.values()];
    if (!record) throw new Error('record missing');
    expect(record.inputData?.['stepKey']).toBe(
      `${activityStepId(record.id, 'solution_architect')}/cycle-2`,
    );
    await expect(getArtifactPersister().readStepParameters(record.id)).resolves.toEqual({
      revision: 2,
      cycle: 2,
    });
  });

  it('idempotent across Temporal retries: same recordId reuses one row, bumps attempt', async () => {
    const { id, correlationId } = await seedCr();
    const recordId = '00000000-0000-4000-8000-0000000000e1';

    await execute({
      correlationId,
      activityType: 'solution_architect',
      changeRequestId: id,
      recordId,
      attempt: 1,
    });
    // Temporal retries the SAME activity (same recordId), attempt 2.
    await execute({
      correlationId,
      activityType: 'solution_architect',
      changeRequestId: id,
      recordId,
      attempt: 2,
    });

    // One row, not two — the retry upserted in place.
    expect(harness.store.activityRecords.size).toBe(1);
    const record = harness.store.activityRecords.get(recordId);
    expect(record?.attemptNumber).toBe(2);
  });

  // five-signal-design-triage Phase 3 — the told ASSURANCE LEVEL joins the
  // cascade: when the CR's triage resolved L3, a level-3 row for the architect
  // wins over the every-level one; with no triage output only every-level rows
  // apply.
  it('resolves the architect through the assurance level the design triage resolved', async () => {
    const { id, correlationId } = await seedCr();
    const deep = await getAgentService().create({
      type: 'null',
      harness: 'none',
    });
    await getActivityAssignmentService().upsert({
      activityType: 'solution_architect',
      agentId: deep.id,
      scopeLevel: 'global',
      scopeId: null,
      assuranceLevel: 3,
    });

    // No triage output yet → the every-level (seeded Null) row.
    const shallow = await execute({
      correlationId,
      activityType: 'solution_architect',
      changeRequestId: id,
    });
    expect(harness.store.activityRecords.get(shallow.activityRecordId)?.agentId).toBe(
      TEST_IDS.nullAgentId,
    );

    // The triage hoists `assuranceLevel` to the top level of its output; the executor
    // reads it there, before resolving.
    (getPriorOutputReader() as FakePriorOutputReader).set(id, 'design_triage', {
      shape: 'structured',
      assuranceLevel: 3,
    });
    const full = await execute({
      correlationId,
      activityType: 'solution_architect',
      changeRequestId: id,
    });
    expect(harness.store.activityRecords.get(full.activityRecordId)?.agentId).toBe(deep.id);
  });

  it('throws UnknownActivityError on a bogus activity type', async () => {
    const { id, correlationId } = await seedCr();
    await expect(
      execute({
        correlationId,
        activityType: 'not_a_real_activity',
        changeRequestId: id,
      }),
    ).rejects.toBeInstanceOf(UnknownActivityError);
  });

  it('throws ChangeRequestNotFoundError on a bogus CR id', async () => {
    await expect(
      execute({
        correlationId: 'corr-x',
        activityType: 'solution_architect',
        changeRequestId: '00000000-0000-4000-8000-0000000000ff',
      }),
    ).rejects.toBeInstanceOf(ChangeRequestNotFoundError);
  });

  it('throws NoAgentAssignedError when the global Null assignment is removed', async () => {
    const { id, correlationId } = await seedCr();
    // Wipe the single global assignment for solution_architect.
    for (const [aaId, aa] of harness.store.activityAgents) {
      if (aa.activityType === 'solution_architect' && aa.scopeLevel === 'global') {
        harness.store.activityAgents.delete(aaId);
      }
    }
    await expect(
      execute({
        correlationId,
        activityType: 'solution_architect',
        changeRequestId: id,
      }),
    ).rejects.toBeInstanceOf(NoAgentAssignedError);
  });

  it('marks the record failed and rethrows when the gatherer throws', async () => {
    const { id, correlationId } = await seedCr();
    // Swap in a gatherer that throws after the record is created.
    registerContextGatherer({
      gather: () => Promise.reject(new Error('boom from gatherer')),
    });
    await expect(
      execute({
        correlationId,
        activityType: 'solution_architect',
        changeRequestId: id,
      }),
    ).rejects.toThrow('boom from gatherer');

    expect(harness.store.activityRecords.size).toBe(1);
    const [record] = [...harness.store.activityRecords.values()];
    expect(record?.status).toBe('failed');
    expect(record?.errorMessage).toBe('boom from gatherer');
    expect(record?.completedAt).toBeInstanceOf(Date);
  });

  it('persists completion dispatch facts and forwards the same facts to gathering', async () => {
    const { id, correlationId } = await seedCr();
    const captured: GatherContextParams[] = [];
    registerContextGatherer({
      gather: (params) => {
        captured.push(params);
        return Promise.reject(new Error('captured dispatch'));
      },
    });
    const facts = {
      aggregateLevel: 'developer',
      phaseDeliveries: {
        level: 'developer',
        references: [{ level: 'developer', recordId: 'accepted-phase-delivery' }],
      },
      completionInput: { level: 'developer', aggregate: true },
      completionPolicy: { revision: 'completion-v1', sources: ['verification' as const] },
      completionGeneration: 0,
    };
    await expect(
      execute({
        correlationId,
        activityType: 'solution_architect',
        changeRequestId: id,
        ...facts,
      }),
    ).rejects.toThrow('captured dispatch');
    expect(captured).toHaveLength(1);
    expect(captured[0]).toMatchObject(facts);
    const [record] = [...harness.store.activityRecords.values()];
    expect(record?.inputData).toMatchObject(facts);
  });

  it('puts the input correlationId into AsyncLocalStorage for the duration of the call', async () => {
    const { id } = await seedCr();
    const captured: (string | undefined)[] = [];
    registerContextGatherer({
      gather: () => {
        captured.push(correlationStore.getStore()?.correlationId);
        return Promise.reject(new Error('stop here'));
      },
    });
    await expect(
      execute({
        correlationId: 'corr-1',
        activityType: 'solution_architect',
        changeRequestId: id,
      }),
    ).rejects.toThrow('stop here');
    expect(captured).toEqual(['corr-1']);
  });

  // agent-submit-reliability-and-diagnosis 1d/5e — the rejection reaches the
  // row anyone actually looks at.
  //
  // `error_message` used to carry the stop reason alone, and the counts and
  // reasons lived in `agent_turns.tool_calls` behind a jsonb-array join that
  // one separate command knew how to do. The UI and `pnpm logs audit` read
  // activity records, never turns, so a fact reachable only by hand-written
  // SQL was invisible to both.
  it('denormalises the submit attempts and the last rejection onto the record', async () => {
    const { id, correlationId } = await seedCr();
    // The harness seeds every activity with `structuredContract: null`; this
    // one has a submit tool, which is what makes the counts meaningful.
    const activity = harness.store.activities.get('solution_architect');
    if (!activity) throw new Error('seed missing solution_architect');
    harness.store.activities.set('solution_architect', {
      ...activity,
      structuredContract: 'solution_design@1',
    });

    const refusal =
      'submit_design schema invalid — assumptions: Invalid input: expected object, received string';
    (getAgentFactory() as FakeAgentFactory).registerCreator('null', () => ({
      execute: (ctx): Promise<AgentResult> =>
        Promise.resolve({
          status: 'failed',
          outputData: {
            shape: 'raw',
            summary: 'solution_architect: 3 submits, all rejected',
            rawOutput: '',
            reason: 'max_turns',
          },
          artifacts: [],
          errorMessage: 'solution_architect: 3 submits, all rejected',
          session: {
            sessionId: `sess-${ctx.activityRecordId}`,
            attempt: 1,
            tokenUsage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
            estimatedCost: 0,
            model: null,
            sessionPath: '/data/harness/dsh/sessions/--wt--/sess-1/session.jsonl',
            turns: [
              {
                index: 1,
                textBytes: 0,
                startedAt: new Date().toISOString(),
                endedAt: new Date().toISOString(),
                toolCalls: [
                  { toolUseId: 't1', name: 'Read', input: {}, isError: false },
                  {
                    toolUseId: 't2',
                    name: 'mcp__solution_design__submit_design',
                    input: {},
                    isError: true,
                    resultSummary: 'an earlier refusal',
                  },
                  {
                    toolUseId: 't3',
                    name: 'mcp__solution_design__submit_design',
                    input: {},
                    isError: true,
                    resultSummary: refusal,
                  },
                  {
                    toolUseId: 't4',
                    name: 'mcp__solution_design__submit_design',
                    input: {},
                    isError: true,
                    resultSummary: refusal,
                  },
                ],
              },
            ],
          },
        }),
    }));

    await execute({
      correlationId,
      activityType: 'solution_architect',
      changeRequestId: id,
    });

    const [record] = [...harness.store.activityRecords.values()];
    if (!record) throw new Error('record missing');
    expect(record.submitAttempts).toBe(3);
    // The LAST one, one line, so the column stays readable.
    expect(record.lastRejection).toContain('expected object, received string');
    expect(record.lastRejection).not.toContain('\n');
    // Nothing linked a CR to its session file before; finding one meant
    // globbing a harness state directory.
    expect(record.sessionPath).toBe('/data/harness/dsh/sessions/--wt--/sess-1/session.jsonl');
  });

  // in-session-doer-validation (formerly design-in-session-validation.e2e): a delivered design's
  // record counts every submit its session made — the refused one, the accepted one and the
  // ready-for-review resubmission — and keeps the refusal's reason.
  it('counts all three submits of a delivered run: refused, accepted, resubmitted', async () => {
    const { id, correlationId } = await seedCr();
    const activity = harness.store.activities.get('solution_architect');
    if (!activity) throw new Error('seed missing solution_architect');
    harness.store.activities.set('solution_architect', {
      ...activity,
      structuredContract: 'solution_design@1',
    });
    const submit = designSubmitCall;
    const at = new Date().toISOString();
    (getAgentFactory() as FakeAgentFactory).registerCreator('null', () => ({
      execute: (ctx): Promise<AgentResult> =>
        Promise.resolve({
          status: 'success',
          outputData: { shape: 'raw', summary: 'designed', rawOutput: '' },
          artifacts: [],
          session: {
            sessionId: `sess-${ctx.activityRecordId}`,
            attempt: 1,
            tokenUsage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
            estimatedCost: 0,
            model: null,
            turns: [
              {
                index: 1,
                textBytes: 0,
                startedAt: at,
                endedAt: at,
                toolCalls: [
                  submit(
                    't1',
                    true,
                    'These obligations are answered in your work: check.e2e-validation#1 [must] cites "src/write.ts:1"',
                  ),
                  submit('t2', false, '[120 bytes]'),
                ],
              },
              {
                index: 2,
                textBytes: 0,
                startedAt: at,
                endedAt: at,
                toolCalls: [submit('t3', false, '[140 bytes]')],
              },
            ],
          },
        }),
    }));

    await execute({ correlationId, activityType: 'solution_architect', changeRequestId: id });

    const [record] = [...harness.store.activityRecords.values()];
    if (!record) throw new Error('record missing');
    expect(record.status).toBe('success');
    expect(record.submitAttempts).toBe(3);
    expect(record.lastRejection).toContain('check.e2e-validation#1 [must]');
  });

  // pipeline-efficiency #6: the gate records every refusal on the draft in
  // `output_data`, and closing the record replaced `output_data` with the
  // result — so only the last refusal's text survived.
  it('keeps every refusal the draft recorded when the result replaces the draft', async () => {
    const { id, correlationId } = await seedCr();
    const activity = harness.store.activities.get('solution_architect');
    if (!activity) throw new Error('seed missing solution_architect');
    harness.store.activities.set('solution_architect', {
      ...activity,
      structuredContract: 'solution_design@1',
    });
    const rejections = [
      { kind: 'schema', issues: [{ path: 'summary', code: 'too_big' }] },
      { kind: 'gate', issues: [] },
    ];
    (getAgentFactory() as FakeAgentFactory).registerCreator('null', () => ({
      execute: async (ctx): Promise<AgentResult> => {
        // What the submit gate writes while the run lasts.
        await getArtifactPersister().mergeOutputData(ctx.activityRecordId, {
          shape: 'structured_draft',
          contractId: 'solution_design@1',
          rejections: [...rejections, 'not a rejection'],
        });
        return {
          status: 'success',
          outputData: { shape: 'raw', summary: 'done', rawOutput: '' },
          artifacts: [],
        };
      },
    }));

    await execute({
      correlationId,
      activityType: 'solution_architect',
      changeRequestId: id,
    });

    const [record] = [...harness.store.activityRecords.values()];
    expect(record?.outputData).toMatchObject({ shape: 'raw' });
    expect(record?.submitRejections).toEqual(rejections);
  });

  it('writes no submit count for a step that has no submit tool', async () => {
    const { id, correlationId } = await seedCr();
    await execute({
      correlationId,
      activityType: 'solution_architect',
      changeRequestId: id,
    });
    const [record] = [...harness.store.activityRecords.values()];
    // null, not 0: "made no submits" and "could not make one" are different.
    expect(record?.submitAttempts ?? null).toBeNull();
    expect(record?.lastRejection ?? null).toBeNull();
  });

  // _plans/cr-lands-as-one-commit.md 1.1 / D2 — a step's delivery is Rogo's store and the
  // worktree folder: no commit, so nothing to push; the record names the branch head it
  // delivered on.
  it('delivers the step into the store and the worktree, commits and pushes nothing', async () => {
    const { id, branch, correlationId } = await seedCr();
    // A PROSE producer, deliberately: it delivers a verdict file, which is what
    // gives the step something to deliver. A structured activity delivers nothing
    // here — this harness seeds every row with `structuredContract: null`, so the
    // Null agent answers `auto_approved` and a structured spec has no payload to write.
    const git = getGitService();
    await git.createWorktree(TEST_IDS.repositoryId, id, branch, 'main');
    const head = await git.worktreeHead(TEST_IDS.repositoryId, id);
    const out = await execute({
      correlationId,
      activityType: 'phase_planner',
      changeRequestId: id,
    });
    expect(out.result.status).toBe('success');
    const delivered = [...harness.store.producedDocumentRevisions.values()].filter(
      (row) => row.activityRecordId === out.activityRecordId && row.path.includes('/steps/'),
    );
    expect(delivered.length).toBeGreaterThan(0);
    const tree = harness.store.worktrees.get(worktreeKey(TEST_IDS.repositoryId, id));
    for (const row of delivered) expect(tree?.files.get(row.path)).toBe(row.content);
    expect(
      [...(tree?.committedPaths ?? [])].filter((p) => p.startsWith('_rogo/change-requests/')),
    ).toEqual([]);
    expect(tree?.headSha).toBe(head);
    expect(harness.store.activityRecords.get(out.activityRecordId)?.deliveredSha).toBe(head);
    const pushed = [...harness.store.pushedBranches];
    expect(pushed.some((p) => p.endsWith(`:${branch}`))).toBe(false);
  });

  // _plans/cr-lands-as-one-commit.md 3.1: N steps delivered, and the branch was never pushed — origin
  // gets it with a code commit (the phase committer's), a preview or PR, or the close.
  it('several steps delivered: not one push', async () => {
    const { id, branch, correlationId } = await seedCr();
    const git = getGitService() as FakeGitService;
    await git.createWorktree(TEST_IDS.repositoryId, id, branch, 'main');
    for (const activityType of ['phase_planner', 'phase_planner', 'phase_planner']) {
      const out = await execute({ correlationId, activityType, changeRequestId: id });
      expect(out.result.status).toBe('success');
    }
    expect(git.pushCalls.filter((call) => call.branch === branch)).toEqual([]);
    const tree = harness.store.worktrees.get(worktreeKey(TEST_IDS.repositoryId, id));
    expect(tree?.commits).toEqual([]);
  });

  // Phase 11 — the agent's result is checkpointed on the record BEFORE the
  // post-run work; a failure there parks the step (`post-run: …`) and never
  // re-runs the agent. The record keeps what the agent produced.
  it('a post-run failure leaves the record succeeded, keeps the reason on it, and returns blocked', async () => {
    const { id, branch, correlationId } = await seedCr();
    await getGitService().createWorktree(TEST_IDS.repositoryId, id, branch, 'main');
    // The delivery's worktree write fails (a step's delivery commits nothing now: the write is
    // what can fail). A prose producer, for the same reason as the delivery test above: the
    // write this fails has to have had files to write.
    vi.spyOn(getCrFolderExport(), 'delivery').mockRejectedValueOnce(new Error('index.lock exists'));
    const out = await execute({
      correlationId,
      activityType: 'phase_planner',
      changeRequestId: id,
    });
    expect(out.result.status).toBe('blocked');
    expect(out.result.errorMessage).toBe('post-run: index.lock exists');
    // The agent's own output is still on the returned result and the record.
    expect(out.result.outputData).not.toBeNull();
    const record = harness.store.activityRecords.get(out.activityRecordId);
    expect(record?.status).toBe('success');
    expect(record?.outputData).toEqual(out.result.outputData);
    expect(record?.errorMessage).toBeNull();
    // …and why the step parked, where the page reads it (failures-always-visible 1.1).
    expect(record?.deliveryError).toBe('post-run: index.lock exists');
    expect(harness.store.agentSessions.size).toBe(1);
  });
});

// One captured call of the design's submit tool, as a session's turn records it.
function designSubmitCall(toolUseId: string, isError: boolean, resultSummary: string) {
  return {
    toolUseId,
    name: 'mcp__solution_design__submit_design',
    input: {},
    isError,
    resultSummary,
  };
}
