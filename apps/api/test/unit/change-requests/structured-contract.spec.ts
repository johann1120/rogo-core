// Design-stage machinery §1 — the structured-contract mechanism.
//
// Everything here runs through registered fakes at the port boundaries: no
// Postgres, no Temporal, no SDK, no credentials. The "model" is scripted by
// FakeClaudeCodeRunner.invokeTool (§2.5), so the deny → repair → submit loop
// exercised here is the SAME wire contract production runs.

import type { SubmitRejection } from '@rogo/api-schemas';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { AgentConfig, AgentContext } from '../../../src/agent-execution/core/domain/agent.js';
import { agentConfigFromProfile } from '../../../src/agent-execution/core/domain/mapAgentToConfig.js';
import {
  registerSessionTracker,
  resetSessionTracker,
} from '../../../src/agent-execution/core/ports/SessionTracker.port.js';
import { ClaudeCodeHeadlessAgent } from '../../../src/agent-execution/infrastructure/agents/model-agent.js';
import { NullAgent } from '../../../src/agent-execution/infrastructure/agents/null-agent.js';
import {
  registerActivityHeartbeat,
  resetActivityHeartbeat,
} from '../../../src/change-requests/core/ports/ActivityHeartbeat.port.js';
import {
  getArtifactPersister,
  registerArtifactPersister,
  resetArtifactPersister,
} from '../../../src/change-requests/core/ports/ArtifactPersister.port.js';
import {
  registerStepCommentService,
  resetStepCommentService,
} from '../../../src/change-requests/core/ports/StepCommentService.port.js';
import type {
  ContractScenario,
  StructuredContract,
} from '../../../src/change-requests/core/structured-contract/index.js';
import {
  buildSubmitTool,
  composeContractSession,
  DraftState,
  getStructuredContract,
  registerStructuredContract,
  resetStructuredContracts,
  toolWireName,
  warnOnRetryLoop,
} from '../../../src/change-requests/core/structured-contract/index.js';
import { getLogger } from '../../../src/logger.js';
import {
  registerAuditEmitter,
  resetAuditEmitter,
} from '../../../src/platform/core/ports/AuditEmitter.port.js';
import { FakeActivityHeartbeat } from '../../../src/shared/core/ports/__fakes__/FakeActivityHeartbeat.js';
import { FakeArtifactPersister } from '../../../src/shared/core/ports/__fakes__/FakeArtifactPersister.js';
import { FakeAuditEmitter } from '../../../src/shared/core/ports/__fakes__/FakeAuditEmitter.js';
import { FakeClaudeCodeRunner } from '../../../src/shared/core/ports/__fakes__/FakeClaudeCodeRunner.js';
import { FakePromptResolver } from '../../../src/shared/core/ports/__fakes__/FakePromptResolver.js';
import { FakeSessionTracker } from '../../../src/shared/core/ports/__fakes__/FakeSessionTracker.js';
import type { InMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';
import { TestStepComments } from '../../_helpers/store-records.js';

// ── A minimal contract, standing in for the real design-stage ones ──────────
// Shaped exactly like the ones activity-design-triage.md specifies (a submit
// tool, a coherence rule beyond zod, hoisted routing fields, pure renderers),
// small enough that the mechanism is what is under test.

const triageSchema = z.object({
  depth: z.enum(['minimal', 'full']),
  rationale: z.string().min(1),
  mustCover: z.array(z.string()),
});
type TriagePayload = z.infer<typeof triageSchema>;
interface TriageGateCtx {
  knownRequirementIds: string[];
}

const SERVER = 'rogo_test_triage';
const SUBMIT = 'submit_test_triage';
const SUBMIT_WIRE = toolWireName(SERVER, SUBMIT);

function testContract(
  overrides: Partial<StructuredContract<TriagePayload, TriageGateCtx>> = {},
): StructuredContract<TriagePayload, TriageGateCtx> {
  const base: StructuredContract<TriagePayload, TriageGateCtx> = {
    id: 'test_triage@1',
    activityType: 'design_triage',
    serverName: SERVER,
    submitTool: SUBMIT,
    schema: triageSchema,
    buildTools: (input) => {
      const state = new DraftState<TriagePayload>('test_triage@1');
      return {
        sessionTools: {
          serverName: SERVER,
          tools: [
            buildSubmitTool({
              contract: { schema: triageSchema, submitTool: SUBMIT },
              description: 'Submit the triage. THIS CALL is the deliverable.',
              inputSchemaShape: triageSchema.shape,
              activityRecordId: input.activityRecordId,
              persister: input.persister,
              state,
            }),
          ],
        },
        state,
      };
    },
    buildGateContext: (input) =>
      Promise.resolve({
        knownRequirementIds:
          (input.priorOutputs['request_intake']?.['requirementIds'] as string[] | undefined) ?? [],
      }),
    // The beyond-zod rule: every mustCover id must exist upstream.
    gate: (payload, ctx) => {
      if (ctx.knownRequirementIds.length === 0) return null;
      const unknown = payload.mustCover.filter((id) => !ctx.knownRequirementIds.includes(id));
      return unknown.length === 0
        ? null
        : `mustCover names requirements that do not exist: ${unknown.join(', ')}`;
    },
    render: (payload, ctx) => [
      {
        relativePath: `_rogo/change-requests/CR-${String(ctx.crNumber)}-${ctx.crSlug}/design/triage.md`,
        content: `# Triage — ${ctx.crTitle}\n\nDepth: ${payload.depth}\n\n${payload.rationale}\n`,
        artifactType: 'document',
      },
    ],
    scenarios: ['minimal', 'full'],
    nullPayload: (scenario) => ({
      depth: scenario === 'minimal' ? 'minimal' : 'full',
      rationale: `canned ${scenario} payload`,
      mustCover: [],
    }),
    toOutput: (payload) => ({
      shape: 'structured',
      summary: `Triage: ${payload.depth}`,
      contractId: 'test_triage@1',
      payload,
      documents: [],
      // Hoisted to the TOP LEVEL — runBranch matches out[whenField].
      depth: payload.depth,
      route: payload.depth === 'minimal' ? 'light' : 'design',
    }),
    allowedTools: [SUBMIT_WIRE, 'Read', 'Grep'],
    disallowedTools: ['Write', 'Edit'],
  };
  return { ...base, ...overrides };
}

const AGENT_CONFIG: AgentConfig = agentConfigFromProfile('headless-dsh-qwen3-8', {
  id: 'agent-1',
  name: 'test-agent',
  type: 'claude_code',
});

function context(overrides: Partial<AgentContext> = {}): AgentContext {
  return {
    correlationId: 'corr-1',
    activityType: 'design_triage',
    activityRecordId: 'record-1',
    changeRequestId: 'cr-1',
    changeRequestNumber: 7,
    changeRequestTitle: 'Add invoicing',
    changeRequestSlug: 'add-invoicing',
    changeRequestBranch: 'feature/cr-7-add-invoicing',
    repositoryId: 'repo-1',
    repositoryName: 'sample-repo',
    worktreePath: '/nonexistent/worktree',
    crDocsDir: '/nonexistent/worktree/_rogo/change-requests/CR-7-add-invoicing',
    activityRole: 'analyst',
    activityOutputShape: 'document',
    structuredContract: 'test_triage@1',
    files: { requirements: null, design: null, plan: null, phasePlan: null },
    stepKey: 'step-1/cycle-1',
    priorOutputs: {},
    stepParameters: {},
    decisionMemory: [],
    documents: null,
    reviewComments: [],
    history: '',
    phase: null,
    areas: null,
    agentConfig: AGENT_CONFIG,
    ...overrides,
  };
}

let store: InMemoryStore;

beforeEach(() => {
  store = createInMemoryStore();
  store.activityRecords.set('record-1', {
    id: 'record-1',
    changeRequestId: 'cr-1',
    phaseId: null,
    activityType: 'design_triage',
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
  registerArtifactPersister(new FakeArtifactPersister(store));
  registerStepCommentService(new TestStepComments(store));
  registerAuditEmitter(new FakeAuditEmitter());
  registerSessionTracker(new FakeSessionTracker(store));
  registerActivityHeartbeat(new FakeActivityHeartbeat());
});

afterEach(() => {
  resetArtifactPersister();
  resetStepCommentService();
  resetAuditEmitter();
  resetSessionTracker();
  resetActivityHeartbeat();
  resetStructuredContracts();
});

describe('registry', () => {
  it('returns a registered contract by id', () => {
    const contract = testContract();
    registerStructuredContract(contract);
    expect(getStructuredContract('test_triage@1')).toBe(contract);
  });

  it('throws on an unknown id rather than falling back to the prose path', () => {
    registerStructuredContract(testContract());
    expect(() => getStructuredContract('design_triage@9')).toThrow(/not registered/);
  });

  it('refuses to re-register the same id with a different contract', () => {
    registerStructuredContract(testContract());
    expect(() => {
      registerStructuredContract(testContract());
    }).toThrow(/already registered/);
  });
});

describe('DraftState', () => {
  it('round-trips through the persisted patch', () => {
    const a = new DraftState<TriagePayload>('test_triage@1');
    a.recordToolCall(SUBMIT, { depth: 'full' });
    a.recordSubmission({ depth: 'full', rationale: 'because', mustCover: [] });

    const b = new DraftState<TriagePayload>('test_triage@1');
    b.hydrate(a.draftPatch());
    expect(b.submitted()).toEqual({ depth: 'full', rationale: 'because', mustCover: [] });
    expect(b.toolCalls()).toHaveLength(1);
  });

  it('ignores a draft written by a different contract', () => {
    const other = new DraftState<TriagePayload>('other@1');
    other.recordSubmission({ depth: 'full', rationale: 'x', mustCover: [] });
    const mine = new DraftState<TriagePayload>('test_triage@1');
    mine.hydrate(other.draftPatch());
    expect(mine.submitted()).toBeUndefined();
  });

  // A rejection the model repairs in-session used to leave no trace at all: the
  // activity ends `success` and no gate fails (contract-submit-retry-loops
  // Phase 1). The draft is where that stops being invisible, so it has to
  // survive a restart like every other draft field.
  it('round-trips rejections, so a retry loop survives a crash', () => {
    const a = new DraftState<TriagePayload>('test_triage@1');
    a.recordRejection({ kind: 'schema', issues: [{ path: 'rationale', code: 'too_big' }] });
    a.recordRejection({ kind: 'gate', issues: [] });

    const b = new DraftState<TriagePayload>('test_triage@1');
    b.hydrate(a.draftPatch());
    expect(b.rejections()).toEqual([
      { kind: 'schema', issues: [{ path: 'rationale', code: 'too_big' }] },
      { kind: 'gate', issues: [] },
    ]);
  });
});

// Phase 5's retry budget, and the reason it is warn-only: a hard fail would
// have failed five activities on the run this plan was written from, and a
// failed activity re-runs the WHOLE thing — more expensive than the retries.
function aRejection(): SubmitRejection {
  return { kind: 'schema', issues: [] };
}

describe('warnOnRetryLoop', () => {
  it('says nothing on the first rejection — one repair is normal', () => {
    const warn = vi.spyOn(getLogger(), 'warn').mockReturnValue();
    warnOnRetryLoop('test_triage@1', 'record-1', [aRejection()]);
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it('warns once at two — a second means the first correction did not land', () => {
    const warn = vi.spyOn(getLogger(), 'warn').mockReturnValue();
    warnOnRetryLoop('test_triage@1', 'record-1', [aRejection(), aRejection()]);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  // Eleven rejections should read as one line worth acting on, not eleven.
  it('does not warn again past the threshold', () => {
    const warn = vi.spyOn(getLogger(), 'warn').mockReturnValue();
    warnOnRetryLoop('test_triage@1', 'record-1', [aRejection(), aRejection(), aRejection()]);
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});

// Renderers name the CR; the composition seam projects the deliverable at
// submit time, so every session needs one.
const TEST_RENDER_CONTEXT = {
  crNumber: 1,
  crSlug: 'test-cr',
  crTitle: 'Test CR',
  degraded: false,
  today: '2026-01-01',
};

describe('composeContractSession', () => {
  it('denies a schema-invalid submit with a corrective reason, then allows the repair', async () => {
    const contract = testContract();
    const session = composeContractSession({
      worktreePath: '/nonexistent/worktree',
      crDocsDir: '/nonexistent/worktree/_rogo/change-requests/CR-1-x',
      contract,
      persister: getArtifactPersister(),
      activityRecordId: 'record-1',
      changeRequestId: 'cr-1',
      phaseId: null,
      planPhaseId: null,
      priorOutputs: {},
      gateContext: { knownRequirementIds: [] },
      renderContext: TEST_RENDER_CONTEXT,
    });
    const runner = new FakeClaudeCodeRunner();
    let denied = '';
    runner.setHandler(async (_params, run) => {
      const bad = await run.invokeTool(SUBMIT, { depth: 'deep', rationale: '', mustCover: [] });
      if (bad.outcome === 'error') denied = bad.message;
      const good = await run.invokeTool(SUBMIT, {
        depth: 'full',
        rationale: 'real work needed',
        mustCover: [],
      });
      return { finalText: good.outcome };
    });

    await runner.run({
      prompt: 'go',
      cwd: '/tmp',
      model: 'sonnet',
      authMode: 'subscription',
      sessionTools: session.sessionTools,
      allowedTools: session.allowedTools,
      disallowedTools: session.disallowedTools,
    });

    expect(denied).toMatch(/schema invalid/);
    expect(session.state.submitted()).toEqual({
      depth: 'full',
      rationale: 'real work needed',
      mustCover: [],
    });
  });

  // The bug this closes: a submission used to be recorded and nothing else.
  // Rendering, `toOutput` and the routing hoist all ran later — headlessly at
  // the end of the run, interactively only once the OWNER RESOLVED the ticket.
  // So a step parked on a person showed "this step hasn't produced one" above
  // a "Mark done" button: the only way to see the deliverable was to approve
  // it unseen. Now it exists the moment it is accepted, for every contract,
  // through the one seam they are all composed by.
  it('projects the deliverable — payload, routing and rendered documents — on submit', async () => {
    const session = composeContractSession({
      worktreePath: '/nonexistent/worktree',
      crDocsDir: '/nonexistent/worktree/_rogo/change-requests/CR-1-x',
      contract: testContract(),
      persister: getArtifactPersister(),
      activityRecordId: 'record-1',
      changeRequestId: 'cr-1',
      phaseId: null,
      planPhaseId: null,
      priorOutputs: {},
      gateContext: { knownRequirementIds: [] },
      renderContext: TEST_RENDER_CONTEXT,
    });
    const runner = new FakeClaudeCodeRunner();
    runner.setHandler(async (_params, run) => {
      const done = await run.invokeTool(SUBMIT, {
        depth: 'minimal',
        rationale: 'a short design covers it',
        mustCover: [],
      });
      return { finalText: done.outcome };
    });

    await runner.run({
      prompt: 'go',
      cwd: '/tmp',
      model: 'sonnet',
      authMode: 'subscription',
      sessionTools: session.sessionTools,
      allowedTools: session.allowedTools,
      disallowedTools: session.disallowedTools,
    });

    const persisted = store.activityRecords.get('record-1')?.outputData ?? {};
    // What the panels read.
    expect(persisted['shape']).toBe('structured');
    expect(persisted['payload']).toEqual({
      depth: 'minimal',
      rationale: 'a short design covers it',
      mustCover: [],
    });
    // What `runBranch` matches on — hoisted, not buried in the payload.
    expect(persisted['depth']).toBe('minimal');
    expect(persisted['route']).toBe('light');
    // The contract's OWN rendered document, readable before any verdict.
    expect(persisted['deliverablePreview']).toEqual([
      {
        path: '_rogo/change-requests/CR-1-test-cr/design/triage.md',
        content: '# Triage — Test CR\n\nDepth: minimal\n\na short design covers it\n',
      },
    ]);
    // `documents` names files WRITTEN to the worktree. Nothing is written at
    // submit — the owner has not approved anything yet.
    expect(persisted['documents']).toEqual([]);
    // The draft survives beside the projection: same record, both mirrors.
    expect(persisted['submitted']).toEqual(persisted['payload']);
  });

  it('keeps the submission when a renderer throws — the payload is already durable', async () => {
    const session = composeContractSession({
      worktreePath: '/nonexistent/worktree',
      crDocsDir: '/nonexistent/worktree/_rogo/change-requests/CR-1-x',
      contract: testContract({
        render: () => {
          throw new Error('renderer exploded');
        },
      }),
      activityRecordId: 'record-1',
      persister: getArtifactPersister(),
      changeRequestId: 'cr-1',
      phaseId: null,
      planPhaseId: null,
      priorOutputs: {},
      gateContext: { knownRequirementIds: [] },
      renderContext: TEST_RENDER_CONTEXT,
    });
    const runner = new FakeClaudeCodeRunner();
    runner.setHandler(async (_params, run) => {
      const done = await run.invokeTool(SUBMIT, {
        depth: 'full',
        rationale: 'needs the long form',
        mustCover: [],
      });
      return { finalText: done.outcome };
    });

    await runner.run({
      prompt: 'go',
      cwd: '/tmp',
      model: 'sonnet',
      authMode: 'subscription',
      sessionTools: session.sessionTools,
      allowedTools: session.allowedTools,
      disallowedTools: session.disallowedTools,
    });

    // The tool did NOT fail, and the accepted payload is still on the record.
    expect(session.state.submitted()).toEqual({
      depth: 'full',
      rationale: 'needs the long form',
      mustCover: [],
    });
    const persisted = store.activityRecords.get('record-1')?.outputData ?? {};
    expect(persisted['submitted']).toEqual(session.state.submitted());
    expect(persisted['deliverablePreview']).toBeUndefined();
  });

  it('denies a coherence violation the schema cannot see', async () => {
    const session = composeContractSession({
      worktreePath: '/nonexistent/worktree',
      crDocsDir: '/nonexistent/worktree/_rogo/change-requests/CR-1-x',
      contract: testContract(),
      persister: getArtifactPersister(),
      activityRecordId: 'record-1',
      changeRequestId: 'cr-1',
      phaseId: null,
      planPhaseId: null,
      priorOutputs: {},
      gateContext: { knownRequirementIds: ['R1'] },
      renderContext: TEST_RENDER_CONTEXT,
    });
    const runner = new FakeClaudeCodeRunner();
    let outcome: string | undefined;
    runner.setHandler(async (_params, run) => {
      const res = await run.invokeTool(SUBMIT, {
        depth: 'full',
        rationale: 'ok',
        mustCover: ['R1', 'R9'],
      });
      outcome = res.outcome === 'error' ? res.message : res.outcome;
      return { finalText: 'done' };
    });
    await runner.run({
      prompt: 'go',
      cwd: '/tmp',
      model: 'sonnet',
      authMode: 'subscription',
      sessionTools: session.sessionTools,
    });
    expect(outcome).toMatch(/R9/);
    expect(session.state.submitted()).toBeUndefined();
  });

  it('mirrors the accepted submit into outputData before returning (crash-proof)', async () => {
    const session = composeContractSession({
      worktreePath: '/nonexistent/worktree',
      crDocsDir: '/nonexistent/worktree/_rogo/change-requests/CR-1-x',
      contract: testContract(),
      persister: getArtifactPersister(),
      activityRecordId: 'record-1',
      changeRequestId: 'cr-1',
      phaseId: null,
      planPhaseId: null,
      priorOutputs: {},
      gateContext: { knownRequirementIds: [] },
      renderContext: TEST_RENDER_CONTEXT,
    });
    const runner = new FakeClaudeCodeRunner();
    runner.setHandler(async (_params, run) => {
      await run.invokeTool(SUBMIT, { depth: 'minimal', rationale: 'small', mustCover: [] });
      return { finalText: 'done' };
    });
    await runner.run({
      prompt: 'go',
      cwd: '/tmp',
      model: 'sonnet',
      authMode: 'subscription',
      sessionTools: session.sessionTools,
    });
    const record = store.activityRecords.get('record-1');
    const persisted = record?.outputData ?? {};
    expect(persisted['contractId']).toBe('test_triage@1');
    expect(persisted['submitted']).toMatchObject({ depth: 'minimal' });
  });

  it('rejects a contract whose buildTools omits its own submit tool', () => {
    const broken = testContract({
      buildTools: () => ({
        sessionTools: { serverName: SERVER, tools: [] },
        state: new DraftState<TriagePayload>('test_triage@1'),
      }),
    });
    expect(() =>
      composeContractSession({
        worktreePath: '/nonexistent/worktree',
        crDocsDir: '/nonexistent/worktree/_rogo/change-requests/CR-1-x',
        contract: broken,
        persister: getArtifactPersister(),
        activityRecordId: 'record-1',
        changeRequestId: 'cr-1',
        phaseId: null,
        planPhaseId: null,
        priorOutputs: {},
        gateContext: { knownRequirementIds: [] },
        renderContext: TEST_RENDER_CONTEXT,
      }),
    ).toThrow(/returned no such tool/);
  });
});

function agentWith(runner: FakeClaudeCodeRunner): ClaudeCodeHeadlessAgent {
  return new ClaudeCodeHeadlessAgent(AGENT_CONFIG, new FakePromptResolver(), runner);
}

function nullAgent(parameters: Record<string, unknown>): NullAgent {
  return new NullAgent({ ...AGENT_CONFIG, name: 'null', type: 'null', parameters });
}

describe('ClaudeCodeHeadlessAgent — structured path', () => {
  it('renders documents from the submitted payload and hoists the routing fields', async () => {
    registerStructuredContract(testContract());
    const runner = new FakeClaudeCodeRunner();
    runner.setHandler(async (_params, run) => {
      await run.invokeTool(SUBMIT, {
        depth: 'full',
        rationale: 'deep change',
        mustCover: [],
      });
      return { finalText: 'submitted' };
    });

    const result = await agentWith(runner).execute(context());

    expect(result.status).toBe('success');
    const out = result.outputData as Record<string, unknown>;
    expect(out['shape']).toBe('structured');
    expect(out['depth']).toBe('full');
    expect(out['route']).toBe('design');
    expect(result.artifacts.map((a) => a.relativePath)).toEqual([
      '_rogo/change-requests/CR-7-add-invoicing/design/triage.md',
    ]);
    expect(out['documents']).toEqual(['_rogo/change-requests/CR-7-add-invoicing/design/triage.md']);
    expect(result.artifacts[0]?.content).toContain('Depth: full');
  });

  it('hosts the contract tools and its allow/deny lists on the run', async () => {
    registerStructuredContract(testContract());
    const runner = new FakeClaudeCodeRunner();
    runner.setHandler(async (_params, run) => {
      await run.invokeTool(SUBMIT, { depth: 'minimal', rationale: 'trivial', mustCover: [] });
      return { finalText: 'submitted' };
    });
    await agentWith(runner).execute(context());
    const params = runner.calls[0];
    expect(params?.sessionTools?.serverName).toBe(SERVER);
    expect(params?.allowedTools).toContain(SUBMIT_WIRE);
    expect(params?.disallowedTools).toEqual(['Write', 'Edit']);
  });

  // pipeline-efficiency #6: the session says what the run was really sent —
  // the output schema the host appends to the system prompt — and carries the
  // model requests the harness recorded on to the trace seam.
  it('records the appended output schema’s bytes and the run’s model requests on the session', async () => {
    registerStructuredContract(testContract());
    const request = {
      index: 1,
      prompt: 1,
      provider: 'ollama',
      model: 'qwen3.8:27b',
      answeredModel: null,
      responseId: 'chatcmpl-1',
      stopReason: 'toolUse',
      uncachedInputTokens: 10,
      cachedInputTokens: 90,
      outputTokens: 5,
      toolCalls: [SUBMIT_WIRE],
      retries: 0,
      startedAt: '2026-09-25T00:00:00.000Z',
      firstTokenAt: '2026-09-25T00:00:01.000Z',
      endedAt: '2026-09-25T00:00:02.000Z',
      error: null,
    };
    const runner = new FakeClaudeCodeRunner();
    runner.setHandler(async (_params, run) => {
      await run.invokeTool(SUBMIT, { depth: 'minimal', rationale: 'trivial', mustCover: [] });
      return { finalText: 'submitted', requests: [request] };
    });

    const result = await agentWith(runner).execute(context());

    const sent = runner.calls[0]?.systemPromptAppend ?? '';
    const bytes = result.session?.promptBytes;
    expect(sent).toContain('## Output schema');
    expect(bytes?.outputSchema).toBeGreaterThan(0);
    // The two foot to the system prompt the runner was handed.
    expect((bytes?.systemPrompt ?? 0) + (bytes?.outputSchema ?? 0)).toBe(
      Buffer.byteLength(sent, 'utf8'),
    );
    expect(result.session?.requests).toEqual([request]);
  });

  it('fails when the model chats instead of calling the submit tool', async () => {
    registerStructuredContract(testContract());
    const runner = new FakeClaudeCodeRunner(() => ({ finalText: 'Here is my analysis in prose.' }));
    const result = await agentWith(runner).execute(context());
    expect(result.status).toBe('failed');
    expect((result.outputData as Record<string, unknown>)['reason']).toBe('no_submit');
    expect((result.outputData as Record<string, unknown>)['rawOutput']).toContain('prose');
  });

  it('reports max_turns when the cap arrived before a submit', async () => {
    registerStructuredContract(testContract());
    const runner = new FakeClaudeCodeRunner(() => ({
      finalText: 'ran out',
      stopReason: 'max_turns' as const,
    }));
    const result = await agentWith(runner).execute(context());
    expect(result.status).toBe('failed');
    expect((result.outputData as Record<string, unknown>)['reason']).toBe('max_turns');
  });

  it('leaves the legacy prose path untouched when no contract is declared', async () => {
    const runner = new FakeClaudeCodeRunner(() => ({ finalText: '# Design\n\nSome prose.' }));
    const result = await agentWith(runner).execute(
      context({ structuredContract: null, activityType: 'solution_architect' }),
    );
    expect(result.status).toBe('success');
    expect((result.outputData as Record<string, unknown>)['shape']).not.toBe('structured');
    expect(runner.calls[0]?.sessionTools).toBeUndefined();
  });

  it('feeds the gate context from prior outputs, so upstream data can deny a submit', async () => {
    registerStructuredContract(testContract());
    const runner = new FakeClaudeCodeRunner();
    const denials: string[] = [];
    runner.setHandler(async (_params, run) => {
      const bad = await run.invokeTool(SUBMIT, {
        depth: 'full',
        rationale: 'ok',
        mustCover: ['R404'],
      });
      if (bad.outcome === 'error') denials.push(bad.message);
      await run.invokeTool(SUBMIT, {
        depth: 'full',
        rationale: 'ok',
        mustCover: ['R1'],
      });
      return { finalText: 'submitted' };
    });

    const result = await agentWith(runner).execute(
      context({ priorOutputs: { request_intake: { requirementIds: ['R1'] } } }),
    );
    expect(denials[0]).toMatch(/R404/);
    expect(result.status).toBe('success');
  });
});

describe('NullAgent — canned-payload path', () => {
  it('drives the canned payload through gate, renderers and toOutput', async () => {
    registerStructuredContract(testContract());
    const result = await nullAgent({ nullScenario: 'minimal' }).execute(context());
    expect(result.status).toBe('success');
    const out = result.outputData as Record<string, unknown>;
    expect(out['shape']).toBe('structured');
    expect(out['route']).toBe('light');
    expect(result.artifacts).toHaveLength(1);
  });

  it('throws rather than guessing when nullScenario is unset', async () => {
    registerStructuredContract(testContract());
    await expect(nullAgent({}).execute(context())).rejects.toThrow(/nullScenario/);
  });

  it('throws when the scenario is not one the contract declares', async () => {
    registerStructuredContract(testContract({ scenarios: ['full'] }));
    await expect(nullAgent({ nullScenario: 'minimal' }).execute(context())).rejects.toThrow(
      /declares only/,
    );
  });

  // obligation-list-review 2.3: `dispute` is a reviewer's scenario; one agent carrying it works a
  // whole run, so every contract that does not declare it runs it as `full`.
  it.each([
    'dispute',
    'fix',
  ])('runs `%s` as `full` on a contract that does not declare it', async (nullScenario) => {
    registerStructuredContract(testContract());
    const result = await nullAgent({ nullScenario }).execute(context());
    expect(result.status).toBe('success');
    const out = result.outputData as unknown as { payload: { rationale: string } };
    expect(out.payload.rationale).toBe('canned full payload');
  });

  it('runs `dispute` as itself on a contract that declares it', async () => {
    registerStructuredContract(testContract({ scenarios: ['minimal', 'full', 'dispute'] }));
    const result = await nullAgent({ nullScenario: 'dispute' }).execute(context());
    const out = result.outputData as unknown as { payload: { rationale: string } };
    expect(out.payload.rationale).toBe('canned dispute payload');
  });

  it('throws on `dispute` when the contract declares neither it nor `full`', async () => {
    registerStructuredContract(testContract({ scenarios: ['minimal'] }));
    await expect(nullAgent({ nullScenario: 'dispute' }).execute(context())).rejects.toThrow(
      /declares only: minimal/,
    );
  });

  it('throws when a canned payload would not survive its own gate (LSP)', async () => {
    registerStructuredContract(
      testContract({
        nullPayload: (scenario: ContractScenario) => ({
          depth: scenario === 'minimal' ? 'minimal' : 'full',
          rationale: 'canned',
          mustCover: ['R404'],
        }),
      }),
    );
    await expect(
      nullAgent({ nullScenario: 'full' }).execute(
        context({ priorOutputs: { request_intake: { requirementIds: ['R1'] } } }),
      ),
    ).rejects.toThrow(/fails its own gate/);
  });

  it('keeps the auto-approved output for legacy activities', async () => {
    const result = await nullAgent({}).execute(context({ structuredContract: null }));
    expect((result.outputData as Record<string, unknown>)['shape']).toBe('auto_approved');
  });
});
