// A look-only run on a link that cannot hold one works in its own copy of the worktree
// (_plans/subscription-fallback/codex-look-only-steps.md): its `cwd` is the copy. That holds only
// while the prompt names no absolute path into the CR worktree — a path there would send the run
// past its copy into the worktree its siblings read. Every look-only contract's user message is
// built here with every document and scope it can carry, and must name the worktree by relative
// paths only.

import { beforeAll, describe, expect, it } from 'vitest';
import type { AgentContext } from '../../../src/agent-execution/core/domain/agent.js';
import { agentConfigFromProfile } from '../../../src/agent-execution/core/domain/mapAgentToConfig.js';
import { ACTIVITY_TYPES } from '../../../src/change-requests/core/activities/activity-types.js';
import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import {
  getStructuredContract,
  listStructuredContracts,
} from '../../../src/change-requests/core/structured-contract/index.js';
import { buildUserMessage } from '../../../src/change-requests/infrastructure/agents/execution/output-parsers.js';

const WORKTREE = '/data/source/acme/app/_repos/app-worktrees/cr-3-record-payments';

beforeAll(() => {
  registerActivityContracts();
});

function context(activityType: string, structuredContract: string): AgentContext {
  return {
    correlationId: 'corr-1',
    activityType,
    activityRecordId: 'rec-1',
    changeRequestId: 'cr-3',
    changeRequestNumber: 3,
    changeRequestTitle: 'Record payments against invoices',
    changeRequestSlug: 'record-payments',
    changeRequestBranch: 'feature/cr-3-record-payments',
    repositoryId: 'repo-1',
    repositoryName: 'app',
    worktreePath: WORKTREE,
    crDocsDir: `${WORKTREE}/_rogo/change-requests/CR-3-record-payments`,
    activityRole: 'reviewer',
    activityOutputShape: 'structured',
    structuredContract,
    stepKey: 'step-1/cycle-1',
    priorOutputs: {},
    stepParameters: {},
    decisionMemory: [],
    documents: null,
    files: {
      requirements: '# Requirements',
      design: '# Design',
      plan: 'phases: []',
      phasePlan: '# Phase',
      assessmentDocs: ['_rogo/change-requests/CR-3-record-payments/assessment/summary.md'],
      designDocs: ['_rogo/change-requests/CR-3-record-payments/design/design.md'],
      readScope: ['src/payments/record.ts'],
    },
    reviewComments: [],
    history: '',
    phase: null,
    areas: null,
    agentConfig: agentConfigFromProfile('headless-codex-gpt-6-1-sol', {
      id: 'a',
      name: 'a',
      type: 'model',
    }),
  };
}

describe('a look-only step’s prompt', () => {
  it('names the CR worktree by relative paths only', () => {
    // The pipeline's contracts, the ones an agent runs with the executor's copy.
    const registered = new Set(listStructuredContracts().map((c) => c.id));
    const checked = ACTIVITY_TYPES.flatMap((def) => {
      const id = def.structuredContract;
      return typeof id !== 'string' || !registered.has(id)
        ? []
        : [{ type: def.type, contract: id }];
    }).filter(({ contract }) => getStructuredContract(contract).writesWorktree !== true);
    expect(checked.length).toBeGreaterThan(5);
    for (const { type, contract } of checked) {
      expect(buildUserMessage(context(type, contract)), type).not.toContain(WORKTREE);
    }
  });
});
