// A redo's instructions reach the step (_plans/initiatives-and-epics/detailed-design-stage4.md,
// 9a "The instructions reach the step"): the gatherer hands them to the redone step's first
// cycle and to nothing later, and the prompt shows them as "## Redo instructions from <person>"
// beside the review comments. The same user message is a hosted session's seed and a VS Code
// step's `instructions.md` (`human-loop.buildPromptSeed`), so every host gets them.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AgentContext, AgentResult } from '../../../src/agent-execution/core/domain/agent.js';
import { agentConfigFromProfile } from '../../../src/agent-execution/core/domain/mapAgentToConfig.js';
import { getAgentFactory } from '../../../src/agent-execution/core/ports/AgentFactory.port.js';
import { getActivityExecutor } from '../../../src/change-requests/core/ports/ActivityExecutor.port.js';
import { getRedoRequests } from '../../../src/change-requests/core/ports/RedoRequests.port.js';
import {
  buildUserMessage,
  userMessageSections,
} from '../../../src/change-requests/infrastructure/agents/execution/output-parsers.js';
import type { FakeAgentFactory } from '../../../src/shared/core/ports/__fakes__/FakeAgentFactory.js';
import { fakeUuid } from '../../../src/shared/core/ports/__fakes__/store.js';
import { createCrWithBranch } from '../../_helpers/change-requests.js';
import { buildTestApp, resetAllPorts, TEST_IDS } from '../../integration/_setup.js';

function ctx(over: Partial<AgentContext> = {}): AgentContext {
  return {
    correlationId: 'corr-1',
    activityType: 'solution_architect',
    activityRecordId: 'rec-1',
    changeRequestId: 'cr-1',
    changeRequestNumber: 1,
    changeRequestTitle: 'Title',
    changeRequestSlug: 'title',
    changeRequestBranch: 'feature/cr-1-title',
    repositoryId: 'repo-1',
    repositoryName: 'repo',
    worktreePath: '/wt',
    crDocsDir: '/wt/_rogo/change-requests/CR-1-title',
    activityRole: 'designer',
    activityOutputShape: 'document',
    structuredContract: null,
    stepKey: 'default-cr-2--solution_architect/cycle-1',
    priorOutputs: {},
    stepParameters: {},
    decisionMemory: [],
    documents: null,
    files: { requirements: null, design: null, plan: null, phasePlan: null },
    reviewComments: [],
    history: '',
    phase: null,
    areas: null,
    agentConfig: agentConfigFromProfile('headless-dsh-qwen3-8', {
      id: 'a',
      name: 'a',
      type: 'model',
    }),
    ...over,
  };
}

describe('the prompt', () => {
  it('shows the instructions under who asked, before the review comments', () => {
    const sections = userMessageSections(
      ctx({
        redoInstructions: { number: 2, from: 'auth0|ada', text: 'Name the failure modes.' },
        reviewComments: ['[cycle 1][design_review_l1] too thin'],
      }),
    );
    const names = sections.map((s) => s.name);
    expect(names.indexOf('redo_instructions')).toBe(names.indexOf('review_comments') - 1);
    expect(sections.find((s) => s.name === 'redo_instructions')?.text).toBe(
      '## Redo instructions from auth0|ada\n\nName the failure modes.',
    );
  });

  it('has no such section without them', () => {
    expect(buildUserMessage(ctx())).not.toContain('Redo instructions');
  });
});

async function appliedRedo(crId: string, stepKey: string, stepIndex: number): Promise<void> {
  const redo = await getRedoRequests().create({
    changeRequestId: crId,
    stepIndex,
    phaseId: null,
    stepKey,
    label: 'Design review',
    instructions: 'Check the failure modes.',
    updateBase: false,
    replaces: {},
    requestedBy: 'tester',
  });
  await getRedoRequests().stamp(redo.id, {
    appliedAt: new Date(Date.now() - 1000),
    outcome: 'applied',
  });
}

// Runs one activity as a gate step runs it and returns the context the agent was handed.
async function contextOf(
  crId: string,
  activityType: string,
  stepId: string,
  cycle: number,
): Promise<AgentContext | undefined> {
  let seen: AgentContext | undefined;
  (getAgentFactory() as FakeAgentFactory).registerCreator('null', () => ({
    execute: (context): Promise<AgentResult> => {
      seen = context;
      return Promise.resolve({
        status: 'success',
        outputData: { shape: 'auto_approved', summary: 's', reason: 'r' },
        artifacts: [],
      });
    },
  }));
  await getActivityExecutor().execute({
    correlationId: `corr_${fakeUuid()}`,
    activityType,
    changeRequestId: crId,
    stepId,
    cycle,
  });
  return seen;
}

describe('the gatherer gives them to the first cycle only', () => {
  beforeEach(() => {
    buildTestApp();
  });
  afterEach(() => {
    resetAllPorts();
  });

  it('each of the gate’s cycle-1 validators, not the producer’s revise, not a later step', async () => {
    const cr = await createCrWithBranch(
      { repositoryId: TEST_IDS.repositoryId, title: 'Redo the review', requirements: '# r\n' },
      'tester',
    );
    await appliedRedo(cr.id, 'default-cr-3--', 3);

    for (const validator of ['design_review_l1', 'design_review_security']) {
      const seen = await contextOf(cr.id, validator, 'default-cr-3', 1);
      expect(seen?.redoInstructions).toEqual({
        number: 1,
        from: 'tester',
        text: 'Check the failure modes.',
      });
    }
    expect(
      (await contextOf(cr.id, 'solution_architect', 'default-cr-3', 2))?.redoInstructions,
    ).toBeUndefined();
    expect(
      (await contextOf(cr.id, 'design_review_l1', 'default-cr-3', 2))?.redoInstructions,
    ).toBeUndefined();
    expect(
      (await contextOf(cr.id, 'planning_triage', 'default-cr-4', 1))?.redoInstructions,
    ).toBeUndefined();
  });
});
