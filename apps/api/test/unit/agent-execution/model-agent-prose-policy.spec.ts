// The prose path of ClaudeCodeHeadlessAgent (model-agent.ts) — a document producer with no structured
// contract — runs READ-ONLY.
//
// The phase planner was the last live activity on it; it is a system activity
// since pipeline-efficiency #3 (plan.yaml's phase slice, rendered by code), and
// a model agent is refused on it before it starts (`core/assignments/runs-on.ts`).
// The path itself stays, so it is exercised here with a prose planner the
// registry does not declare.
//
// Its deliverable is its final message: the executor writes that under the CR
// docs folder (output-parsers), so the run never has a reason to change the
// tree. Every analysis contract declares `READ_ONLY_DISALLOWED_TOOLS`; the
// prose path used to hand the full developer surface instead, and one planner
// run `Write`-ed `phase-plan.md` to the worktree root beside the canonical
// copy — the phase committer's whole-tree commit then shipped the stray file
// in the PR (cr:test CR-7, dsh-plugin-harness Phase 4).

import { beforeEach, describe, expect, it } from 'vitest';
import type { AgentContext } from '../../../src/agent-execution/core/domain/agent.js';
import { agentConfigFromProfile } from '../../../src/agent-execution/core/domain/mapAgentToConfig.js';
import { registerSessionTracker } from '../../../src/agent-execution/core/ports/SessionTracker.port.js';
import { ClaudeCodeHeadlessAgent } from '../../../src/agent-execution/infrastructure/agents/model-agent.js';
import { registerActivityHeartbeat } from '../../../src/change-requests/core/ports/ActivityHeartbeat.port.js';
import type { IPromptResolver } from '../../../src/change-requests/core/ports/PromptResolver.port.js';
import { READ_ONLY_DISALLOWED_TOOLS } from '../../../src/change-requests/core/structured-contract/read-only-tools.js';
import { FakeActivityHeartbeat } from '../../../src/shared/core/ports/__fakes__/FakeActivityHeartbeat.js';
import { FakeClaudeCodeRunner } from '../../../src/shared/core/ports/__fakes__/FakeClaudeCodeRunner.js';
import { FakeSessionTracker } from '../../../src/shared/core/ports/__fakes__/FakeSessionTracker.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';

const config = agentConfigFromProfile('headless-dsh-qwen3-8', {
  id: 'a',
  name: 'a',
  type: 'model',
});

const prompts = {
  resolveWithMeta: () =>
    Promise.resolve({
      text: 'plan the phase',
      promptHash: 'sha256:000000000000',
      templateSha: '0000000000000000000000000000000000000000',
      source: 'global',
    }),
} as unknown as IPromptResolver;

function plannerContext(): AgentContext {
  return {
    correlationId: 'corr-1',
    // Not a registered type: any registered prose planner would now be a
    // system activity, which no model agent may run.
    activityType: 'prose_planner_fixture',
    activityRecordId: 'rec-1',
    changeRequestId: 'cr-1',
    changeRequestNumber: 7,
    changeRequestTitle: 'Refresh README status stamp',
    changeRequestSlug: 'refresh-readme-status-stamp',
    changeRequestBranch: 'feature/cr-7-refresh-readme-status-stamp',
    repositoryId: 'repo-1',
    repositoryName: 'repo',
    worktreePath: '/wt',
    crDocsDir: '/wt/_rogo/change-requests/CR-7-refresh-readme-status-stamp',
    activityRole: 'planner',
    activityOutputShape: 'document',
    structuredContract: null,
    stepKey: 'default-phase-0--prose_planner_fixture/cycle-1',
    priorOutputs: {},
    stepParameters: {},
    decisionMemory: [],
    documents: null,
    files: { requirements: null, design: null, plan: null, phasePlan: null },
    reviewComments: [],
    history: '',
    phase: null,
    areas: null,
    agentConfig: config,
  };
}

describe('model-agent — prose document producers', () => {
  beforeEach(() => {
    registerSessionTracker(new FakeSessionTracker(createInMemoryStore()));
    registerActivityHeartbeat(new FakeActivityHeartbeat());
  });

  it('runs a prose document producer with the read-only denial list', async () => {
    const runner = new FakeClaudeCodeRunner(() => ({
      finalText: '# Phase 1 — Add/refresh README Status section\n\n## File: `README.md`\n',
    }));
    const agent = new ClaudeCodeHeadlessAgent(config, prompts, runner);

    const result = await agent.execute(plannerContext());

    expect(result.status).toBe('success');
    const params = runner.calls[0];
    expect(params?.disallowedTools).toEqual(READ_ONLY_DISALLOWED_TOOLS);
    // The read surface is untouched — the planner still opens the files it plans.
    expect(params?.tools).toContain('Read');
    expect(params?.tools).toContain('Grep');
    // …and the artifact lands where the gatherer reads, never at the root.
    expect(result.artifacts.map((a) => a.relativePath)).toEqual([
      '_rogo/change-requests/CR-7-refresh-readme-status-stamp/phase-plan.md',
    ]);
  });
});
