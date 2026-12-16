// The activity engine running a FEATURE's contract (chunk 4b of
// _plans/initiatives-and-epics/detailed-design-stage2.md): a model run owned
// by a feature's record, with no change request. The draft, the tools' writes,
// the documents and the output all go through the run's `DocumentSink`; the
// submit gate, its rejection record and the audit facts are the ones a CR's
// run gets, with the owner as their subject; and a contract given the other
// kind of run is refused before anything runs.
//
// A small local contract, as in `engine.spec.ts`: what is under test is the
// engine's promises for a feature's run, not any one feature's rules.

/* eslint-disable security/detect-non-literal-fs-filename -- temp-dir fixture */

import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { errorMessage } from '@rogo/api-schemas/primitives';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import type {
  SessionEventBody,
  SessionToolContext,
} from '../../../src/agent-execution/core/ports/session-tools.js';
import { activityOwner, featureOwner } from '../../../src/change-requests/core/domain/run-owner.js';
import type { IArtifactPersister } from '../../../src/change-requests/core/ports/ArtifactPersister.port.js';
import {
  registerPriorOutputReader,
  resetPriorOutputReader,
} from '../../../src/change-requests/core/ports/PriorOutputReader.port.js';
import type { IStepCommentService } from '../../../src/change-requests/core/ports/StepCommentService.port.js';
import type {
  ActivityHost,
  CrRunContext,
  EngineOutcome,
  FeatureContract,
  FeatureGateContextInput,
  FeatureRunContext,
  FeatureToolsInput,
  ObtainInput,
  StructuredContract,
  Submission,
} from '../../../src/change-requests/core/structured-contract/index.js';
import {
  buildSubmitTool,
  createEngine,
  createFinalizeHost,
  createNullHost,
  DraftState,
  getFeatureContract,
  isFeatureRun,
  OWNER_DIALOGUE_TOOL,
  RunKindMismatchError,
  registerFeatureContract,
  registerStructuredContract,
  resetFeatureContracts,
  resetStructuredContracts,
  STRUCTURED_DRAFT_SHAPE,
  toolWireName,
} from '../../../src/change-requests/core/structured-contract/index.js';
import {
  registerDecisionMemory,
  resetDecisionMemory,
} from '../../../src/governance/core/ports/DecisionMemory.port.js';
import { FakeArtifactPersister } from '../../../src/shared/core/ports/__fakes__/FakeArtifactPersister.js';
import { FakeAuditEmitter } from '../../../src/shared/core/ports/__fakes__/FakeAuditEmitter.js';
import { FakeDecisionMemory } from '../../../src/shared/core/ports/__fakes__/FakeDecisionMemory.js';
import { FakeDocumentSink } from '../../../src/shared/core/ports/__fakes__/FakeDocumentSink.js';
import { FakePriorOutputReader } from '../../../src/shared/core/ports/__fakes__/FakePriorOutputReader.js';
import {
  createInMemoryStore,
  type InMemoryStore,
} from '../../../src/shared/core/ports/__fakes__/store.js';
import { TestStepComments } from '../../_helpers/store-records.js';

// ── A small feature contract ─────────────────────────────────────────────────

const schema = z.object({
  verdict: z.enum(['proceed', 'reject']),
  note: z.string().min(1),
});
type Payload = z.infer<typeof schema>;
interface GateCtx {
  forbiddenNote: string;
}

const SERVER = 'rogo_feature_test';
const SUBMIT = 'submit_feature_test';
const NOTE = 'record_note';
const CONTRACT_ID = 'feature_test@1';
const OWNER = featureOwner('cr-intake', 'intake-1', 'customer-1');
const SUBJECT = { ownerFeature: 'cr-intake', ownerId: 'intake-1', activityType: 'feature_test' };
const PROPOSAL = 'cr-intake/intake-1/proposal.md';
const SUMMARY = 'cr-intake/intake-1/summary.md';

// What the contract was handed, per run, so a test can read it back.
let gateInputs: FeatureGateContextInput[];
let toolInputs: FeatureToolsInput[];

function featureContract(
  over: Partial<FeatureContract<Payload, GateCtx>> = {},
): FeatureContract<Payload, GateCtx> {
  const base: FeatureContract<Payload, GateCtx> = {
    runs: 'feature',
    id: CONTRACT_ID,
    activityType: 'feature_test',
    serverName: SERVER,
    submitTool: SUBMIT,
    schema,
    buildTools: (input) => {
      toolInputs.push(input);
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
            // A tool that keeps the crash-proof draft: the draft writer it
            // was handed is the run's sink.
            {
              name: NOTE,
              description: 'Record a note.',
              inputSchema: { note: z.string() },
              handler: async (raw) => {
                state.recordToolCall(NOTE, raw);
                await input.mergeDraft(state.draftPatch());
                return { recorded: true };
              },
            },
            buildSubmitTool({
              contract: { schema, submitTool: SUBMIT },
              description: 'Submit.',
              inputSchemaShape: schema.shape,
              mergeDraft: input.mergeDraft,
              state,
            }),
          ],
        },
        state,
      };
    },
    buildGateContext: (input) => {
      gateInputs.push(input);
      return Promise.resolve({ forbiddenNote: 'forbidden' });
    },
    gate: (payload, ctx) => (payload.note === ctx.forbiddenNote ? 'note is forbidden' : null),
    render: (payload, ctx) => [
      {
        artifactType: 'document',
        relativePath: `${ctx.owner.feature}/${ctx.owner.id}/proposal.md`,
        content: `# ${payload.verdict}\n\n${payload.note}\n\ndegraded: ${String(ctx.degraded)}, ${ctx.today}\n`,
      },
      {
        artifactType: 'document',
        relativePath: `${ctx.owner.feature}/${ctx.owner.id}/summary.md`,
        content: `${payload.verdict}\n`,
      },
    ],
    scenarios: ['minimal'],
    nullPayload: () => ({ verdict: 'proceed', note: 'canned' }),
    toOutput: (payload) => ({
      shape: 'structured',
      summary: `verdict ${payload.verdict}`,
      contractId: CONTRACT_ID,
      payload,
      documents: [],
      verdict: payload.verdict,
    }),
    allowedTools: [
      toolWireName(SERVER, SUBMIT),
      toolWireName(SERVER, NOTE),
      toolWireName(SERVER, OWNER_DIALOGUE_TOOL),
      'Read',
    ],
    disallowedTools: ['Write', 'Edit'],
  };
  return { ...base, ...over };
}

function featureContext(
  sink: FakeDocumentSink,
  over: Partial<FeatureRunContext> = {},
): FeatureRunContext {
  return {
    owner: OWNER,
    workspace: {
      cwd: '/nonexistent/checkouts/intake-1',
      readOnlyDirs: ['/nonexistent/checkouts/intake-1/repo-a'],
    },
    documents: sink,
    stepKey: 'intake-1/run-1',
    activityType: 'feature_test',
    agentId: 'agent-1',
    today: '2026-09-27',
    stepParameters: { kind: 'request' },
    priorOutputs: { earlier: { verdict: 'proceed' } },
    ...over,
  };
}

function spec(contract = featureContract()) {
  return { contract, activityRole: 'analyst' };
}

// ── Harness ──────────────────────────────────────────────────────────────────

// A feature's run must never reach a change request's ports. Every call is
// recorded, then refused, so a swallowed refusal still shows up.
let touched: string[];

function untouchable(name: string): IArtifactPersister & IStepCommentService {
  return new Proxy({} as IArtifactPersister & IStepCommentService, {
    get: (_target, prop) => () => {
      touched.push(`${name}.${String(prop)}`);
      throw new Error(`a feature's run touched ${name}.${String(prop)}`);
    },
  });
}

let audit: FakeAuditEmitter;

function engine() {
  return createEngine({
    persister: untouchable('persister'),
    comments: untouchable('comments'),
    audit,
  });
}

// A host that drives the composed tools the way a model would: one call per
// entry, each denial kept as the model would see it.
function drivingHost(calls: { tool: string; input: Record<string, unknown> }[]) {
  const denials: string[] = [];
  const events: SessionEventBody[] = [];
  const host = {
    denials,
    events,
    obtainSubmission: async (input: ObtainInput): Promise<Submission> => {
      for (const [index, call] of calls.entries()) {
        const tool = input.session.sessionTools.tools.find((t) => t.name === call.tool);
        if (tool === undefined) throw new Error(`no tool ${call.tool}`);
        try {
          await tool.handler(call.input, toolContext(`call-${String(index + 1)}`, events));
        } catch (error) {
          denials.push(errorMessage(error));
        }
      }
      const payload = input.session.state.submitted();
      return payload === undefined
        ? { payload: undefined, degraded: false, reason: 'no_submit' }
        : { payload, degraded: false };
    },
  } satisfies ActivityHost & { denials: string[]; events: SessionEventBody[] };
  return host;
}

// A host that hands a payload over and counts how often it was asked.
function scriptedHost(submission: Submission): ActivityHost & { asked: number } {
  const host = {
    asked: 0,
    obtainSubmission: () => {
      host.asked += 1;
      return Promise.resolve(submission);
    },
  };
  return host;
}

function toolContext(callId: string, events: SessionEventBody[] = []): SessionToolContext {
  return {
    callId,
    emitEvent: (event) => {
      events.push(event);
    },
    awaitOwnerAnswer: () => Promise.reject(new Error('no owner')),
  };
}

function delivered(outcome: EngineOutcome) {
  if (!outcome.delivered) throw new Error(`not delivered: ${outcome.message}`);
  return outcome;
}

beforeEach(() => {
  gateInputs = [];
  toolInputs = [];
  touched = [];
  audit = new FakeAuditEmitter();
});

// ── A feature's run, through its sink ────────────────────────────────────────

describe('runActivity for a feature', () => {
  it('never invokes a CR revise preparation capability on a feature-owned run', async () => {
    const contract = featureContract();
    let prepared = false;
    Reflect.set(contract, 'prepareRevise', () => {
      prepared = true;
      throw new Error('a feature must not prepare a CR revise');
    });
    const sink = new FakeDocumentSink();
    const outcome = delivered(
      await engine().runActivity(
        spec(contract),
        scriptedHost({ payload: { verdict: 'proceed', note: 'feature work' }, degraded: false }),
        featureContext(sink),
      ),
    );
    expect(prepared).toBe(false);
    expect(outcome.output['reviseFailedList']).toBeUndefined();
    expect(touched).toEqual([]);
  });

  it('writes the tools’ draft, the documents and the output through the sink', async () => {
    const sink = new FakeDocumentSink();
    const host = drivingHost([
      { tool: NOTE, input: { note: 'read the code first' } },
      { tool: SUBMIT, input: { verdict: 'proceed', note: 'one change request' } },
    ]);

    const outcome = delivered(await engine().runActivity(spec(), host, featureContext(sink)));

    expect(outcome.output).toMatchObject({
      shape: 'structured',
      contractId: CONTRACT_ID,
      verdict: 'proceed',
      documents: [PROPOSAL, SUMMARY],
      degraded: false,
    });
    expect(outcome.artifacts.map((a) => a.relativePath)).toEqual([PROPOSAL, SUMMARY]);

    // The note tool's crash-proof write went through the sink's draft.
    expect(sink.patches[0]).toMatchObject({
      shape: STRUCTURED_DRAFT_SHAPE,
      contractId: CONTRACT_ID,
      toolCalls: [{ tool: NOTE, input: { note: 'read the code first' } }],
    });
    // So did the submission, and the deliverable projected the moment it was
    // accepted — the same preview a CR's record gets.
    expect(sink.patches[1]).toMatchObject({
      submitted: { verdict: 'proceed', note: 'one change request' },
    });
    expect(sink.patches[2]).toMatchObject({
      verdict: 'proceed',
      deliverablePreview: [
        { path: PROPOSAL, content: expect.stringContaining('degraded: false, 2026-09-27') },
        { path: SUMMARY, content: 'proceed\n' },
      ],
    });
    // The engine's final output is the last thing merged.
    expect(sink.patches.at(-1)).toEqual(outcome.output);
    expect(sink.current()).toMatchObject({
      submitted: { verdict: 'proceed', note: 'one change request' },
      documents: [PROPOSAL, SUMMARY],
    });

    // Every document through the sink, attributed to the run's step and agent.
    expect(sink.written.map((w) => w.artifact.relativePath)).toEqual([PROPOSAL, SUMMARY]);
    expect(sink.written[0]?.meta).toEqual({ stepKey: 'intake-1/run-1', agentId: 'agent-1' });

    expect(host.events).toContainEqual(
      expect.objectContaining({ kind: 'deliverable.submitted', deliverableType: CONTRACT_ID }),
    );
    // No CR port was reached: no persister, no step comment.
    expect(touched).toEqual([]);
  });

  it('hydrates the draft from the sink: an already-submitted run is not asked again', async () => {
    const sink = new FakeDocumentSink({
      shape: STRUCTURED_DRAFT_SHAPE,
      contractId: CONTRACT_ID,
      toolCalls: [],
      findings: [],
      rejections: [],
      submitted: { verdict: 'reject', note: 'from the draft' },
    });
    const host = scriptedHost({ payload: { verdict: 'proceed', note: 'fresh' }, degraded: false });

    const outcome = delivered(await engine().runActivity(spec(), host, featureContext(sink)));

    expect(host.asked).toBe(0);
    expect(outcome.output['verdict']).toBe('reject');
    expect(touched).toEqual([]);
  });

  it('hands the gate and the tools the owner, the workspace, the facts and the sink’s draft', async () => {
    const sink = new FakeDocumentSink({ earlier: 'draft' });
    let started: FeatureToolsInput | undefined;
    let draftAtGate: Record<string, unknown> | null = null;
    const contract = featureContract({
      buildGateContext: async (input) => {
        gateInputs.push(input);
        draftAtGate = await input.readDraft();
        return { forbiddenNote: 'forbidden' };
      },
      onRunStart: (input) => {
        started = input;
        return Promise.resolve();
      },
    });

    await engine().runActivity(spec(contract), createNullHost('minimal'), featureContext(sink));

    const gateInput = gateInputs[0];
    expect(gateInput?.owner).toEqual(OWNER);
    expect(gateInput?.workspace).toEqual(featureContext(sink).workspace);
    expect(gateInput?.stepParameters).toEqual({ kind: 'request' });
    expect(gateInput?.priorOutputs).toEqual({ earlier: { verdict: 'proceed' } });
    // No code map in a missing workspace: the area rules are skipped.
    expect(gateInput).not.toHaveProperty('knownAreaIds');
    expect(draftAtGate).toEqual({ earlier: 'draft' });
    await gateInput?.mergeDraft({ fromTheGate: true });
    expect(sink.current()).toMatchObject({ fromTheGate: true });

    // The tools got the same facts, and nothing of a change request's.
    expect(toolInputs[0]).toMatchObject({ owner: OWNER, stepParameters: { kind: 'request' } });
    for (const field of ['activityRecordId', 'changeRequestId', 'worktreePath', 'persister']) {
      expect(toolInputs[0]).not.toHaveProperty(field);
    }
    // `onRunStart` is handed the very input the tools were built from.
    expect(started).toBe(toolInputs[0]);
  });

  it('reads the functional areas from the workspace', async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), 'engine-feature-'));
    await mkdir(path.join(cwd, '_rogo'), { recursive: true });
    await writeFile(
      path.join(cwd, '_rogo', 'policy.yaml'),
      'functionalArea: app\nname: App\npurpose: Everything.\n',
      'utf8',
    );
    const sink = new FakeDocumentSink();

    await engine().runActivity(
      spec(),
      createNullHost('minimal'),
      featureContext(sink, { workspace: { cwd, readOnlyDirs: [] } }),
    );

    expect(gateInputs[0]?.knownAreaIds).toEqual(['app']);
    expect(toolInputs[0]?.knownAreaIds).toEqual(['app']);
  });

  it('renders with the owner and stamps a degraded run', async () => {
    const sink = new FakeDocumentSink();
    const host = scriptedHost({ payload: { verdict: 'proceed', note: 'capped' }, degraded: true });

    const outcome = delivered(await engine().runActivity(spec(), host, featureContext(sink)));

    expect(outcome.degraded).toBe(true);
    expect(outcome.output.degraded).toBe(true);
    expect(sink.written[0]?.artifact.content).toContain('degraded: true, 2026-09-27');
  });

  it('a document the sink fails to write costs that document, not the run', async () => {
    const sink = new FakeDocumentSink();
    sink.failingPaths.add(SUMMARY);

    const outcome = delivered(
      await engine().runActivity(spec(), createNullHost('minimal'), featureContext(sink)),
    );

    expect(outcome.output.documents).toEqual([PROPOSAL]);
    expect(sink.current()).toMatchObject({ documents: [PROPOSAL] });
  });

  it('no submission: says so, and writes nothing', async () => {
    const sink = new FakeDocumentSink();
    const outcome = await engine().runActivity(
      spec(),
      scriptedHost({ payload: undefined, degraded: false }),
      featureContext(sink),
    );

    expect(outcome).toMatchObject({ delivered: false, reason: 'no_submit' });
    expect(!outcome.delivered && outcome.message).toContain(SUBMIT);
    expect(sink.written).toEqual([]);
    expect(sink.patches).toEqual([]);
  });
});

// ── Refusals and the audit record ────────────────────────────────────────────

describe('a feature run’s refusals and audit facts', () => {
  it('the schema refuses a stored payload; the decision names the owner', async () => {
    const sink = new FakeDocumentSink();
    const outcome = await engine().runActivity(
      spec(),
      createFinalizeHost({ verdict: 'maybe', note: '' }),
      featureContext(sink),
    );

    expect(outcome).toMatchObject({ delivered: false, reason: 'invalid', cause: 'schema' });
    const [decision] = audit.ofType('gate.decided');
    expect(decision?.subject).toEqual(SUBJECT);
    expect(decision?.payload).toMatchObject({ decision: 'deny', denyKind: 'schema' });
    expect(sink.written).toEqual([]);
    expect(sink.patches).toEqual([]);
  });

  it('the gate refuses a stored payload; the decision names the owner', async () => {
    const sink = new FakeDocumentSink();
    const outcome = await engine().runActivity(
      spec(),
      createFinalizeHost({ verdict: 'proceed', note: 'forbidden' }),
      featureContext(sink),
    );

    expect(outcome).toMatchObject({ delivered: false, reason: 'invalid', cause: 'gate' });
    expect(!outcome.delivered && outcome.message).toContain('note is forbidden');
    const [decision] = audit.ofType('gate.decided');
    expect(decision?.subject).toEqual(SUBJECT);
    expect(decision?.payload).toMatchObject({ decision: 'deny', denyKind: 'gate' });
    expect(sink.written).toEqual([]);
  });

  it('a live refusal reaches the model, is kept in the sink’s draft and audited on the owner', async () => {
    const sink = new FakeDocumentSink();
    const host = drivingHost([
      { tool: SUBMIT, input: { verdict: 'proceed', note: 'forbidden' } },
      { tool: SUBMIT, input: { verdict: 'proceed', note: 'repaired' } },
    ]);

    const outcome = delivered(await engine().runActivity(spec(), host, featureContext(sink)));

    expect(outcome.output['verdict']).toBe('proceed');
    expect(host.denials).toEqual(['note is forbidden']);
    expect(sink.patches[0]).toMatchObject({
      rejections: [{ kind: 'gate', issues: [], codes: ['gate_refused'] }],
    });
    const rejected = audit.ofType('submit.rejected');
    expect(rejected).toHaveLength(1);
    expect(rejected[0]?.subject).toEqual(SUBJECT);
    expect(rejected[0]?.payload).toMatchObject({
      contractId: CONTRACT_ID,
      submitTool: SUBMIT,
      layer: 'engine',
      kind: 'gate',
      attempt: 1,
    });
  });

  it('the allow carries the owner and no change request ids', async () => {
    const sink = new FakeDocumentSink();
    await engine().runActivity(spec(), createNullHost('minimal'), featureContext(sink));

    const [decision] = audit.ofType('gate.decided');
    expect(decision?.subject).toEqual(SUBJECT);
    expect(decision?.subject).not.toHaveProperty('changeRequestId');
    expect(decision?.subject).not.toHaveProperty('activityRecordId');
    expect(decision?.payload).toMatchObject({ contractId: CONTRACT_ID, decision: 'allow' });
  });

  it('refusals the host saw and the engine did not are audited on the owner too', async () => {
    const sink = new FakeDocumentSink();
    const host = scriptedHost({
      payload: { verdict: 'proceed', note: 'after two refusals' },
      degraded: false,
      submits: { attempts: 3, rejected: 2, lastRejection: 'expected object' },
    });

    await engine().runActivity(spec(), host, featureContext(sink));

    const rejected = audit.ofType('submit.rejected');
    expect(rejected.map((event) => event.subject)).toEqual([SUBJECT, SUBJECT]);
    expect(rejected.map((event) => event.payload.layer)).toEqual(['host', 'host']);
    // No rule of the contract's can be named for a call the engine never saw.
    expect(rejected.map((event) => event.payload.codes)).toEqual([
      ['host_refused'],
      ['host_refused'],
    ]);
  });
});

// ── prepare ──────────────────────────────────────────────────────────────────

describe('prepare for a feature', () => {
  it('composes the tools and the submit gate, and strips ask_owner without a dialogue', async () => {
    const sink = new FakeDocumentSink();
    const prepared = await engine().prepare(
      spec(),
      createNullHost('minimal'),
      featureContext(sink),
    );

    expect(prepared.session.sessionTools.tools.map((t) => t.name)).toEqual([NOTE, SUBMIT]);
    expect(prepared.session.allowedTools).not.toContain(toolWireName(SERVER, OWNER_DIALOGUE_TOOL));
    expect(prepared.session.tools).toEqual(['Read']);
    expect(prepared.session.disallowedTools).toEqual(['Write', 'Edit']);
    expect(prepared.outputSchema).toContain(toolWireName(SERVER, SUBMIT));
    expect(prepared.gateContext).toEqual({ forbiddenNote: 'forbidden' });
    expect(prepared.session.toolsInput.owner).toEqual(OWNER);

    const submit = prepared.session.sessionTools.tools.find((t) => t.name === SUBMIT);
    if (submit === undefined) throw new Error('no submit tool');
    await expect(submit.handler({ verdict: 'maybe' }, toolContext('c1'))).rejects.toThrow(
      /submit_feature_test schema invalid/,
    );
    await expect(
      submit.handler({ verdict: 'proceed', note: 'forbidden' }, toolContext('c2')),
    ).rejects.toThrow('note is forbidden');
    await expect(
      submit.handler({ verdict: 'proceed', note: 'fine' }, toolContext('c3')),
    ).resolves.toEqual({ submitted: true });

    expect(prepared.session.state.submitted()).toEqual({ verdict: 'proceed', note: 'fine' });
    expect(prepared.session.state.rejections().map((r) => r.kind)).toEqual(['schema', 'gate']);
    expect(sink.current()).toMatchObject({
      submitted: { verdict: 'proceed', note: 'fine' },
      deliverablePreview: [{ path: PROPOSAL }, { path: SUMMARY }],
    });
    expect(audit.ofType('submit.rejected').map((event) => event.subject)).toEqual([
      SUBJECT,
      SUBJECT,
    ]);
    expect(touched).toEqual([]);
  });

  it('keeps ask_owner and relays it through the host’s dialogue', async () => {
    const relayed: string[][] = [];
    const host: ActivityHost = {
      obtainSubmission: () => Promise.resolve({ payload: undefined, degraded: false }),
      ownerDialogue: (_ctx, _callId, questionIds) => {
        relayed.push(questionIds);
        return Promise.resolve({ answers: [] } as never);
      },
    };
    const prepared = await engine().prepare(spec(), host, featureContext(new FakeDocumentSink()));

    const ask = prepared.session.sessionTools.tools.find((t) => t.name === OWNER_DIALOGUE_TOOL);
    await ask?.handler({ question: 'which repository?' }, toolContext('c1'));
    expect(relayed).toEqual([['q1']]);
  });
});

// ── The run kind is checked ──────────────────────────────────────────────────

// A CR's contract and context, for the pairings the engine must refuse and
// the one it must keep running as before.
const CR_SCHEMA = z.object({ verdict: z.enum(['approve', 'revise']) });
type CrPayload = z.infer<typeof CR_SCHEMA>;
const CR_SUBMIT = 'submit_cr_test';
const RECORD = 'record-1';

function crContract(): StructuredContract<CrPayload, null> {
  return {
    id: 'cr_test@1',
    activityType: 'cr_test',
    serverName: 'rogo_cr_test',
    submitTool: CR_SUBMIT,
    schema: CR_SCHEMA,
    buildTools: (input) => {
      const state = new DraftState<CrPayload>('cr_test@1');
      return {
        sessionTools: {
          serverName: 'rogo_cr_test',
          tools: [
            buildSubmitTool({
              contract: { schema: CR_SCHEMA, submitTool: CR_SUBMIT },
              description: 'Submit.',
              inputSchemaShape: CR_SCHEMA.shape,
              activityRecordId: input.activityRecordId,
              persister: input.persister,
              state,
            }),
          ],
        },
        state,
      };
    },
    buildGateContext: () => Promise.resolve(null),
    gate: () => null,
    render: (payload, ctx) => [
      {
        artifactType: 'document',
        relativePath: `_rogo/change-requests/CR-${String(ctx.crNumber)}-${ctx.crSlug}/cr-test.md`,
        content: `${payload.verdict}\n`,
      },
    ],
    scenarios: ['minimal'],
    nullPayload: () => ({ verdict: 'approve' }),
    toOutput: (payload) => ({
      shape: 'structured',
      summary: payload.verdict,
      contractId: 'cr_test@1',
      payload,
      documents: [],
    }),
    allowedTools: [toolWireName('rogo_cr_test', CR_SUBMIT)],
    disallowedTools: [],
  };
}

function crContext(over: Partial<CrRunContext> = {}): CrRunContext {
  return {
    activityRecordId: RECORD,
    changeRequestId: 'cr-1',
    phaseId: null,
    planPhaseId: null,
    activityType: 'cr_test',
    crNumber: 7,
    crSlug: 'seven',
    crTitle: 'Seven',
    worktreePath: '/nonexistent/worktree',
    crDocsDir: '/nonexistent/worktree/_rogo/change-requests/CR-7-seven',
    stepKey: 'step-1/cycle-1',
    priorOutputs: {},
    stepParameters: {},
    documents: null,
    today: '2026-09-27',
    agentId: 'agent-1',
    ...over,
  };
}

// The engine as an untyped caller sees it: the overloads refuse both
// mismatches at compile time, so only a cast reaches the runtime check.
interface UntypedEngine {
  prepare(spec: unknown, host: ActivityHost, context: unknown): Promise<unknown>;
  runActivity(spec: unknown, host: ActivityHost, context: unknown): Promise<EngineOutcome>;
}

describe('the run kind', () => {
  it('tells a feature’s context from a CR’s', () => {
    expect(isFeatureRun(featureContext(new FakeDocumentSink()))).toBe(true);
    expect(isFeatureRun(crContext())).toBe(false);
    expect(isFeatureRun(crContext({ owner: activityOwner(RECORD, 'cr-1') }))).toBe(false);
  });

  it('refuses a feature’s contract given a change request’s context', async () => {
    const untyped = engine() as unknown as UntypedEngine;
    const host = scriptedHost({ payload: { verdict: 'proceed', note: 'x' }, degraded: false });

    const run = untyped.runActivity(spec(), host, crContext());
    await expect(run).rejects.toBeInstanceOf(RunKindMismatchError);
    await expect(run).rejects.toThrow(
      `Contract "${CONTRACT_ID}" runs as a feature's run and was given a change request's activity.`,
    );
    await expect(untyped.prepare(spec(), host, crContext())).rejects.toBeInstanceOf(
      RunKindMismatchError,
    );
    expect(host.asked).toBe(0);
    expect(gateInputs).toEqual([]);
    expect(touched).toEqual([]);
  });

  it('refuses a change request’s contract given a feature’s context', async () => {
    const untyped = engine() as unknown as UntypedEngine;
    const sink = new FakeDocumentSink();
    const host = scriptedHost({ payload: { verdict: 'approve' }, degraded: false });
    const crSpec = { contract: crContract(), activityRole: 'designer' };

    const run = untyped.runActivity(crSpec, host, featureContext(sink));
    await expect(run).rejects.toBeInstanceOf(RunKindMismatchError);
    await expect(run).rejects.toThrow(
      `Contract "cr_test@1" runs as a change request's activity and was given a feature's run.`,
    );
    await expect(untyped.prepare(crSpec, host, featureContext(sink))).rejects.toBeInstanceOf(
      RunKindMismatchError,
    );
    expect(host.asked).toBe(0);
    expect(sink.patches).toEqual([]);
    expect(touched).toEqual([]);
  });

  describe('a change request’s context that names its owner', () => {
    let store: InMemoryStore;
    let persister: FakeArtifactPersister;

    beforeEach(() => {
      store = createInMemoryStore();
      persister = new FakeArtifactPersister(store);
      registerDecisionMemory(new FakeDecisionMemory());
      registerPriorOutputReader(new FakePriorOutputReader());
      store.activityRecords.set(RECORD, {
        id: RECORD,
        changeRequestId: 'cr-1',
        phaseId: null,
        activityType: 'cr_test',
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
    });

    afterEach(() => {
      resetDecisionMemory();
      resetPriorOutputReader();
    });

    it('runs the change request’s path, subject and record as before', async () => {
      const cr = createEngine({ persister, comments: new TestStepComments(store), audit });

      const outcome = await cr.runActivity(
        { contract: crContract(), activityRole: 'designer' },
        createNullHost('minimal'),
        crContext({ owner: activityOwner(RECORD, 'cr-1') }),
      );

      expect(outcome.delivered).toBe(true);
      expect(audit.ofType('gate.decided')[0]?.subject).toEqual({
        changeRequestId: 'cr-1',
        activityRecordId: RECORD,
        activityType: 'cr_test',
      });
      expect(persister.writtenArtifacts.map((w) => w.activityRecordId)).toEqual([RECORD]);
      expect(store.activityRecords.get(RECORD)?.outputData).toMatchObject({
        contractId: 'cr_test@1',
        documents: ['_rogo/change-requests/CR-7-seven/cr-test.md'],
      });
    });
  });
});

// ── The registry ─────────────────────────────────────────────────────────────

describe('feature contract registry', () => {
  afterEach(() => {
    resetFeatureContracts();
    resetStructuredContracts();
  });

  it('registers and returns a feature contract by id, apart from a CR’s', () => {
    const contract = featureContract();
    registerFeatureContract(contract);
    registerFeatureContract(contract);
    expect(getFeatureContract(CONTRACT_ID)).toBe(contract);
    expect(() => getFeatureContract('nope@1')).toThrow(/not registered/);
  });

  it('refuses a second object under one id, and an id a CR contract holds', () => {
    registerFeatureContract(featureContract());
    expect(() => {
      registerFeatureContract(featureContract());
    }).toThrow(/already registered/);

    const cr = crContract();
    registerStructuredContract(cr);
    expect(() => {
      registerFeatureContract(featureContract({ id: cr.id }));
    }).toThrow(/collides/);
  });
});
