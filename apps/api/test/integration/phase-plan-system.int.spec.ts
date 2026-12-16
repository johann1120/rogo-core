// phase_planner through the executor seam (pipeline-efficiency #3): assigned
// to the system agent, it renders plan.yaml's phase slice and the step
// delivers — `result.md` committed, the record a success naming its document.
// A stack that still assigns it to a model is refused before the model runs.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { planFileSchema } from '@rogo/api-schemas';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';
import { CATALOG_AGENT_IDS } from '../../src/agent-execution/core/assignments/global-default-policy.js';
import type {
  AgentConfig,
  AgentContext,
  AgentResult,
} from '../../src/agent-execution/core/domain/agent.js';
import { getActivityAssignmentService } from '../../src/agent-execution/core/ports/ActivityAssignmentService.port.js';
import { getAgentFactory } from '../../src/agent-execution/core/ports/AgentFactory.port.js';
import { BaseAgent } from '../../src/agent-execution/infrastructure/agents/base-agent.js';
import { SystemAgent } from '../../src/agent-execution/infrastructure/agents/system-agent.js';
import {
  crDocsDirRel,
  crPhasePlanRel,
  parseVerdict,
  RESULT_MD,
  stepFileRel,
} from '../../src/change-requests/core/deliverables/index.js';
import { getActivityExecutor } from '../../src/change-requests/core/ports/ActivityExecutor.port.js';
import { getPhaseService } from '../../src/change-requests/core/ports/PhaseService.port.js';
import { getPlanFileStore } from '../../src/change-requests/core/ports/PlanFileStore.port.js';
import { getProducedDocumentRepository } from '../../src/change-requests/core/ports/ProducedDocumentRepository.port.js';
import { phasePlanHandler } from '../../src/change-requests/infrastructure/agents/system/phase-plan.js';
import { AgentCannotWorkActivityError } from '../../src/shared/core/domain/errors.js';
import type { FakeAgentFactory } from '../../src/shared/core/ports/__fakes__/FakeAgentFactory.js';
import { fakeUuid } from '../../src/shared/core/ports/__fakes__/store.js';
import { getGitService } from '../../src/shared/core/ports/GitService.port.js';
import { createCrWithBranch } from '../_helpers/change-requests.js';
import {
  buildTestApp,
  recordedBranch,
  resetAllPorts,
  TEST_IDS,
  type TestHarness,
} from './_setup.js';

const FIXTURES = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../fixtures/phase-plan',
);
const DSH_ID = CATALOG_AGENT_IDS.dsh;

// Stands in for the headless model agent: the refusal lives in BaseAgent, so
// the stand-in must be one. It records whether a model would have run.
class ModelProbe extends BaseAgent {
  constructor(
    config: AgentConfig,
    private readonly model: { ran: boolean },
  ) {
    super(config);
  }
  protected doExecute(): Promise<AgentResult> {
    this.model.ran = true;
    return Promise.resolve({ status: 'success', outputData: null, artifacts: [] });
  }
}

function addAgent(harness: TestHarness, id: string, type: 'system' | 'model'): void {
  const now = new Date();
  harness.store.agents.set(id, {
    id,
    name: type === 'system' ? 'system' : 'dsh-qwen',
    description: null,
    type,
    family: type === 'model' ? 'qwen' : null,
    harness: type === 'model' ? 'dsh' : 'none',
    model: type === 'model' ? 'qwen3.8' : null,
    mode: type === 'model' ? 'headless' : null,
    effort: null,
    maxBudgetUsd: null,
    taskBudgetTokens: null,
    permissionMode: null,
    authMode: null,
    contextWindow: null,
    configuration: {},
    isActive: true,
    createdAt: now,
    updatedAt: now,
  });
}

async function assignPhasePlanner(agentId: string): Promise<void> {
  await getActivityAssignmentService().upsert({
    activityType: 'phase_planner',
    agentId,
    scopeLevel: 'global',
    scopeId: null,
    assuranceLevel: null,
  });
}

// A CR with its worktree, CR-3's plan.yaml, and one phase row per plan phase.
async function seedCrWithPlan(): Promise<{
  id: string;
  crNumber: number;
  slug: string;
  worktreePath: string;
  phaseIds: string[];
}> {
  const cr = await createCrWithBranch(
    {
      repositoryId: TEST_IDS.repositoryId,
      title: 'Record payments against invoices',
      requirements: '# Record payments\n',
    },
    'tester',
  );
  await getGitService().createWorktree(TEST_IDS.repositoryId, cr.id, recordedBranch(cr), 'main');
  const worktreePath = await getGitService().resolveWorktreePath(TEST_IDS.repositoryId, cr.id);
  const plan = planFileSchema.parse(
    parseYaml(readFileSync(path.join(FIXTURES, 'cr-3-plan.yaml'), 'utf8')),
  );
  await getPlanFileStore().write(
    worktreePath,
    `${worktreePath}/${crDocsDirRel(cr.crNumber, cr.slug)}`,
    plan,
    cr.id,
  );
  const phaseIds: string[] = [];
  for (const [i, phase] of plan.phases.entries()) {
    const row = await getPhaseService().create({
      changeRequestId: cr.id,
      phaseNumber: i + 1,
      phaseName: `${phase.id} — ${phase.title}`,
      description: `${phase.title} delivered`,
    });
    phaseIds.push(row.id);
  }
  return { id: cr.id, crNumber: cr.crNumber, slug: cr.slug, worktreePath, phaseIds };
}

function phaseRow(ids: readonly string[], phaseNumber: number): string {
  const id = ids[phaseNumber - 1];
  if (id === undefined) throw new Error(`no phase row ${String(phaseNumber)}`);
  return id;
}

describe('phase_planner on the system agent', () => {
  let harness: TestHarness;
  beforeEach(() => {
    harness = buildTestApp();
    addAgent(harness, CATALOG_AGENT_IDS.system, 'system');
    (getAgentFactory() as FakeAgentFactory).registerCreator(
      'system',
      (config) =>
        new SystemAgent(
          config,
          new Map([
            ['phase_planner', (c: AgentContext) => phasePlanHandler(c, getPlanFileStore())],
          ]),
        ),
    );
  });
  afterEach(() => {
    resetAllPorts();
  });

  it('renders the phase plan and delivers the step', async () => {
    await assignPhasePlanner(CATALOG_AGENT_IDS.system);
    const cr = await seedCrWithPlan();

    const out = await getActivityExecutor().execute({
      correlationId: `corr_${fakeUuid()}`,
      activityType: 'phase_planner',
      changeRequestId: cr.id,
      phaseId: phaseRow(cr.phaseIds, 2),
      stepId: 'default-phase-0',
    });

    expect(out.result.status).toBe('success');
    const documentPath = crPhasePlanRel(cr.crNumber, cr.slug);
    expect(out.result.outputData).toMatchObject({ shape: 'document', documentPath });
    const [artifact] = out.result.artifacts;
    expect(artifact?.relativePath).toBe(documentPath);
    expect(artifact?.content).toMatch(/^# Phase 2 of 3 — Read and record payments/);
    expect(artifact?.content).toContain(
      '## Delivers\n\n- Read and record payments on the detail page delivered',
    );

    // The record, and the step's own deliverable in Rogo's store and written into the worktree —
    // never committed (_plans/cr-lands-as-one-commit.md 1.1); the record names the head it
    // delivered on.
    const record = harness.store.activityRecords.get(out.activityRecordId);
    expect(record?.status).toBe('success');
    expect(record?.agentId).toBe(CATALOG_AGENT_IDS.system);
    expect(record?.deliveredSha).not.toBeNull();
    const stepKey = 'phase-2--default-phase-0--phase_planner/cycle-1';
    expect(record?.inputData?.['stepKey']).toBe(stepKey);
    const resultPath = stepFileRel(cr.crNumber, cr.slug, stepKey, RESULT_MD);
    const git = getGitService();
    const resultMd = await git.readFile(TEST_IDS.repositoryId, cr.id, resultPath);
    expect((await getProducedDocumentRepository().latest(cr.id, resultPath))?.content).toBe(
      resultMd,
    );
    expect(await git.readCommittedFile(cr.worktreePath, resultPath)).toBeNull();
    expect(parseVerdict(resultMd ?? '')).toEqual({
      outcome: 'completed',
      comments: 'Phase 2 of 3 (web-ui): 4 steps, rendered from plan.yaml',
    });
  });

  it('fails the step, with the reason, for a phase the plan has no entry for', async () => {
    await assignPhasePlanner(CATALOG_AGENT_IDS.system);
    const cr = await seedCrWithPlan();
    // A fourth phase row against a three-phase plan.
    const extra = await getPhaseService().create({
      changeRequestId: cr.id,
      phaseNumber: 4,
      phaseName: 'extra',
    });

    const out = await getActivityExecutor().execute({
      correlationId: `corr_${fakeUuid()}`,
      activityType: 'phase_planner',
      changeRequestId: cr.id,
      phaseId: extra.id,
      stepId: 'default-phase-0',
    });

    expect(out.result.status).toBe('failed');
    expect(out.result.errorMessage).toMatch(/phase 4 has no entry in .*plan\.yaml, which plans 3/);
    expect(harness.store.activityRecords.get(out.activityRecordId)?.status).toBe('failed');
  });

  it('refuses a stale model assignment before any model runs', async () => {
    addAgent(harness, DSH_ID, 'model');
    const model = { ran: false };
    (getAgentFactory() as FakeAgentFactory).registerCreator(
      'headless:dsh',
      (config) => new ModelProbe(config, model),
    );
    await assignPhasePlanner(DSH_ID);
    const cr = await seedCrWithPlan();

    const run = getActivityExecutor().execute({
      correlationId: `corr_${fakeUuid()}`,
      activityType: 'phase_planner',
      changeRequestId: cr.id,
      phaseId: phaseRow(cr.phaseIds, 1),
      stepId: 'default-phase-0',
    });

    await expect(run).rejects.toBeInstanceOf(AgentCannotWorkActivityError);
    await expect(run).rejects.toThrow(/'phase_planner' is a system activity/);
    expect(model.ran).toBe(false);
    const [record] = [...harness.store.activityRecords.values()];
    expect(record?.status).toBe('failed');
    expect(harness.store.agentSessions.size).toBe(0);
  });
});
