// A headless run takes its change request's frozen settings (_plans/settings-registry/
// settings-registry.md 5.1, design `research/5-per-run-contract-design.md` B6): `runContractActivity`
// resolves the contract through `contractForRun` with the FrozenSettings port, so the prompt's
// schema section, the submit tool and its gate all hold the cap the change request started with,
// and the plan it delivers renders at that cap.

import { planFileSchema } from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';
import { z } from 'zod';
import type { AgentConfig, AgentContext } from '../../../src/agent-execution/core/domain/agent.js';
import { agentConfigFromProfile } from '../../../src/agent-execution/core/domain/mapAgentToConfig.js';
import type { SessionToolContext } from '../../../src/agent-execution/core/ports/session-tools.js';
import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import {
  registerArtifactPersister,
  resetArtifactPersister,
} from '../../../src/change-requests/core/ports/ArtifactPersister.port.js';
import {
  registerStepCommentService,
  resetStepCommentService,
} from '../../../src/change-requests/core/ports/StepCommentService.port.js';
import type { ActivityHost } from '../../../src/change-requests/core/structured-contract/index.js';
import {
  getStructuredContract,
  resetStructuredContracts,
} from '../../../src/change-requests/core/structured-contract/index.js';
import { runContractActivity } from '../../../src/change-requests/infrastructure/agents/execution/contract-run.js';
import {
  registerDecisionMemory,
  resetDecisionMemory,
} from '../../../src/governance/core/ports/DecisionMemory.port.js';
import { MAX_DOES_ENTRIES } from '../../../src/platform/core/domain/settings/planning.js';
import {
  registerAuditEmitter,
  resetAuditEmitter,
} from '../../../src/platform/core/ports/AuditEmitter.port.js';
import {
  registerFrozenSettings,
  resetFrozenSettings,
} from '../../../src/platform/core/ports/FrozenSettings.port.js';
import { FakeArtifactPersister } from '../../../src/shared/core/ports/__fakes__/FakeArtifactPersister.js';
import { FakeAuditEmitter } from '../../../src/shared/core/ports/__fakes__/FakeAuditEmitter.js';
import { FakeDecisionMemory } from '../../../src/shared/core/ports/__fakes__/FakeDecisionMemory.js';
import { FakeFrozenSettings } from '../../../src/shared/core/ports/__fakes__/FakeFrozenSettings.js';
import {
  createInMemoryStore,
  type InMemoryStore,
} from '../../../src/shared/core/ports/__fakes__/store.js';
import { TestStepComments } from '../../_helpers/store-records.js';

const CR_ID = 'cr-1';
const RECORD_ID = 'record-1';

const AGENT_CONFIG: AgentConfig = agentConfigFromProfile('headless-dsh-qwen3-8', {
  id: 'agent-1',
  name: 'planner',
  type: 'claude_code',
});

function context(): AgentContext {
  return {
    correlationId: 'corr-1',
    activityType: 'release_planner',
    activityRecordId: RECORD_ID,
    changeRequestId: CR_ID,
    changeRequestNumber: 3,
    changeRequestTitle: 'Ledgerly payments',
    changeRequestSlug: 'ledgerly-payments',
    changeRequestBranch: 'feature/cr-3-ledgerly-payments',
    repositoryId: 'repo-1',
    repositoryName: 'rogo-mvp-test',
    worktreePath: '/nonexistent/worktree',
    crDocsDir: '/nonexistent/worktree/_rogo/change-requests/CR-3-ledgerly-payments',
    activityRole: 'planner',
    activityOutputShape: 'structured',
    structuredContract: 'release_plan@1',
    files: { requirements: null, design: null, plan: null, phasePlan: null },
    stepKey: 'release-plan/cycle-1',
    priorOutputs: {},
    stepParameters: {},
    decisionMemory: [],
    documents: null,
    reviewComments: [],
    history: '',
    phase: null,
    areas: null,
    agentConfig: AGENT_CONFIG,
  };
}

// A release plan whose one step's `does` holds `n` entries.
function planWith(n: number): Record<string, unknown> {
  return {
    summary: ['Take card payments.'],
    phases: [
      {
        id: 'P1',
        title: 'Take card payments',
        delivers: ['Card payments, end to end.'],
        // A phase that names code names its test (06's `phase_without_test`).
        files: [
          { path: 'src/payments.ts', status: 'new' },
          { path: 'src/payments.spec.ts', status: 'new' },
        ],
        after: [],
        beyondCode: [],
        satisfies: ['R1'],
        steps: [
          {
            id: 'S1',
            title: 'Add the payment operation',
            does: Array.from({ length: n }, (_, i) => `Action ${String(i + 1)}.`),
            files: ['src/payments.ts', 'src/payments.spec.ts'],
            doneMeans: ['A payment is recorded.'],
            after: [],
          },
        ],
      },
    ],
    documentConformance: [],
  };
}

const TOOL_CTX: SessionToolContext = {
  callId: 'call-1',
  emitEvent: () => {
    // Nothing here reads the events.
  },
  awaitOwnerAnswer: () => Promise.reject(new Error('headless')),
};

interface Seen {
  outputSchema: string;
  answers: string[];
  contractSchemaIsRegistered: boolean;
}

// A headless-like host: makes the given submit calls in one session, in order, as a host SDK
// hands them (keys the tool does not advertise stripped), and keeps what each was answered.
function scriptedHost(calls: readonly Record<string, unknown>[], seen: Seen): ActivityHost {
  return {
    async obtainSubmission({ session, spec, outputSchema }) {
      seen.outputSchema = outputSchema;
      seen.contractSchemaIsRegistered =
        spec.contract.schema === getStructuredContract('release_plan@1').schema;
      const tool = session.sessionTools.tools.find((t) => t.name === spec.contract.submitTool);
      if (tool === undefined) throw new Error('no submit tool');
      for (const call of calls) {
        try {
          await tool.handler(z.object(tool.inputSchema).parse(call), TOOL_CTX);
          seen.answers.push('accepted');
        } catch (error) {
          seen.answers.push(errorMessage(error));
        }
      }
      return { payload: session.state.submitted(), degraded: false };
    },
  };
}

// The `does` cap the section's JSON schema states.
function sectionDoesCap(section: string): unknown {
  const json = /```json\n([\s\S]*?)\n```/.exec(section)?.[1];
  if (json === undefined) throw new Error('no json block');
  const schema = JSON.parse(json) as {
    properties: {
      phases: { items: { properties: { steps: { items: { properties: { does: object } } } } } };
    };
  };
  return Reflect.get(
    schema.properties.phases.items.properties.steps.items.properties.does,
    'maxItems',
  );
}

let store: InMemoryStore;
let persister: FakeArtifactPersister;
let frozen: FakeFrozenSettings;

beforeEach(() => {
  resetStructuredContracts();
  registerActivityContracts();
  store = createInMemoryStore();
  store.activityRecords.set(RECORD_ID, {
    id: RECORD_ID,
    changeRequestId: CR_ID,
    phaseId: null,
    activityType: 'release_planner',
    agentId: null,
    status: 'running',
    attemptNumber: 1,
    maxAttempts: 3,
    inputData: null,
    outputData: null,
    errorMessage: null,
    correlationId: 'corr-1',
    startedAt: new Date(),
    completedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  persister = new FakeArtifactPersister(store);
  registerArtifactPersister(persister);
  registerStepCommentService(new TestStepComments(store));
  registerAuditEmitter(new FakeAuditEmitter());
  registerDecisionMemory(new FakeDecisionMemory());
  frozen = new FakeFrozenSettings();
  registerFrozenSettings(frozen);
});

afterEach(() => {
  resetArtifactPersister();
  resetStepCommentService();
  resetAuditEmitter();
  resetDecisionMemory();
  resetFrozenSettings();
  resetStructuredContracts();
});

// The `does` of the rendered plan.yaml's one step.
function renderedDoes(): string[] | undefined {
  const plan = persister.writtenArtifacts.find((a) =>
    a.artifact.relativePath.endsWith('/plan.yaml'),
  );
  if (plan === undefined) throw new Error('no plan.yaml written');
  return planFileSchema.parse(parseYaml(plan.artifact.content)).phases[0]?.steps[0]?.does;
}

describe('runContractActivity with a change request frozen at does = 6', () => {
  beforeEach(async () => {
    await frozen.record(CR_ID, { [MAX_DOES_ENTRIES.key]: 6 });
  });

  it('states 6 in the prompt, refuses 7, delivers 6 and renders plan.yaml with 6', async () => {
    const seen: Seen = { outputSchema: '', answers: [], contractSchemaIsRegistered: true };
    const outcome = await runContractActivity(
      context(),
      scriptedHost([planWith(7), planWith(6)], seen),
      'agent-1',
    );

    expect(sectionDoesCap(seen.outputSchema)).toBe(6);
    expect(seen.contractSchemaIsRegistered).toBe(false);
    expect(seen.answers[0]).toContain('phases.0.steps.0.does');
    expect(seen.answers[1]).toBe('accepted');
    expect(outcome.delivered).toBe(true);
    if (!outcome.delivered) return;
    const payload = outcome.output.payload as { phases: { steps: { does: string[] }[] }[] };
    expect(payload.phases[0]?.steps[0]?.does).toHaveLength(6);
    expect(renderedDoes()).toHaveLength(6);
  });
});

describe('runContractActivity for a change request with nothing frozen', () => {
  it('runs the registered contract at the default cap, 4', async () => {
    const seen: Seen = { outputSchema: '', answers: [], contractSchemaIsRegistered: false };
    const outcome = await runContractActivity(
      context(),
      scriptedHost([planWith(6), planWith(4)], seen),
      'agent-1',
    );

    expect(sectionDoesCap(seen.outputSchema)).toBe(4);
    expect(seen.contractSchemaIsRegistered).toBe(true);
    expect(seen.answers[0]).toContain('phases.0.steps.0.does');
    expect(seen.answers[1]).toBe('accepted');
    expect(outcome.delivered).toBe(true);
    expect(renderedDoes()).toHaveLength(4);
  });
});
