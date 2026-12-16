/* eslint-disable security/detect-non-literal-fs-filename -- test-owned temporary worktree */
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { SubmitReleasePlanInput, SubmittedStep } from '@rogo/api-schemas';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import type { AgentContext } from '../../../src/agent-execution/core/domain/agent.js';
import { acceptedPlanOf } from '../../../src/change-requests/core/activities/accepted-plan.js';
import { developerContract } from '../../../src/change-requests/core/activities/developer/index.js';
import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import { nullReleasePlanPayload } from '../../../src/change-requests/core/activities/release-plan/null-payload.js';
import { requirementSpecFactsFor } from '../../../src/change-requests/core/activities/requirement-specs-facts.js';
import { WORK_COMPLETION } from '../../../src/change-requests/core/doer-reviewer/completion-sources.js';
import { deliveryContract } from '../../../src/change-requests/core/doer-reviewer/contract.js';
import {
  readDelivery,
  readDoerDelivery,
  writeDoerDelivery,
} from '../../../src/change-requests/core/doer-reviewer/delivery.js';
import {
  exactPhaseOutputs,
  type UpstreamAggregate,
  type UpstreamDelivery,
  type UpstreamReads,
} from '../../../src/change-requests/core/domain/prior-output.js';
import {
  registerChangeRequestService,
  resetChangeRequestService,
} from '../../../src/change-requests/core/ports/ChangeRequestService.port.js';
import {
  registerPhaseService,
  resetPhaseService,
} from '../../../src/change-requests/core/ports/PhaseService.port.js';
import {
  registerPlanFileStore,
  resetPlanFileStore,
} from '../../../src/change-requests/core/ports/PlanFileStore.port.js';
import {
  registerPriorOutputReader,
  resetPriorOutputReader,
} from '../../../src/change-requests/core/ports/PriorOutputReader.port.js';
import type { GateContextInput } from '../../../src/change-requests/core/structured-contract/index.js';
import {
  closePhaseHandler,
  finalSteps,
} from '../../../src/change-requests/infrastructure/agents/system/close-phase.js';
import {
  readSpecManifest,
  type SpecManifestSources,
  SpecManifestUnreadableError,
  verifyHandler,
} from '../../../src/change-requests/infrastructure/agents/system/verify.js';
import {
  registerRepositoryService,
  resetRepositoryService,
} from '../../../src/organization/core/ports/RepositoryService.port.js';

const PHASE = { phaseId: 'phase-1', phaseNumber: 1 };
const PLANNED = 'apps/api/test/e2e/planned.e2e.spec.ts';
const DEFERRED = 'apps/api/test/e2e/accepted.e2e.spec.ts';
const FIX = 'apps/api/test/e2e/fix.e2e.spec.ts';
let worktree: string;

function plannerPayload(): SubmitReleasePlanInput {
  const payload = nullReleasePlanPayload('minimal', {
    plannerMode: 'solution_design',
    requirementIds: ['R1'],
    designFiles: [],
    beyondCodeList: [],
    planningConditions: [],
  });
  const step = payload.phases[0]?.steps[0];
  if (step === undefined) throw new Error('the canonical fixture has a phase step');
  step.verifiedBy = { specs: [PLANNED] };
  step.verifies = ['R1'];
  return payload;
}

function planner(payload = plannerPayload()) {
  return {
    recordId: 'accepted-plan',
    output: {
      shape: 'structured',
      contractId: 'release_plan@1',
      payload,
      toldParameters: { detailedDesign: 'skipped' },
    },
  };
}

function developer(
  steps: readonly SubmittedStep[] = [{ step: 'S1', status: 'done' }],
  deferred: readonly string[] = [DEFERRED],
  recordId = 'accepted-dev',
) {
  return {
    recordId,
    output: {
      shape: 'structured',
      contractId: 'developer@1',
      payload: { steps },
      deferredSpecs: deferred,
    },
  };
}

function phases(
  entries: UpstreamAggregate['phases'] = [],
  fix: UpstreamAggregate['fix'] = null,
): UpstreamAggregate {
  return { level: 'developer', producer: 'developer', phases: entries, fix };
}

function boundDeveloper(
  planRecordId: string,
  recordId = 'accepted-dev',
  phaseId = PHASE.phaseId,
): UpstreamDelivery {
  const base = developer(undefined, undefined, recordId);
  return {
    ...base,
    output: {
      ...base.output,
      identity: { side: 'doer', levelId: 'developer', recordId, phaseId },
      upstream: [{ level: 'planner', recordId: planRecordId }],
      delivered: { documents: [] },
    },
  };
}

function upstream(): UpstreamReads {
  return {
    levelDoers: new Set(['release_planner', 'developer']),
    deliveries: new Map<string, UpstreamDelivery>([
      ['release_planner', planner()],
      ['developer', developer()],
    ]),
    acceptedPhases: phases(),
  };
}

function context(read = upstream(), phase: typeof PHASE | null = PHASE): AgentContext {
  return {
    changeRequestId: 'cr-1',
    repositoryId: 'repo-1',
    activityRecordId: 'verification-1',
    worktreePath: worktree,
    crDocsDir: `${worktree}/_rogo/change-requests/CR-1-exact`,
    phase,
    upstreamRead: read,
    completionInput: { level: 'developer', aggregate: phase === null },
  } as AgentContext;
}

const noLegacyRead = vi.fn(() => {
  throw new Error('a current input must not read recency/exported plan');
});
const sources: SpecManifestSources = {
  plans: () => ({ read: noLegacyRead }) as never,
  outputs: () => ({ latestOutputsPerPhase: noLegacyRead }) as never,
  phases: () => Promise.resolve([{ ...PHASE }, { phaseId: 'phase-2', phaseNumber: 2 }]),
};

beforeAll(() => {
  registerActivityContracts();
});
beforeEach(async () => {
  worktree = await mkdtemp(path.join(tmpdir(), 'rogo-exact-inputs-'));
  await writeFile(path.join(worktree, 'README.md'), '# exact inputs\n');
  noLegacyRead.mockClear();
  registerPriorOutputReader({
    latestOutputsPerPhase: noLegacyRead,
    latestOutput: noLegacyRead,
    latestCrLevelOutput: noLegacyRead,
  });
  registerPlanFileStore({ read: noLegacyRead } as never);
  registerPhaseService({
    findByCrId: () =>
      Promise.resolve([
        { id: 'phase-1', phaseNumber: 1 },
        { id: 'phase-2', phaseNumber: 2 },
      ]),
  } as never);
  registerChangeRequestService({
    findById: () => Promise.resolve({ repositoryId: 'repo-1' }),
  } as never);
  registerRepositoryService({
    findById: () =>
      Promise.resolve({
        settings: {
          verification: {
            scripts: { smoke: { command: 'pnpm smoke' } },
            requiredScripts: ['smoke'],
          },
        },
      }),
  } as never);
});
afterEach(async () => {
  resetPriorOutputReader();
  resetPlanFileStore();
  resetPhaseService();
  resetChangeRequestService();
  resetRepositoryService();
  await rm(worktree, { recursive: true, force: true });
});

function seal(entry: UpstreamDelivery, level: string, refs: { level: string; recordId: string }[]) {
  const read = readDoerDelivery(entry.output);
  return {
    recordId: entry.recordId,
    output: writeDoerDelivery(
      deliveryContract({
        contractId: read.contractId ?? 'fixture@1',
        side: 'doer',
        payloadSchema: z.record(z.string(), z.unknown()),
      }),
      { summary: 'Exact test delivery', payload: read.payload },
      {
        identity: {
          recordId: entry.recordId,
          levelId: level,
          phaseId: level === 'developer' ? PHASE.phaseId : null,
        },
        upstream: refs,
      },
    ),
  };
}

describe('exact completion input readers', () => {
  it('retains successful command facts as unavailable when their execution identity was not captured', async () => {
    const plan = seal(planner(), 'planner', []);
    const report = seal(developer(), 'developer', [{ level: 'planner', recordId: plan.recordId }]);
    const read = {
      ...upstream(),
      deliveries: new Map([
        ['release_planner', plan],
        ['developer', report],
      ]),
      deliveriesById: new Map([
        [plan.recordId, plan],
        [report.recordId, report],
      ]),
    };
    const result = await verifyHandler(
      {
        ...context(read),
        generation: 0,
        completionPolicy: WORK_COMPLETION,
        reviewed: { level: 'developer', recordId: report.recordId },
      },
      {
        verify: () =>
          Promise.resolve({
            packageManager: 'pnpm',
            checks: [
              { name: 'smoke', command: 'pnpm smoke', ok: true, exitCode: 0, outputTail: 'passed' },
            ],
          }),
      },
      sources,
    );
    expect(result.status).toBe('blocked');
    expect(readDelivery(result.outputData).completion?.assessments[0]).toMatchObject({
      eligible: false,
      evidence: [
        { state: 'unavailable', reason: 'The execution receipt has no captured input fingerprint' },
      ],
      binding: { generation: 0, planRevision: plan.recordId, verificationProfile: 'phase' },
    });
  });
  it.each([
    'done',
    'blocked',
  ] as const)('saves the exact closure assessment for a %s report', async (status) => {
    const original = upstream();
    const planned = planner();
    const raw = developer([
      { step: 'S1', status, ...(status === 'blocked' ? { note: 'Hardware unavailable' } : {}) },
    ]);
    const plan = seal(planned, 'planner', []);
    const report = seal(raw, 'developer', [{ level: 'planner', recordId: plan.recordId }]);
    const read = {
      ...original,
      deliveries: new Map([
        ['release_planner', plan],
        ['developer', report],
      ]),
      deliveriesById: new Map([
        [plan.recordId, plan],
        [report.recordId, report],
      ]),
    };
    registerPhaseService({
      findById: () =>
        Promise.resolve({
          id: PHASE.phaseId,
          phaseNumber: PHASE.phaseNumber,
          commitSha: 'commit-1',
        }),
    } as never);
    const result = await closePhaseHandler({
      ...context(read),
      generation: 0,
      completionPolicy: { revision: WORK_COMPLETION.revision, sources: ['plan'] },
    });
    const saved = readDelivery(result.outputData).completion;
    expect(result.status).toBe(status === 'done' ? 'success' : 'blocked');
    expect(saved?.assessments[0]).toMatchObject({
      transition: 'close_phase',
      eligible: status === 'done',
      binding: {
        generation: 0,
        planRevision: plan.recordId,
        deliveries: [
          { level: 'planner', recordId: plan.recordId },
          { level: 'developer', recordId: report.recordId },
        ],
      },
    });
    expect(saved?.current).toBe(saved?.assessments[0]?.inputDigest);
    expect(noLegacyRead).not.toHaveBeenCalled();
  });
  it('retains the consumer’s planner revision when another plan was accepted later in the same generation', async () => {
    const old = planner();
    const newerPayload = plannerPayload();
    const newStep = newerPayload.phases[0]?.steps[0];
    if (newStep === undefined) throw new Error('fixture');
    newStep.id = 'S2';
    newStep.verifiedBy = { specs: ['apps/api/test/e2e/new-plan.e2e.spec.ts'] };
    const newer = { ...planner(newerPayload), recordId: 'new-accepted-plan' };
    const consumer = boundDeveloper(old.recordId);
    const read = {
      ...upstream(),
      deliveries: new Map<string, UpstreamDelivery>([
        ['release_planner', newer],
        ['developer', consumer],
      ]),
      deliveriesById: new Map<string, UpstreamDelivery>([
        [old.recordId, old],
        [newer.recordId, newer],
        [consumer.recordId, consumer],
      ]),
    };
    expect(await readSpecManifest(context(read), sources)).toEqual([PLANNED, DEFERRED]);
    expect(
      await finalSteps('cr-1', PHASE.phaseId, { phaseNumber: 1, upstream: read, modern: true }),
    ).toMatchObject({ ok: true, source: { planRecordId: old.recordId, plannedStepIds: ['S1'] } });
    expect(noLegacyRead).not.toHaveBeenCalled();
  });

  it('refuses a missing recorded planner ref instead of substituting the handed newer plan', async () => {
    const read = upstream();
    const missing = {
      ...read,
      deliveries: new Map<string, UpstreamDelivery>([
        ...read.deliveries,
        ['developer', boundDeveloper('lost-plan')],
      ]),
      deliveriesById: new Map<string, UpstreamDelivery>(),
    };
    await expect(readSpecManifest(context(missing), sources)).rejects.toThrow(
      'references missing planner delivery lost-plan',
    );
    expect(
      await finalSteps('cr-1', PHASE.phaseId, { phaseNumber: 1, upstream: missing, modern: true }),
    ).toMatchObject({ ok: false, why: 'plan_unreadable' });
    expect(noLegacyRead).not.toHaveBeenCalled();
  });

  it('keeps different accepted planner revisions for aggregate phase proofs', async () => {
    const old = planner();
    const payload = plannerPayload();
    const first = payload.phases[0];
    if (first?.steps[0] === undefined) throw new Error('fixture');
    first.steps[0].verifiedBy = { specs: ['apps/api/test/e2e/new-first.e2e.spec.ts'] };
    const second = structuredClone(first);
    second.id = 'P2';
    if (second.steps[0] === undefined) throw new Error('fixture');
    second.steps[0].verifiedBy = { specs: ['apps/api/test/e2e/new-second.e2e.spec.ts'] };
    payload.phases.push(second);
    const current = { ...planner(payload), recordId: 'new-plan' };
    const phase1 = { ...boundDeveloper(old.recordId, 'phase1-dev'), phaseId: 'phase-1' };
    const phase2 = {
      ...boundDeveloper(current.recordId, 'phase2-dev', 'phase-2'),
      phaseId: 'phase-2',
    };
    const read = {
      ...upstream(),
      aggregate: phases([phase1, phase2]),
      deliveries: new Map<string, UpstreamDelivery>([['release_planner', current]]),
      deliveriesById: new Map<string, UpstreamDelivery>([
        [old.recordId, old],
        [current.recordId, current],
        [phase1.recordId, phase1],
        [phase2.recordId, phase2],
      ]),
    };
    expect(await readSpecManifest(context(read, null), sources)).toEqual([
      'apps/api/test/e2e/new-first.e2e.spec.ts',
      'apps/api/test/e2e/new-second.e2e.spec.ts',
      PLANNED,
      DEFERRED,
    ]);
    expect(noLegacyRead).not.toHaveBeenCalled();
  });

  it('uses accepted developer and planner references for the executable manifest, never newer output or plan export', async () => {
    expect(await readSpecManifest(context(), sources)).toEqual([PLANNED, DEFERRED]);
    expect(noLegacyRead).not.toHaveBeenCalled();
  });

  it('closes from the accepted report even when a newer successful report would disagree', async () => {
    const read = upstream();
    const blocked = developer([{ step: 'S1', status: 'blocked', note: 'Scope needs correction' }]);
    const exact = {
      ...read,
      deliveries: new Map<string, UpstreamDelivery>([...read.deliveries, ['developer', blocked]]),
    };
    const result = await finalSteps('cr-1', PHASE.phaseId, {
      phaseNumber: 1,
      upstream: exact,
      modern: true,
    });
    expect(result).toMatchObject({
      ok: true,
      steps: [{ status: 'blocked' }],
      source: {
        kind: 'exact',
        recordId: 'accepted-dev',
        planRecordId: 'accepted-plan',
        phase: { ...PHASE, planPhaseId: 'P1' },
        plannedStepIds: ['S1'],
      },
    });
    expect(noLegacyRead).not.toHaveBeenCalled();
  });

  it.each([
    { steps: [] },
    { steps: [{ step: 'S2', status: 'done' as const }] },
  ])('requires all and only the referenced phase step ids: $steps', async ({ steps }) => {
    const read = upstream();
    const result = await finalSteps('cr-1', PHASE.phaseId, {
      phaseNumber: 1,
      upstream: {
        ...read,
        deliveries: new Map<string, UpstreamDelivery>([
          ...read.deliveries,
          ['developer', developer(steps)],
        ]),
      },
      modern: true,
    });
    expect(result).toMatchObject({ ok: false, why: 'step_coverage' });
  });

  it('distinguishes missing exact delivery, missing phase and unreadable plan', async () => {
    const read = upstream();
    expect(
      await finalSteps('cr-1', PHASE.phaseId, {
        phaseNumber: 1,
        upstream: {
          ...read,
          deliveries: new Map<string, UpstreamDelivery>([['release_planner', planner()]]),
        },
        modern: true,
      }),
    ).toMatchObject({ ok: false, why: 'no_developer_output' });
    expect(
      await finalSteps('cr-1', PHASE.phaseId, { phaseNumber: 2, upstream: read, modern: true }),
    ).toMatchObject({ ok: false, why: 'plan_phase_missing' });
    const bad = {
      ...read,
      deliveries: new Map<string, UpstreamDelivery>([
        ...read.deliveries,
        [
          'release_planner',
          {
            recordId: 'broken-plan',
            output: { shape: 'structured', contractId: 'release_plan@1', payload: {} },
          },
        ],
      ]),
    };
    expect(
      await finalSteps('cr-1', PHASE.phaseId, { phaseNumber: 1, upstream: bad, modern: true }),
    ).toMatchObject({ ok: false, why: 'plan_unreadable' });
    expect(noLegacyRead).not.toHaveBeenCalled();
  });

  it('never uses a legacy lookup to rescue a modern dispatch missing all exact inputs', async () => {
    expect(await finalSteps('cr-1', PHASE.phaseId, { phaseNumber: 1, modern: true })).toMatchObject(
      { ok: false, why: 'exact_inputs_missing' },
    );
    const current = context();
    delete current.upstreamRead;
    await expect(readSpecManifest(current, sources)).rejects.toBeInstanceOf(
      SpecManifestUnreadableError,
    );
    expect(noLegacyRead).not.toHaveBeenCalled();
  });

  it('keeps a present no-step phase distinct from absent or malformed steps', async () => {
    const payload = plannerPayload();
    const phase = payload.phases[0];
    if (phase === undefined) throw new Error('fixture');
    phase.steps = [];
    const read = upstream();
    const empty = {
      ...read,
      deliveries: new Map<string, UpstreamDelivery>([
        ...read.deliveries,
        ['release_planner', planner(payload)],
        ['developer', developer([], [])],
      ]),
    };
    expect(
      await finalSteps('cr-1', PHASE.phaseId, { phaseNumber: 1, upstream: empty, modern: true }),
    ).toMatchObject({ ok: true, steps: [], source: { plannedStepIds: [] } });
    expect(await readSpecManifest(context(empty), sources)).toEqual([]);
    expect(acceptedPlanOf(empty).empty).toBe(false);
    expect(() =>
      acceptedPlanOf({
        ...empty,
        deliveries: new Map<string, UpstreamDelivery>([
          ...empty.deliveries,
          [
            'release_planner',
            {
              recordId: 'missing-steps',
              output: {
                shape: 'structured',
                contractId: 'release_plan@1',
                payload: { ...payload, phases: [{ ...phase, steps: undefined }] },
              },
            },
          ],
        ]),
      }),
    ).toThrow('unreadable phase specifications');
  });

  it('allows an explicit empty aggregate plan without fabricating phase identity', async () => {
    const payload = plannerPayload();
    payload.phases = [];
    const read = upstream();
    const empty = {
      ...read,
      aggregate: phases(),
      deliveries: new Map<string, UpstreamDelivery>([['release_planner', planner(payload)]]),
    };
    expect(acceptedPlanOf(empty).empty).toBe(true);
    expect(await readSpecManifest(context(empty, null), sources)).toEqual([]);
    expect(
      await finalSteps('cr-1', PHASE.phaseId, { phaseNumber: 1, upstream: empty, modern: true }),
    ).toMatchObject({ ok: false, why: 'no_developer_output' });
  });

  it('composes exact accepted phase and CR-fix deferred specs at aggregate scope', async () => {
    const payload = plannerPayload();
    const second = structuredClone(payload.phases[0]);
    if (second === undefined) throw new Error('fixture');
    second.id = 'P2';
    const step = second.steps[0];
    if (step === undefined) throw new Error('fixture');
    step.verifiedBy = { specs: ['apps/web/test/e2e/planned.spec.ts'] };
    payload.phases.push(second);
    const read = upstream();
    const aggregate = phases(
      [
        { ...developer(), phaseId: 'phase-1' },
        {
          ...developer([], ['apps/api/test/e2e/phase2.e2e.spec.ts'], 'accepted-phase2'),
          phaseId: 'phase-2',
        },
      ],
      developer([], [FIX], 'accepted-fix'),
    );
    expect(
      await readSpecManifest(
        context(
          {
            ...read,
            aggregate,
            deliveries: new Map<string, UpstreamDelivery>([['release_planner', planner(payload)]]),
          },
          null,
        ),
        sources,
      ),
    ).toEqual([
      PLANNED,
      'apps/web/test/e2e/planned.spec.ts',
      DEFERRED,
      'apps/api/test/e2e/phase2.e2e.spec.ts',
      FIX,
    ]);
    expect(noLegacyRead).not.toHaveBeenCalled();
  });

  it('refuses a superseded phase rather than joining its record to a replacement phase', async () => {
    const read = upstream();
    const aggregate = phases([{ ...developer(), phaseId: 'superseded-phase' }]);
    await expect(readSpecManifest(context({ ...read, aggregate }, null), sources)).rejects.toThrow(
      'no current phase',
    );
    expect(() => exactPhaseOutputs(aggregate, [{ ...PHASE }])).toThrow('no current phase');
  });

  it('requirement coverage uses exact prior phases and current/fix references', async () => {
    const payload = plannerPayload();
    const second = structuredClone(payload.phases[0]);
    if (second === undefined) throw new Error('fixture');
    second.id = 'P2';
    payload.phases.push(second);
    const original = upstream();
    const read = {
      ...original,
      deliveries: new Map<string, UpstreamDelivery>([
        ...original.deliveries,
        ['release_planner', planner(payload)],
      ]),
    };
    const facts = await requirementSpecFactsFor({
      levelId: 'developer',
      changeRequestId: 'cr-1',
      worktreePath: worktree,
      crDocsDir: worktree,
      planPhaseId: 'P2',
      upstream: {
        ...read,
        acceptedPhases: phases([
          {
            ...developer([], ['apps/api/test/e2e/prior.e2e.spec.ts'], 'accepted-prior'),
            phaseId: 'phase-1',
          },
        ]),
      },
    });
    expect(facts.lastPhase).toBe(true);
    expect([...(facts.manifest ?? [])]).toEqual([
      PLANNED,
      'apps/api/test/e2e/prior.e2e.spec.ts',
      DEFERRED,
    ]);
    expect(noLegacyRead).not.toHaveBeenCalled();
  });

  it('the actual final-fix contract inherits whole-change requirement proof without a phase', async () => {
    const read = upstream();
    const final = { ...read, acceptedPhases: phases([{ ...developer(), phaseId: PHASE.phaseId }]) };
    const gate = await developerContract.buildGateContext({
      worktreePath: worktree,
      crDocsDir: worktree,
      activityRecordId: 'fix-1',
      changeRequestId: 'cr-1',
      phaseId: null,
      planPhaseId: null,
      persister: {} as never,
      priorOutputs: {},
      stepParameters: { finalFix: true },
      upstream: final,
    } satisfies GateContextInput);
    expect(gate.finalFix).toBe(true);
    expect(gate.plannedStepIds).toEqual([]);
    expect(gate.requirementSpecs).toMatchObject({
      lastPhase: true,
      delivery: { source: 'planner' },
    });
    expect([...(gate.requirementSpecs?.manifest ?? [])]).toEqual([PLANNED, DEFERRED]);
    expect(noLegacyRead).not.toHaveBeenCalled();
  });

  it('retains explicit compatibility for an old no-phase validator', async () => {
    const { upstreamRead: previousReads, completionInput: previousInput, ...old } = context();
    expect(previousReads).toBeDefined();
    expect(previousInput).toBeDefined();
    old.phase = null;
    expect(await readSpecManifest(old, sources)).toEqual([]);
    expect(noLegacyRead).not.toHaveBeenCalled();
  });
});
