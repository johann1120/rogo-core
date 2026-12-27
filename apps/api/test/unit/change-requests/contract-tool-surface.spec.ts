// What the model can CALL, not what it can call without a prompt.
//
// `allowedTools` never restricted anything — the SDK defines it as "auto-allowed
// WITHOUT PROMPTING", and says outright: "To restrict which tools are available,
// use the `tools` option instead." Every read-only contract declared
// `allowedTools: [submit, Read, Grep, Glob]` meaning "these and nothing else",
// and got "these four never prompt, everything else still loaded". Under
// headless `bypassPermissions` nothing prompts anyway, so Bash/Write/Edit were
// live in an activity that exists to read.
//
// `tools` is the option that removes them. These tests pin that every registered
// contract ships a built-in surface that excludes the write/execute tools, and
// that a headless run hands the runner that surface instead of computing and
// dropping it.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { AgentConfig, AgentContext } from '../../../src/agent-execution/core/domain/agent.js';
import { agentConfigFromProfile } from '../../../src/agent-execution/core/domain/mapAgentToConfig.js';
import {
  registerSessionTracker,
  resetSessionTracker,
} from '../../../src/agent-execution/core/ports/SessionTracker.port.js';
import { ClaudeCodeHeadlessAgent } from '../../../src/agent-execution/infrastructure/agents/model-agent.js';
import { CR_REVIEW_CONTRACT_ID } from '../../../src/change-requests/core/activities/cr-reviewer/tools.js';
import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import { designReadyQuestions } from '../../../src/change-requests/core/activities/solution-design/ready-questions.js';
import type { SubmitDesignInput } from '../../../src/change-requests/core/activities/solution-design/schema.js';
import { askPersonFor } from '../../../src/change-requests/core/human-loop/asks/ask-person-for.js';
import { ASK_PERSON_TOOL } from '../../../src/change-requests/core/human-loop/asks/tool.js';
import {
  registerActivityHeartbeat,
  resetActivityHeartbeat,
} from '../../../src/change-requests/core/ports/ActivityHeartbeat.port.js';
import {
  registerArtifactPersister,
  resetArtifactPersister,
} from '../../../src/change-requests/core/ports/ArtifactPersister.port.js';
import {
  registerStepCommentService,
  resetStepCommentService,
} from '../../../src/change-requests/core/ports/StepCommentService.port.js';
import {
  registerCrRunTools,
  resetCrRunTools,
} from '../../../src/change-requests/core/run-tools/registry.js';
import {
  buildSubmitTool,
  builtInTools,
} from '../../../src/change-requests/core/structured-contract/build-config.js';
import { completionContextOf } from '../../../src/change-requests/core/structured-contract/completion/completion-context.js';
import {
  type ActivityHost,
  createEngine,
  DraftState,
  type EngineRunContext,
  getStructuredContract,
  type StructuredContract,
  toolWireName,
} from '../../../src/change-requests/core/structured-contract/index.js';
import { READ_ONLY_DISALLOWED_TOOLS } from '../../../src/change-requests/core/structured-contract/read-only-tools.js';
import { listStructuredContracts } from '../../../src/change-requests/core/structured-contract/registry.js';
import { runToolTable } from '../../../src/infrastructure/run-tools.js';
import { defaultHeadlessRunCaps } from '../../../src/platform/core/domain/settings/headless-limits.js';
import {
  registerAuditEmitter,
  resetAuditEmitter,
} from '../../../src/platform/core/ports/AuditEmitter.port.js';
import {
  registerFrozenSettings,
  resetFrozenSettings,
} from '../../../src/platform/core/ports/FrozenSettings.port.js';
import { FakeActivityHeartbeat } from '../../../src/shared/core/ports/__fakes__/FakeActivityHeartbeat.js';
import { FakeArtifactPersister } from '../../../src/shared/core/ports/__fakes__/FakeArtifactPersister.js';
import { FakeAuditEmitter } from '../../../src/shared/core/ports/__fakes__/FakeAuditEmitter.js';
import { FakeClaudeCodeRunner } from '../../../src/shared/core/ports/__fakes__/FakeClaudeCodeRunner.js';
import { FakeFrozenSettings } from '../../../src/shared/core/ports/__fakes__/FakeFrozenSettings.js';
import { FakePromptResolver } from '../../../src/shared/core/ports/__fakes__/FakePromptResolver.js';
import { FakeSessionTracker } from '../../../src/shared/core/ports/__fakes__/FakeSessionTracker.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';
import { specRunTools } from '../../_helpers/run-tools.js';
import { TestPersonAsks } from '../../_helpers/store-asks.js';
import { TestStepComments } from '../../_helpers/store-records.js';

describe('builtInTools', () => {
  it('keeps built-in names and drops hosted mcp__ wire names', () => {
    expect(builtInTools(['mcp__design_triage__submit', 'Read', 'Grep', 'Glob'])).toEqual([
      'Read',
      'Grep',
      'Glob',
    ]);
  });

  it('returns an empty surface when a contract offers only hosted tools', () => {
    expect(builtInTools(['mcp__x__submit', 'mcp__x__record'])).toEqual([]);
  });
});

describe('every registered contract', () => {
  registerActivityContracts();
  const contracts = listStructuredContracts();

  it('registers at least one contract (guards against a vacuous sweep)', () => {
    expect(contracts.length).toBeGreaterThan(0);
  });

  for (const contract of contracts) {
    it(`${contract.id}: its built-in surface matches its declared posture`, () => {
      const surface = builtInTools(contract.allowedTools);
      if (contract.writesWorktree === true) {
        // The one writing contract (the developer). Its deliverable IS the
        // worktree, so the surface it needs is the point — but it is still a
        // NAMED set: the tools that hand a headless agent the open internet or
        // a fan-out of subagents stay off it.
        expect(surface).toContain('Write');
        expect(surface).toContain('Edit');
        expect(surface).toContain('Bash');
        for (const unreachable of ['Task', 'WebFetch', 'WebSearch']) {
          expect(surface).not.toContain(unreachable);
        }
        return;
      }
      // A tool absent from `tools` is never loaded, so this is the real gate —
      // the denylist below is belt-and-braces on top of it.
      for (const dangerous of READ_ONLY_DISALLOWED_TOOLS) {
        expect(surface).not.toContain(dangerous);
      }
    });
  }
});

const RECORD_ID = 'rec-surface';

// A headless run of a real read-only contract, the runner answering without a submit: what it
// was handed is all this asks.
function surfaceContext(): AgentContext {
  return {
    correlationId: 'corr-surface',
    activityType: 'cr_reviewer',
    activityRecordId: RECORD_ID,
    changeRequestId: 'cr-surface',
    changeRequestNumber: 4,
    changeRequestTitle: 'Read only',
    changeRequestSlug: 'read-only',
    changeRequestBranch: 'feature/cr-4-read-only',
    repositoryId: 'repo-1',
    repositoryName: 'sample-repo',
    worktreePath: '/nonexistent/worktree',
    crDocsDir: '/nonexistent/worktree/_rogo/change-requests/CR-4-read-only',
    activityRole: 'reviewer',
    activityOutputShape: 'structured',
    structuredContract: CR_REVIEW_CONTRACT_ID,
    files: { requirements: null, design: null, plan: null, phasePlan: null },
    stepKey: 'cr-review/cycle-1',
    priorOutputs: {},
    stepParameters: {},
    decisionMemory: [],
    documents: null,
    reviewComments: [],
    history: '',
    phase: null,
    areas: null,
    agentConfig: SURFACE_AGENT,
  };
}

const SURFACE_AGENT: AgentConfig = agentConfigFromProfile('headless-dsh-qwen3-8', {
  id: 'agent-surface',
  name: 'surface-agent',
  type: 'model',
});

describe('the runner receives the surface', () => {
  beforeEach(() => {
    registerCrRunTools(runToolTable());
    const store = createInMemoryStore();
    store.activityRecords.set(RECORD_ID, {
      id: RECORD_ID,
      changeRequestId: 'cr-surface',
      phaseId: null,
      activityType: 'cr_reviewer',
      agentId: null,
      status: 'running',
      attemptNumber: 1,
      maxAttempts: 3,
      inputData: null,
      outputData: null,
      errorMessage: null,
      correlationId: 'corr-surface',
      startedAt: new Date(),
      completedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    registerArtifactPersister(new FakeArtifactPersister(store));
    registerStepCommentService(new TestStepComments(store));
    registerAuditEmitter(new FakeAuditEmitter());
    registerSessionTracker(new FakeSessionTracker(store));
    registerActivityHeartbeat(new FakeActivityHeartbeat());
    registerFrozenSettings(new FakeFrozenSettings());
    registerActivityContracts();
  });

  afterEach(() => {
    resetCrRunTools();
    resetArtifactPersister();
    resetStepCommentService();
    resetAuditEmitter();
    resetSessionTracker();
    resetActivityHeartbeat();
    resetFrozenSettings();
  });

  it('a headless run of a read-only contract hands the runner its built-in surface as `tools`', async () => {
    const contract = getStructuredContract(CR_REVIEW_CONTRACT_ID);
    const runner = new FakeClaudeCodeRunner(() => ({ finalText: 'no submit' }));
    await new ClaudeCodeHeadlessAgent(SURFACE_AGENT, new FakePromptResolver(), runner).execute(
      surfaceContext(),
    );

    const params = runner.calls[0];
    expect(params?.tools).toEqual(builtInTools(contract.allowedTools));
    expect(params?.tools).toEqual(['Read', 'Grep', 'Glob']);
    // The two are NOT interchangeable: allowedTools still carries the wire name
    // (so the hosted submit never prompts), tools never does.
    expect(params?.allowedTools).toContain(toolWireName(contract.serverName, contract.submitTool));
  });
});

// ── ask_person (_plans/mvp-rework/05-asking-the-person.md) ───────────────────

const ASK_SERVER = 'rogo_ask_surface';
const ASK_SUBMIT = 'submit_ask_surface';
const askSchema = z.object({ note: z.string() });

function askContract(): StructuredContract<z.infer<typeof askSchema>, Record<string, never>> {
  return {
    id: 'ask_surface@1',
    activityType: 'ask_surface',
    serverName: ASK_SERVER,
    submitTool: ASK_SUBMIT,
    schema: askSchema,
    buildTools: (input) => {
      const state = new DraftState<z.infer<typeof askSchema>>('ask_surface@1');
      return {
        sessionTools: {
          serverName: ASK_SERVER,
          tools: [
            buildSubmitTool({
              contract: { schema: askSchema, submitTool: ASK_SUBMIT },
              description: 'Submit.',
              inputSchemaShape: askSchema.shape,
              activityRecordId: input.activityRecordId,
              persister: input.persister,
              state,
            }),
          ],
        },
        state,
      };
    },
    buildGateContext: () => Promise.resolve({}),
    gate: () => null,
    render: () => [],
    scenarios: ['minimal'],
    nullPayload: () => ({ note: 'n' }),
    toOutput: (payload) => ({
      shape: 'structured',
      summary: 's',
      contractId: 'ask_surface@1',
      payload,
      documents: [],
    }),
    allowedTools: [toolWireName(ASK_SERVER, ASK_SUBMIT), 'Read'],
    disallowedTools: ['Write'],
  };
}

// A host that can deliver an ask the given way, or none.
function host(personAsk?: 'end_attempt' | 'in_session'): ActivityHost {
  return {
    obtainSubmission: () => Promise.resolve({ payload: undefined, degraded: false }),
    ...(personAsk !== undefined && { personAsk }),
  };
}

const ASK_RUN = { maxPerStep: 3, askedSoFar: 0, priorItems: [], judgeDeadlineMs: 1000 };

function askContext(over: Partial<EngineRunContext> = {}): EngineRunContext {
  return {
    activityRecordId: 'rec-ask',
    changeRequestId: 'cr-ask',
    phaseId: null,
    planPhaseId: null,
    activityType: 'solution_architect',
    crNumber: 1,
    crSlug: 'ask',
    crTitle: 'Ask',
    worktreePath: '/nonexistent/worktree',
    crDocsDir: '/nonexistent/worktree/_rogo/change-requests/CR-1-ask',
    stepKey: 'design--solution_architect/cycle-1',
    priorOutputs: {},
    stepParameters: {},
    documents: null,
    today: '2026-10-19',
    agentId: 'agent-1',
    ...over,
  };
}

const tellsToAsk = (texts: readonly string[]) =>
  texts.every((text) => text.includes('`ask_person`'));
const tellsToWrite = (texts: readonly string[]) =>
  texts.every(
    (text) =>
      !text.includes('ask_person') &&
      text.includes('You cannot ask the owner from this seat') &&
      text.includes('the consolidator'),
  );

describe('ask_person on the contract’s own server', () => {
  const store = createInMemoryStore();
  store.activityRecords.set('rec-ask', {
    id: 'rec-ask',
    changeRequestId: 'cr-ask',
    phaseId: null,
    activityType: 'solution_architect',
    agentId: null,
    status: 'running',
    attemptNumber: 1,
    maxAttempts: 3,
    inputData: null,
    outputData: null,
    errorMessage: null,
    correlationId: 'corr-ask',
    startedAt: new Date(),
    completedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  const engine = createEngine({
    ...specRunTools(),
    persister: new FakeArtifactPersister(store),
    comments: new TestStepComments(store),
    audit: new FakeAuditEmitter(),
    personAsks: { store: new TestPersonAsks() },
  });
  const wire = toolWireName(ASK_SERVER, ASK_PERSON_TOOL);
  const offered = async (h: ActivityHost, context: EngineRunContext) => {
    const prepared = await engine.prepare(
      { contract: askContract(), activityRole: 'designer' },
      h,
      context,
    );
    return {
      tool: prepared.session.sessionTools.tools.some((t) => t.name === ASK_PERSON_TOOL),
      allowed: prepared.session.allowedTools.includes(wire),
      latch: prepared.session.personAsk !== undefined,
    };
  };

  it('is offered when the run may ask and the host can deliver an ask', async () => {
    expect(await offered(host('end_attempt'), askContext({ askPerson: ASK_RUN }))).toEqual({
      tool: true,
      allowed: true,
      latch: true,
    });
    expect((await offered(host('in_session'), askContext({ askPerson: ASK_RUN }))).tool).toBe(true);
  });

  it('is never offered when the type is not listed, the host cannot deliver, or to a panel member', async () => {
    const none = { tool: false, allowed: false, latch: false };
    expect(await offered(host('end_attempt'), askContext())).toEqual(none);
    expect(await offered(host(), askContext({ askPerson: ASK_RUN }))).toEqual(none);
    expect(
      await offered(
        host('end_attempt'),
        askContext({ askPerson: ASK_RUN, panel: { role: 'member', key: 'm1' } as never }),
      ),
    ).toEqual(none);
  });

  const DESIGN = {
    risks: [{ id: 'RK1', risk: 'The list is lost after Close' }],
    assumptions: {
      none: false,
      items: [{ assumption: 'Clear can be spoken', insteadOfAsking: 'Can Clear be spoken?' }],
    },
  } as unknown as SubmitDesignInput;
  const asked = async (h: ActivityHost, context: EngineRunContext) => {
    const contract = askContract();
    const prepared = await engine.prepare({ contract, activityRole: 'designer' }, h, context);
    const { run } = completionContextOf(
      { ...prepared, spec: { contract, activityRole: 'designer' }, context },
      { trigger: 'end_turn', limits: defaultHeadlessRunCaps() },
    );
    const texts = designReadyQuestions(DESIGN, { canAsk: run.canAskPerson === true }).map(
      (question) => question.text,
    );
    return { bound: prepared.session.personAsk !== undefined, canAsk: run.canAskPerson, texts };
  };
  it('a seat with the tool is told to ask the owner with it', async () => {
    const seat = await asked(host('end_attempt'), askContext({ askPerson: ASK_RUN }));
    expect(seat).toMatchObject({ bound: true, canAsk: true });
    expect(seat.texts).toHaveLength(2);
    expect(tellsToAsk(seat.texts)).toBe(true);
  });

  it('a panel member, which never has the tool, is told to write the question in its delivery', async () => {
    const seat = await asked(
      host('end_attempt'),
      askContext({ askPerson: ASK_RUN, panel: { role: 'member', key: 'm1' } as never }),
    );
    expect(seat).toMatchObject({ bound: false, canAsk: false });
    expect(tellsToWrite(seat.texts)).toBe(true);
  });

  it('an activity not listed, or a host that cannot deliver an ask, is told the same', async () => {
    for (const seat of [
      await asked(host('end_attempt'), askContext()),
      await asked(host(), askContext({ askPerson: ASK_RUN })),
    ]) {
      expect(seat).toMatchObject({ bound: false, canAsk: false });
      expect(tellsToWrite(seat.texts)).toBe(true);
    }
  });

  it('a step that spent its asks keeps the tool and is told to write the question', async () => {
    const seat = await asked(
      host('end_attempt'),
      askContext({ askPerson: { ...ASK_RUN, askedSoFar: 3 } }),
    );
    expect(seat).toMatchObject({ bound: true, canAsk: false });
    expect(tellsToWrite(seat.texts)).toBe(true);
  });

  it('a resumed turn with asks left is told to ask', async () => {
    const seat = await asked(
      host('end_attempt'),
      askContext({ askPerson: { ...ASK_RUN, askedSoFar: 1 } }),
    );
    expect(seat).toMatchObject({ bound: true, canAsk: true });
    expect(tellsToAsk(seat.texts)).toBe(true);
  });

  it('the frozen list decides: a listed type with a cap above 0, never a member’s seat', () => {
    const frozen = {
      'workflow.askPerson.activities': ['solution_architect'],
      'workflow.askPerson.maxPerStep': 2,
    };
    expect(askPersonFor(frozen, 'solution_architect', { member: false })).toEqual({
      maxPerStep: 2,
      judgeDeadlineMs: 120_000,
      judgeMaxAttempts: 3,
      judgeMaxFallbacks: 2,
      judgeSlotWaitMs: 3000,
    });
    expect(askPersonFor(frozen, 'developer', { member: false })).toBeNull();
    expect(askPersonFor(frozen, 'solution_architect', { member: true })).toBeNull();
    expect(
      askPersonFor({ ...frozen, 'workflow.askPerson.maxPerStep': 0 }, 'solution_architect', {
        member: false,
      }),
    ).toBeNull();
    // A change request with no snapshot asks nothing: the list's default is empty.
    expect(askPersonFor({}, 'solution_architect', { member: false })).toBeNull();
  });
});
