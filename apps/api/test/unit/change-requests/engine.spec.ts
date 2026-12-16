// The activity engine (architecture-review Phase 12): one code path for
// every host. Everything here runs through fakes at the port boundaries and a
// small local contract, so what is under test is the engine's own promises —
// not any one activity's rules.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { SessionToolContext } from '../../../src/agent-execution/core/ports/session-tools.js';
import {
  registerPriorOutputReader,
  resetPriorOutputReader,
} from '../../../src/change-requests/core/ports/PriorOutputReader.port.js';
import type {
  ActivityHost,
  EngineRunContext,
  StructuredContract,
} from '../../../src/change-requests/core/structured-contract/index.js';
import {
  buildSubmitTool,
  createEngine,
  createFinalizeHost,
  createNullHost,
  DraftState,
  OWNER_DIALOGUE_TOOL,
  outputSchemaSection,
  toolWireName,
} from '../../../src/change-requests/core/structured-contract/index.js';
import {
  registerDecisionMemory,
  resetDecisionMemory,
} from '../../../src/governance/core/ports/DecisionMemory.port.js';
import { FakeArtifactPersister } from '../../../src/shared/core/ports/__fakes__/FakeArtifactPersister.js';
import { FakeAuditEmitter } from '../../../src/shared/core/ports/__fakes__/FakeAuditEmitter.js';
import { FakeDecisionMemory } from '../../../src/shared/core/ports/__fakes__/FakeDecisionMemory.js';
import { FakePriorOutputReader } from '../../../src/shared/core/ports/__fakes__/FakePriorOutputReader.js';
import {
  createInMemoryStore,
  type InMemoryStore,
} from '../../../src/shared/core/ports/__fakes__/store.js';
import { commentsIn, TestStepComments } from '../../_helpers/store-records.js';

// ── A small contract ─────────────────────────────────────────────────────────

const schema = z.object({
  verdict: z.enum(['approve', 'revise']),
  note: z.string().min(1),
});
type Payload = z.infer<typeof schema>;
interface GateCtx {
  forbiddenNote: string;
}

const SERVER = 'rogo_engine_test';
const SUBMIT = 'submit_engine_test';
const CONTRACT_ID = 'engine_test@1';

function contract(over: Partial<StructuredContract<Payload, GateCtx>> = {}) {
  const base: StructuredContract<Payload, GateCtx> = {
    id: CONTRACT_ID,
    activityType: 'engine_test',
    serverName: SERVER,
    submitTool: SUBMIT,
    schema,
    buildTools: (input) => {
      const state = new DraftState<Payload>(CONTRACT_ID);
      return {
        sessionTools: {
          serverName: SERVER,
          tools: [
            {
              name: OWNER_DIALOGUE_TOOL,
              description: 'Ask the owner.',
              inputSchema: { question: z.string() },
              handler: async (_raw, ctx) => {
                const answer = await ctx.awaitOwnerAnswer(ctx.callId, ['q1']);
                return { answer };
              },
            },
            buildSubmitTool({
              contract: { schema, submitTool: SUBMIT },
              description: 'Submit.',
              inputSchemaShape: schema.shape,
              activityRecordId: input.activityRecordId,
              persister: input.persister,
              state,
            }),
          ],
        },
        state,
      };
    },
    buildGateContext: () => Promise.resolve({ forbiddenNote: 'forbidden' }),
    gate: (payload, ctx) => (payload.note === ctx.forbiddenNote ? 'note is forbidden' : null),
    render: (payload, ctx) => [
      {
        artifactType: 'document',
        relativePath: `_rogo/change-requests/CR-${String(ctx.crNumber)}-${ctx.crSlug}/engine/verdict.md`,
        content: `# ${payload.verdict}\n\n${payload.note}\n\ndegraded: ${String(ctx.degraded)}\n`,
      },
    ],
    scenarios: ['minimal'],
    nullPayload: () => ({ verdict: 'approve', note: 'canned' }),
    toOutput: (payload) => ({
      shape: 'structured',
      summary: `verdict ${payload.verdict}`,
      contractId: CONTRACT_ID,
      payload,
      documents: [],
      decision: payload.verdict === 'approve' ? 'approved' : 'rejected',
      comments: payload.note,
    }),
    allowedTools: [toolWireName(SERVER, SUBMIT), toolWireName(SERVER, OWNER_DIALOGUE_TOOL), 'Read'],
    disallowedTools: ['Write', 'Edit'],
  };
  return { ...base, ...over };
}

// ── Harness ──────────────────────────────────────────────────────────────────

const RECORD = 'record-1';

let store: InMemoryStore;
let persister: FakeArtifactPersister;
let comments: TestStepComments;

function seedRecord(outputData: Record<string, unknown> | null = null): void {
  store.activityRecords.set(RECORD, {
    id: RECORD,
    changeRequestId: 'cr-1',
    phaseId: null,
    activityType: 'engine_test',
    agentId: null,
    status: 'running',
    attemptNumber: 1,
    maxAttempts: 3,
    inputData: null,
    outputData,
    errorMessage: null,
    correlationId: 'corr-1',
    startedAt: new Date(),
    completedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
}

function context(over: Partial<EngineRunContext> = {}): EngineRunContext {
  return {
    activityRecordId: RECORD,
    changeRequestId: 'cr-1',
    phaseId: null,
    planPhaseId: null,
    activityType: 'engine_test',
    crNumber: 7,
    crSlug: 'engine',
    crTitle: 'Engine',
    worktreePath: '/nonexistent/worktree',
    crDocsDir: '/nonexistent/worktree/_rogo/change-requests/CR-7-engine',
    stepKey: 'step-1/cycle-1',
    priorOutputs: {},
    stepParameters: {},
    documents: null,
    today: '2026-09-02',
    agentId: 'agent-1',
    ...over,
  };
}

function engine() {
  return createEngine({ persister, comments, audit: new FakeAuditEmitter() });
}

function persisted(): Record<string, unknown> {
  const row = store.activityRecords.get(RECORD);
  if (row?.outputData === null || row?.outputData === undefined) throw new Error('no outputData');
  return row.outputData;
}

// A host that hands over a payload and counts how often it was asked.
function scriptedHost(payload: unknown): ActivityHost & { asked: number } {
  const host = {
    asked: 0,
    obtainSubmission: () => {
      host.asked += 1;
      return Promise.resolve({ payload, degraded: false });
    },
  };
  return host;
}

beforeEach(() => {
  store = createInMemoryStore();
  persister = new FakeArtifactPersister(store);
  comments = new TestStepComments(store);
  registerDecisionMemory(new FakeDecisionMemory());
  registerPriorOutputReader(new FakePriorOutputReader());
  seedRecord();
});

afterEach(() => {
  resetDecisionMemory();
  resetPriorOutputReader();
});

// A `prepareGate` that reads only after a turn of the event loop: a judgement
// that did not await it would see the context without what it read.
async function readLate(payload: Payload, ctx: GateCtx): Promise<GateCtx> {
  await new Promise((resolve) => setTimeout(resolve, 1));
  return payload.note === 'read late' ? { ...ctx, forbiddenNote: 'read late' } : ctx;
}

// ── One path, every host ─────────────────────────────────────────────────────

describe('runActivity', () => {
  it('null host: validates, renders, writes the documents and persists the output', async () => {
    const outcome = await engine().runActivity(
      { contract: contract(), activityRole: 'designer' },
      createNullHost('minimal'),
      context(),
    );
    expect(outcome.delivered).toBe(true);
    if (!outcome.delivered) return;
    expect(outcome.output.payload).toEqual({ verdict: 'approve', note: 'canned' });
    expect(outcome.output.documents).toEqual([
      '_rogo/change-requests/CR-7-engine/engine/verdict.md',
    ]);
    expect(outcome.output.degraded).toBe(false);
    // Written through the persister, attributed to the agent.
    expect(persister.writtenArtifacts.map((w) => [w.agentId, w.artifact.relativePath])).toEqual([
      ['agent-1', '_rogo/change-requests/CR-7-engine/engine/verdict.md'],
    ]);
    // Persisted on the record — what every downstream reader consumes.
    expect(persisted()['shape']).toBe('structured');
    expect(persisted()['payload']).toEqual({ verdict: 'approve', note: 'canned' });
  });

  it('finalize host ≡ null host for the same payload', async () => {
    const spec = { contract: contract(), activityRole: 'designer' };
    const viaNull = await engine().runActivity(spec, createNullHost('minimal'), context());
    const nullRecord = persisted();
    const nullWrites = persister.writtenArtifacts.map((w) => w.artifact);

    store = createInMemoryStore();
    persister = new FakeArtifactPersister(store);
    comments = new TestStepComments(store);
    seedRecord();
    const viaFinalize = await engine().runActivity(
      spec,
      createFinalizeHost({ verdict: 'approve', note: 'canned' }),
      context(),
    );

    expect(viaFinalize).toEqual(viaNull);
    expect(persisted()).toEqual(nullRecord);
    expect(persister.writtenArtifacts.map((w) => w.artifact)).toEqual(nullWrites);
  });

  it('already submitted ⇒ the host is not asked again', async () => {
    const draft = new DraftState<Payload>(CONTRACT_ID);
    draft.recordSubmission({ verdict: 'revise', note: 'recorded earlier' });
    seedRecord(draft.draftPatch());
    const host = scriptedHost({ verdict: 'approve', note: 'would be new' });

    const outcome = await engine().runActivity(
      { contract: contract(), activityRole: 'designer' },
      host,
      context(),
    );

    expect(host.asked).toBe(0);
    expect(outcome.delivered).toBe(true);
    if (!outcome.delivered) return;
    expect(outcome.output.payload).toEqual({ verdict: 'revise', note: 'recorded earlier' });
  });

  it('no submission ⇒ not delivered, with the host reason and the submit tool named', async () => {
    const host: ActivityHost = {
      obtainSubmission: () =>
        Promise.resolve({
          payload: undefined,
          degraded: false,
          reason: 'max_turns',
          diagnostics: 'I ran out of turns',
        }),
    };
    const outcome = await engine().runActivity(
      { contract: contract(), activityRole: 'designer' },
      host,
      context(),
    );
    expect(outcome).toEqual({
      delivered: false,
      reason: 'max_turns',
      message: `engine_test hit maxTurns before calling ${SUBMIT}`,
      diagnostics: 'I ran out of turns',
    });
    expect(persister.writtenArtifacts).toEqual([]);
  });

  it('no submission after follow-ups ⇒ the message says the run was told', async () => {
    const host: ActivityHost = {
      obtainSubmission: () =>
        Promise.resolve({
          payload: undefined,
          degraded: false,
          reason: 'no_submit',
          diagnostics: 'Submitting the review.',
          followUps: 2,
        }),
    };
    const outcome = await engine().runActivity(
      { contract: contract(), activityRole: 'designer' },
      host,
      context(),
    );
    expect(outcome.delivered).toBe(false);
    if (outcome.delivered) return;
    expect(outcome.message).toBe(
      `engine_test finished without calling ${SUBMIT} — the submit tool call IS the ` +
        'deliverable, prose is not. (after 2 follow-ups)',
    );
  });

  it('a payload that fails the gate is rejected for every host — the finalize host included', async () => {
    const outcome = await engine().runActivity(
      { contract: contract(), activityRole: 'designer' },
      createFinalizeHost({ verdict: 'approve', note: 'forbidden' }),
      context(),
    );
    expect(outcome.delivered).toBe(false);
    if (outcome.delivered) return;
    expect(outcome.reason).toBe('invalid');
    expect(outcome.message).toContain('note is forbidden');
    expect(store.activityRecords.get(RECORD)?.outputData).toBeNull();
  });

  // design-review-convergence 5.3: what depends on the payload (a design's
  // cited files) is read by `prepareGate`, and the engine's judgement awaits
  // it as the submit tool's gate does — a file-mode or finalize payload, and a
  // draft recorded before a restart, are judged on the same facts.
  describe('prepareGate', () => {
    it('is awaited before the gate for a finalize payload', async () => {
      const outcome = await engine().runActivity(
        { contract: contract({ prepareGate: readLate }), activityRole: 'designer' },
        createFinalizeHost({ verdict: 'approve', note: 'read late' }),
        context(),
      );
      expect(outcome.delivered).toBe(false);
      if (outcome.delivered) return;
      expect(outcome.reason).toBe('invalid');
      expect(outcome.message).toContain('note is forbidden');
    });

    it('is awaited for a submission the draft recorded before the run', async () => {
      const draft = new DraftState<Payload>(CONTRACT_ID);
      draft.recordSubmission({ verdict: 'approve', note: 'read late' });
      seedRecord(draft.draftPatch());
      const outcome = await engine().runActivity(
        { contract: contract({ prepareGate: readLate }), activityRole: 'designer' },
        scriptedHost({ verdict: 'approve', note: 'never asked' }),
        context(),
      );
      expect(outcome.delivered).toBe(false);
    });

    // in-session-doer-validation 1.6: what `toOutput` stamps as checked is what the gate read
    // for this payload; the documents still render from the run's own context.
    it('the output sees the context the payload was judged with; the render sees the run context', async () => {
      const outcome = await engine().runActivity(
        {
          contract: contract({
            prepareGate: (payload, ctx) =>
              Promise.resolve({ ...ctx, forbiddenNote: `read for ${payload.note}` }),
            toOutput: (payload, ctx) => ({
              shape: 'structured',
              summary: ctx.forbiddenNote,
              contractId: CONTRACT_ID,
              payload,
              documents: [],
            }),
            render: (_payload, ctx, gateCtx) => [
              {
                artifactType: 'document',
                relativePath: `_rogo/change-requests/CR-${String(ctx.crNumber)}-${ctx.crSlug}/engine/verdict.md`,
                content: `${gateCtx.forbiddenNote}\n`,
              },
            ],
          }),
          activityRole: 'designer',
        },
        createFinalizeHost({ verdict: 'approve', note: 'fine' }),
        context(),
      );
      expect(outcome.delivered).toBe(true);
      if (!outcome.delivered) return;
      expect(outcome.output.summary).toBe('read for fine');
      expect(outcome.artifacts.map((artifact) => artifact.content)).toEqual(['forbidden\n']);
    });

    it('a hook that throws leaves the payload judged on the context as it was', async () => {
      const outcome = await engine().runActivity(
        {
          contract: contract({ prepareGate: () => Promise.reject(new Error('unreadable')) }),
          activityRole: 'designer',
        },
        createFinalizeHost({ verdict: 'approve', note: 'read late' }),
        context(),
      );
      expect(outcome.delivered).toBe(true);
    });
  });

  it('a payload that fails the schema is rejected the same way', async () => {
    const outcome = await engine().runActivity(
      { contract: contract(), activityRole: 'designer' },
      createFinalizeHost({ verdict: 'maybe' }),
      context(),
    );
    expect(outcome.delivered).toBe(false);
    if (outcome.delivered) return;
    expect(outcome.reason).toBe('invalid');
  });

  it('stamps the host-reported degradation on the record and the documents', async () => {
    const host: ActivityHost = {
      obtainSubmission: () =>
        Promise.resolve({ payload: { verdict: 'approve', note: 'partial' }, degraded: true }),
    };
    const outcome = await engine().runActivity(
      { contract: contract(), activityRole: 'designer' },
      host,
      context(),
    );
    expect(outcome.delivered && outcome.degraded).toBe(true);
    expect(persisted()['degraded']).toBe(true);
    expect(persister.writtenArtifacts[0]?.artifact.content).toContain('degraded: true');
  });
});

describe('reviewer role', () => {
  it('hoists the verdict to structuredVerdict and files an agent reject as a step comment', async () => {
    const outcome = await engine().runActivity(
      { contract: contract(), activityRole: 'reviewer' },
      createFinalizeHost({ verdict: 'revise', note: 'tighten the scope' }),
      context(),
    );
    expect(outcome.delivered).toBe(true);
    expect(persisted()['structuredVerdict']).toEqual({
      verdict: 'revise',
      note: 'tighten the scope',
    });
    const filed = commentsIn(store);
    expect(filed.map((c) => [c.authorType, c.authorId, c.commentText])).toEqual([
      ['agent', 'agent-1', 'tighten the scope'],
    ]);
  });

  it("does not file a person's reject — the reconciler projects it in their name", async () => {
    await engine().runActivity(
      { contract: contract(), activityRole: 'reviewer' },
      createFinalizeHost({ verdict: 'revise', note: 'tighten the scope' }),
      context({ agentId: null }),
    );
    expect(commentsIn(store).length).toBe(0);
  });

  it('files nothing for an approval', async () => {
    await engine().runActivity(
      { contract: contract(), activityRole: 'reviewer' },
      createFinalizeHost({ verdict: 'approve', note: 'fine' }),
      context(),
    );
    expect(commentsIn(store).length).toBe(0);
  });

  it('leaves a non-reviewer output without structuredVerdict', async () => {
    await engine().runActivity(
      { contract: contract(), activityRole: 'designer' },
      createFinalizeHost({ verdict: 'approve', note: 'fine' }),
      context(),
    );
    expect(persisted()['structuredVerdict']).toBeUndefined();
  });
});

describe('owner dialogue', () => {
  it('strips the owner tool (and its wire name) when the host has no dialogue', async () => {
    const prepared = await engine().prepare(
      { contract: contract(), activityRole: 'designer' },
      createNullHost('minimal'),
      context(),
    );
    expect(prepared.session.sessionTools.tools.map((t) => t.name)).toEqual([SUBMIT]);
    expect(prepared.session.allowedTools).not.toContain(toolWireName(SERVER, OWNER_DIALOGUE_TOOL));
    expect(prepared.session.allowedTools).toContain(toolWireName(SERVER, SUBMIT));
  });

  it('keeps the owner tool and relays its question through the host when it has one', async () => {
    const relayed: string[][] = [];
    const host: ActivityHost = {
      obtainSubmission: () => Promise.resolve({ payload: undefined, degraded: false }),
      ownerDialogue: (_ctx, _callId, questionIds) => {
        relayed.push(questionIds);
        return Promise.resolve({ answers: [{ questionId: 'q1', answer: 'yes' }] } as never);
      },
    };
    const prepared = await engine().prepare(
      { contract: contract(), activityRole: 'designer' },
      host,
      context(),
    );
    const ask = prepared.session.sessionTools.tools.find((t) => t.name === OWNER_DIALOGUE_TOOL);
    expect(ask).toBeDefined();
    const ctx = {
      callId: 'call-1',
      emitEvent: () => {
        /* no viewer */
      },
      awaitOwnerAnswer: () => Promise.reject(new Error('the live channel must not be used')),
    } as unknown as SessionToolContext;
    await ask?.handler({ question: 'ok?' }, ctx);
    expect(relayed).toEqual([['q1']]);
  });
});

describe('outputSchemaSection', () => {
  it('advertises the submit tool and the JSON schema of its input', () => {
    const section = outputSchemaSection(contract());
    expect(section.startsWith('## Output schema')).toBe(true);
    expect(section).toContain(SUBMIT);
    const json = section.slice(section.indexOf('```json') + 7, section.lastIndexOf('```'));
    const parsed = JSON.parse(json) as { properties?: Record<string, unknown> };
    expect(Object.keys(parsed.properties ?? {})).toEqual(['verdict', 'note']);
  });

  // vscode-producer-steps Phase 2 — the same block goes into an
  // `instructions.md` that has just told a human to write a JSON FILE. There
  // is no tool there and no submit gate to deny in-session, so the tool-call
  // opener contradicted the sentence above it.
  it('file mode drops the tool-call framing and keeps the schema', () => {
    const section = outputSchemaSection(contract(), 'file');
    expect(section.startsWith('## Output schema')).toBe(true);
    expect(section).not.toContain('tool call');
    expect(section).not.toContain(SUBMIT);
    expect(section).toContain('must satisfy this JSON schema');
    const json = section.slice(section.indexOf('```json') + 7, section.lastIndexOf('```'));
    const parsed = JSON.parse(json) as { properties?: Record<string, unknown> };
    expect(Object.keys(parsed.properties ?? {})).toEqual(['verdict', 'note']);
  });
});
