import type { CompletionAssessment } from '@rogo/api-schemas';
import type { AgentContext } from '../../src/agent-execution/core/domain/agent.js';
import { agentConfigFromProfile } from '../../src/agent-execution/core/domain/mapAgentToConfig.js';
import { completionHandoffFor } from './completion-handoff.js';

/** Synthetic stored shape, never customer content. Grow successful detail independently of actions. */
export function largeCompletionOutput(bytes = 1_960_000) {
  const base = completionHandoffFor('planner-accepted', {}).assessment;
  const evidence = base.evidence?.[0];
  if (evidence === undefined) throw new Error('fixture evidence missing');
  const assessment: CompletionAssessment = {
    ...base,
    eligible: true,
    unresolved: [],
    advisory: [],
    evidence: [{ ...evidence, state: 'proved', reason: 'historical-proof:'.padEnd(bytes, 'x') }],
  };
  return {
    shape: 'structured',
    contractId: 'release_plan@1',
    identity: { side: 'doer' },
    payload: { rationale: 'design-constraint-sentinel' },
    completion: { assessments: [assessment], current: assessment.inputDigest },
  };
}

export function developerContext(over: Partial<AgentContext> = {}): AgentContext {
  return {
    correlationId: 'corr',
    activityType: 'developer',
    activityRecordId: 'own',
    changeRequestId: 'cr',
    changeRequestNumber: 16,
    changeRequestTitle: 'Prompt fixture',
    changeRequestSlug: 'prompt-fixture',
    changeRequestBranch: 'cr-16',
    repositoryId: 'repo',
    repositoryName: 'fixture',
    worktreePath: '/wt',
    crDocsDir: '/wt/_rogo/change-requests/CR-16-prompt-fixture',
    activityRole: 'coder',
    activityOutputShape: 'structured',
    structuredContract: null,
    stepKey: 'developer/1',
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
      id: 'agent',
      name: 'agent',
      type: 'model',
    }),
    ...over,
    ...(over.priorOutputs === undefined || over.upstreamRead !== undefined
      ? {}
      : {
          upstreamRead: {
            levelDoers: new Set(Object.keys(over.priorOutputs)),
            deliveries: new Map(
              Object.entries(over.priorOutputs).map(([type, output]) => [
                type,
                { recordId: `${type}-accepted`, output },
              ]),
            ),
          },
        }),
  };
}
