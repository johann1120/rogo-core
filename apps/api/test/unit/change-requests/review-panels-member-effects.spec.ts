// A panel member has no side effects beyond its own step folder and record
// (_plans/review-panels.md 3.7, 3.8, and 5.3's audit tags), through the ONE
// engine on fakes: an approving design-review member promotes no decision; a
// member's CR-wide document lands in its step folder and the record, the
// commit's paths and the produced document all name the moved path; a
// rejecting member's reject comment stays on its own record; every fact the
// engine records for a member or a consolidator names its place on the panel;
// and a single reviewer's `run_check` runs in the worktree (a member's own
// look-only copy went with review panels, obligation-list-review-and-scoped-
// revision 5.2). The member machinery stays, dormant, for a producer panel
// (`_plans/design-panel.md`) — and the design members it now serves (mvp-rework 09, at the end).

/* eslint-disable security/detect-non-literal-fs-filename -- a temp worktree the test itself creates */

import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { flatLegacyView } from '@rogo/api-schemas';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { AgentArtifact } from '../../../src/agent-execution/core/domain/agent.js';
import type { SessionToolContext } from '../../../src/agent-execution/core/ports/session-tools.js';
import { codeReviewContract } from '../../../src/change-requests/core/activities/code-review/contract.js';
import { solutionDesignContract } from '../../../src/change-requests/core/activities/solution-design/contract.js';
import type { DesignGateContext } from '../../../src/change-requests/core/activities/solution-design/gate.js';
import { nullDesignPayload } from '../../../src/change-requests/core/activities/solution-design/null-payload.js';
import type { PanelRunContext } from '../../../src/change-requests/core/domain/activity-panel.js';
import { askPersonFor } from '../../../src/change-requests/core/human-loop/asks/ask-person-for.js';
import { ASK_PERSON_TOOL } from '../../../src/change-requests/core/human-loop/asks/tool.js';
import {
  registerPriorOutputReader,
  resetPriorOutputReader,
} from '../../../src/change-requests/core/ports/PriorOutputReader.port.js';
import {
  registerVerificationRunner,
  resetVerificationRunner,
} from '../../../src/change-requests/core/ports/VerificationRunner.port.js';
import type {
  ActivityHost,
  EngineRunContext,
  ObtainInput,
  StructuredContract,
} from '../../../src/change-requests/core/structured-contract/index.js';
import {
  buildSubmitTool,
  createEngine,
  createFinalizeHost,
  DraftState,
  outputOf as structuredOutputOf,
  toolWireName,
  VALIDATION_OUTPUT_KEY,
} from '../../../src/change-requests/core/structured-contract/index.js';
import { memberArtifacts } from '../../../src/change-requests/core/structured-contract/panel/member-artifacts.js';
import { emptyValidationRecord } from '../../../src/change-requests/core/structured-contract/validation-record.js';
import { completionWorkspaceFor } from '../../../src/change-requests/infrastructure/agents/execution/completion-workspace.js';
import type { KnownFactsEnginePort } from '../../../src/governance/core/known-facts/engine-port.js';
import {
  registerCoChangeIndex,
  resetCoChangeIndex,
} from '../../../src/governance/core/ports/CoChangeIndex.port.js';
import {
  registerDecisionMemory,
  resetDecisionMemory,
} from '../../../src/governance/core/ports/DecisionMemory.port.js';
import { FakeArtifactPersister } from '../../../src/shared/core/ports/__fakes__/FakeArtifactPersister.js';
import { FakeAuditEmitter } from '../../../src/shared/core/ports/__fakes__/FakeAuditEmitter.js';
import { FakeCoChangeIndex } from '../../../src/shared/core/ports/__fakes__/FakeCoChangeIndex.js';
import { FakeDecisionMemory } from '../../../src/shared/core/ports/__fakes__/FakeDecisionMemory.js';
import { FakePriorOutputReader } from '../../../src/shared/core/ports/__fakes__/FakePriorOutputReader.js';
import { FakeVerificationRunner } from '../../../src/shared/core/ports/__fakes__/FakeVerificationRunner.js';
import {
  createInMemoryStore,
  type InMemoryStore,
} from '../../../src/shared/core/ports/__fakes__/store.js';
import { runReadsWithChecks, specRunTools } from '../../_helpers/run-tools.js';
import { TestPersonAsks } from '../../_helpers/store-asks.js';
import { commentsIn, TestStepComments } from '../../_helpers/store-records.js';

// ── The pure rewrite ─────────────────────────────────────────────────────────

const DOCS = '_rogo/change-requests/CR-7-engine';
const MEMBER_KEY = 'default-cr-3--design_review_l2~m1/cycle-2';
const MEMBER_DIR = `${DOCS}/steps/${MEMBER_KEY}`;

function doc(relativePath: string): AgentArtifact {
  return { relativePath, content: `# ${relativePath}\n`, artifactType: 'document' };
}

const AT = { crNumber: 7, crSlug: 'engine', stepKey: MEMBER_KEY };

describe('memberArtifacts', () => {
  it('moves every CR-wide document into the member’s step folder, under its own name', () => {
    const moved = memberArtifacts(
      [
        doc(`${DOCS}/design/review.md`),
        doc(`${DOCS}/implementation/code-review.md`),
        doc(`${DOCS}/final-review.md`),
      ],
      AT,
    );
    expect(moved.map((a) => a.relativePath)).toEqual([
      `${MEMBER_DIR}/review.md`,
      `${MEMBER_DIR}/code-review.md`,
      `${MEMBER_DIR}/final-review.md`,
    ]);
    expect(moved[0]?.content).toBe(`# ${DOCS}/design/review.md\n`);
    expect(moved[0]?.artifactType).toBe('document');
  });

  it('leaves a document already in the folder where it is', () => {
    expect(memberArtifacts([doc(`${MEMBER_DIR}/notes.md`)], AT)).toEqual([
      doc(`${MEMBER_DIR}/notes.md`),
    ]);
  });

  it('names a taken name by its path below the docs folder, never overwriting', () => {
    const moved = memberArtifacts(
      [
        doc(`${DOCS}/design/review.md`),
        doc(`${DOCS}/planning/review.md`),
        doc(`${DOCS}/assessment/output.md`),
        doc(`${MEMBER_DIR}/result.json`),
      ],
      AT,
    );
    expect(moved.map((a) => a.relativePath)).toEqual([
      `${MEMBER_DIR}/review.md`,
      `${MEMBER_DIR}/planning-review.md`,
      `${MEMBER_DIR}/assessment-output.md`,
      `${MEMBER_DIR}/result.json`,
    ]);
    expect(new Set(moved.map((a) => a.relativePath)).size).toBe(moved.length);
  });

  it('moves a document outside the CR docs folder too: a member writes nothing else', () => {
    expect(memberArtifacts([doc('_rogo/decisions/dm-7-x.md')], AT)[0]?.relativePath).toBe(
      `${MEMBER_DIR}/dm-7-x.md`,
    );
  });
});

// ── The engine, on fakes ─────────────────────────────────────────────────────

const schema = z.object({
  verdict: z.enum(['approve', 'revise']),
  note: z.string().min(1),
});
type Payload = z.infer<typeof schema>;

const SERVER = 'rogo_panel_test';
const SUBMIT = 'submit_panel_test';
const CONTRACT_ID = 'panel_test@1';
const TYPE = 'design_review_l2';

// A design review in miniature: it renders the CR-wide `design/review.md`, and
// its type and role are what the decision promotion keys on.
function contract(): StructuredContract<Payload, Record<string, never>> {
  return {
    id: CONTRACT_ID,
    activityType: TYPE,
    serverName: SERVER,
    submitTool: SUBMIT,
    schema,
    buildTools: (input) => {
      const state = new DraftState<Payload>(CONTRACT_ID);
      return {
        sessionTools: {
          serverName: SERVER,
          tools: [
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
    buildGateContext: () => Promise.resolve({}),
    gate: (payload) => (payload.note === 'forbidden' ? 'note is forbidden' : null),
    render: (payload, ctx) => [
      {
        artifactType: 'document',
        relativePath: `_rogo/change-requests/CR-${String(ctx.crNumber)}-${ctx.crSlug}/design/review.md`,
        content: `# ${payload.verdict}\n\n${payload.note}\n`,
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
    // Panel-capable, items-free: a consolidator over approving members owes no disposition.
    consolidate: {
      itemsOf: () => [],
      renderMembers: () => '',
      reviseBy: 'panel',
      owes: 'blockers',
      leadBlock: 'panel-consolidate.md',
    },
    allowedTools: [toolWireName(SERVER, SUBMIT), 'Read'],
    disallowedTools: ['Write', 'Edit'],
  };
}

const SINGLE_RECORD = 'record-single';
const M1_RECORD = 'record-m1';
const M2_RECORD = 'record-m2';
const CONSOLIDATOR_RECORD = 'record-consolidator';

const MEMBER = (key: string): PanelRunContext => ({ role: 'member', key });
const CONSOLIDATOR: PanelRunContext = {
  role: 'consolidator',
  members: [
    {
      key: 'm1',
      agentId: 'agent-m1',
      agentName: 'm1',
      family: 'anthropic',
      ranOnFamily: 'anthropic',
      recordId: M1_RECORD,
      stepKey: MEMBER_KEY,
      outputData: { decision: 'approved', structuredVerdict: { verdict: 'approve', note: 'ok' } },
    },
  ],
};

let store: InMemoryStore;
let persister: FakeArtifactPersister;
let comments: TestStepComments;
let audit: FakeAuditEmitter;
let reader: FakePriorOutputReader;
let worktree: string;

function seedRecord(id: string): void {
  store.activityRecords.set(id, {
    id,
    changeRequestId: 'cr-1',
    phaseId: null,
    activityType: TYPE,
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
}

function context(over: Partial<EngineRunContext> = {}): EngineRunContext {
  return {
    activityRecordId: SINGLE_RECORD,
    changeRequestId: 'cr-1',
    phaseId: null,
    planPhaseId: null,
    activityType: TYPE,
    crNumber: 7,
    crSlug: 'engine',
    crTitle: 'Engine',
    worktreePath: worktree,
    crDocsDir: path.join(worktree, DOCS),
    stepKey: 'default-cr-3--design_review_l2/cycle-2',
    priorOutputs: {},
    stepParameters: { cycle: 2 },
    documents: null,
    today: '2026-10-10',
    agentId: 'agent-single',
    ...over,
  };
}

const memberContext = (key: string, record: string): EngineRunContext =>
  context({
    activityRecordId: record,
    agentId: `agent-${key}`,
    stepKey: `default-cr-3--design_review_l2~${key}/cycle-2`,
    panel: MEMBER(key),
  });

function engine() {
  return createEngine({
    ...specRunTools(),
    persister,
    comments,
    audit,
  });
}

async function review(ctx: EngineRunContext, payload: Payload) {
  const outcome = await engine().runActivity(
    { contract: contract(), activityRole: 'reviewer' },
    createFinalizeHost(payload),
    ctx,
  );
  if (!outcome.delivered) throw new Error(`not delivered: ${outcome.message}`);
  return outcome;
}

function outputOf(record: string): Record<string, unknown> {
  const out = store.activityRecords.get(record)?.outputData;
  if (out === null || out === undefined) throw new Error(`no outputData on ${record}`);
  return out;
}

// The design this review approves proposes one decision.
function designProposesADecision(): void {
  reader.set('cr-1', 'solution_architect', {
    shape: 'structured',
    payload: {
      decisions: [
        {
          slug: 'queue-over-cron',
          title: 'Queue consumer over cron sweep',
          context: 'Cron missed windows and nobody noticed for a day.',
          decision: 'Consume from the queue instead of sweeping on a timer.',
          consequences: 'Recovery is immediate; we now depend on the queue being up.',
          reversibility: 'two_way',
          areas: [],
          tags: [],
        },
      ],
    },
  });
}

const DECISION_FILE = '_rogo/decisions/dm-7-queue-over-cron.md';

beforeEach(async () => {
  worktree = await mkdtemp(path.join(tmpdir(), 'rogo-panel-member-'));
  await mkdir(path.join(worktree, '_rogo', 'decisions'), { recursive: true });
  store = createInMemoryStore();
  persister = new FakeArtifactPersister(store);
  comments = new TestStepComments(store);
  audit = new FakeAuditEmitter();
  reader = new FakePriorOutputReader();
  registerDecisionMemory(new FakeDecisionMemory());
  registerPriorOutputReader(reader);
  for (const id of [SINGLE_RECORD, M1_RECORD, M2_RECORD, CONSOLIDATOR_RECORD]) seedRecord(id);
});

afterEach(async () => {
  resetDecisionMemory();
  resetPriorOutputReader();
  resetVerificationRunner();
  await rm(worktree, { recursive: true, force: true });
});

describe('a member’s approval promotes nothing (3.7)', () => {
  it('a single design reviewer’s approval promotes the design’s decision — the control', async () => {
    designProposesADecision();
    const outcome = await review(context(), { verdict: 'approve', note: 'sound' });
    expect(outcome.artifacts.map((a) => a.relativePath)).toContain(DECISION_FILE);
    expect(persister.writtenArtifacts.map((w) => w.artifact.relativePath)).toContain(DECISION_FILE);
  });

  it('an approving design-review member promotes no decision, and writes no decision file', async () => {
    designProposesADecision();
    const outcome = await review(memberContext('m1', M1_RECORD), {
      verdict: 'approve',
      note: 'sound',
    });
    expect(outcome.artifacts.map((a) => a.relativePath)).not.toContain(DECISION_FILE);
    expect(
      persister.writtenArtifacts.filter((w) =>
        w.artifact.relativePath.startsWith('_rogo/decisions'),
      ),
    ).toEqual([]);
  });

  it('the consolidator’s approval — the step’s one output — still promotes', async () => {
    designProposesADecision();
    const outcome = await review(
      context({ activityRecordId: CONSOLIDATOR_RECORD, panel: CONSOLIDATOR }),
      { verdict: 'approve', note: 'sound' },
    );
    expect(outcome.artifacts.map((a) => a.relativePath)).toContain(DECISION_FILE);
  });
});

describe('an approval’s known facts (10.0)', () => {
  const FACTS_FILE = '_rogo/facts/visual-ui.md';
  const knownFacts: KnownFactsEnginePort = {
    forVerifier: () => Promise.resolve([]),
    forRun: () => Promise.reject(new Error('unused')),
    propose: () => Promise.reject(new Error('unused')),
    handOff: () => Promise.resolve([doc(FACTS_FILE)]),
  };

  it('are written into the worktree before the host is told to commit them', async () => {
    const outcome = await createEngine({
      ...specRunTools(),
      persister,
      comments,
      audit,
      knownFacts,
    }).runActivity(
      { contract: contract(), activityRole: 'reviewer' },
      createFinalizeHost({ verdict: 'approve', note: 'sound' }),
      context(),
    );
    if (!outcome.delivered) throw new Error(`not delivered: ${outcome.message}`);
    expect(outcome.artifacts.map((a) => a.relativePath)).toContain(FACTS_FILE);
    expect(persister.writtenArtifacts.map((w) => w.artifact.relativePath)).toContain(FACTS_FILE);
  });
});

describe('a member’s CR-wide document lands in its step folder (3.7)', () => {
  it('the record’s documents, the commit’s paths and the produced document name the moved path', async () => {
    const outcome = await review(memberContext('m1', M1_RECORD), {
      verdict: 'revise',
      note: 'the retry has no bound',
    });
    const moved = `${DOCS}/steps/default-cr-3--design_review_l2~m1/cycle-2/review.md`;

    expect(outcome.output.documents).toEqual([moved]);
    expect(outputOf(M1_RECORD)['documents']).toEqual([moved]);
    // What the executor commits as the step's extra paths.
    expect(outcome.artifacts.map((a) => a.relativePath)).toEqual([moved]);
    expect(
      persister.writtenArtifacts.map((w) => [w.activityRecordId, w.artifact.relativePath]),
    ).toEqual([[M1_RECORD, moved]]);
    // Kept under its own unique path, so it is readable after the CR closes.
    expect(store.producedDocuments.get(`cr-1:${moved}`)?.recordId).toBe(M1_RECORD);
    expect(store.producedDocuments.has(`cr-1:${DOCS}/design/review.md`)).toBe(false);
  });

  it('two members never write the same path; a single run still writes the CR-wide one', async () => {
    await review(memberContext('m1', M1_RECORD), { verdict: 'approve', note: 'fine' });
    await review(memberContext('m2', M2_RECORD), { verdict: 'approve', note: 'fine' });
    await review(context(), { verdict: 'approve', note: 'fine' });
    expect(persister.writtenArtifacts.map((w) => w.artifact.relativePath)).toEqual([
      `${DOCS}/steps/default-cr-3--design_review_l2~m1/cycle-2/review.md`,
      `${DOCS}/steps/default-cr-3--design_review_l2~m2/cycle-2/review.md`,
      `${DOCS}/design/review.md`,
    ]);
  });
});

describe('a rejecting member’s reject comment (3.7)', () => {
  it('stays on the member’s own record, in its agent’s name', async () => {
    await review(memberContext('m2', M2_RECORD), {
      verdict: 'revise',
      note: 'name who may call it',
    });
    const filed = commentsIn(store);
    expect(filed.map((c) => [c.activityRecordId, c.authorId, c.commentText])).toEqual([
      [M2_RECORD, 'agent-m2', 'name who may call it'],
    ]);
  });
});

// ── The engine's audit facts carry the panel (5.3) ───────────────────────────

// Drives the composed submit tool as a model would: a refused call, then one that passes.
function submittingHost(payloads: Payload[]): ActivityHost {
  return {
    obtainSubmission: async (input: ObtainInput) => {
      const tool = input.session.sessionTools.tools.find((t) => t.name === SUBMIT);
      if (tool === undefined) throw new Error('no submit tool');
      for (const [index, payload] of payloads.entries()) {
        try {
          await tool.handler(payload, toolContext(`call-${String(index + 1)}`));
        } catch {
          // The refusal reached the model; the engine recorded it.
        }
      }
      const payload = input.session.state.submitted();
      return payload === undefined
        ? { payload: undefined, degraded: false, reason: 'no_submit' }
        : { payload, degraded: false };
    },
  };
}

function toolContext(callId: string): SessionToolContext {
  return {
    callId,
    emitEvent: () => {
      // The engine's own facts are what these specs read.
    },
    awaitOwnerAnswer: () => Promise.reject(new Error('no owner')),
  };
}

async function factsOf(ctx: EngineRunContext) {
  audit.clear();
  const outcome = await engine().runActivity(
    { contract: contract(), activityRole: 'reviewer' },
    submittingHost([
      { verdict: 'revise', note: 'forbidden' },
      { verdict: 'revise', note: 'a real reason' },
    ]),
    ctx,
  );
  expect(outcome.delivered).toBe(true);
  return audit.events.map((event) => ({ type: event.type, panel: event.subject.panel }));
}

describe('the engine’s facts name the run’s place on the panel (5.3)', () => {
  it('a member’s and the consolidator’s gate.decided, submit.rejected and review.decided carry it', async () => {
    const single = await factsOf(context());
    const member = await factsOf(memberContext('m1', M1_RECORD));
    const consolidator = await factsOf(
      context({ activityRecordId: CONSOLIDATOR_RECORD, panel: CONSOLIDATOR }),
    );

    const types = single.map((fact) => fact.type);
    expect(types).toEqual(['submit.rejected', 'gate.decided', 'review.decided']);
    expect(single.every((fact) => fact.panel === undefined)).toBe(true);
    expect(member.map((fact) => fact.type)).toEqual(types);
    expect(member.every((fact) => fact.panel?.role === 'member' && fact.panel.key === 'm1')).toBe(
      true,
    );
    expect(consolidator.map((fact) => fact.type)).toEqual(types);
    expect(consolidator.every((fact) => fact.panel?.role === 'consolidator')).toBe(true);
    expect(consolidator.every((fact) => fact.panel !== undefined && !('key' in fact.panel))).toBe(
      true,
    );
  });
});

// ── run_check runs in the member's own workspace (3.8) ───────────────────────

// The `run_check` tool as the engine composes it for this context.
async function runCheckOf(
  reviewContract: StructuredContract,
  ctx: EngineRunContext,
  runner: FakeVerificationRunner,
) {
  const prepared = await createEngine({
    ...specRunTools(),
    runReads: runReadsWithChecks(runner),
    persister,
    comments,
    audit,
  }).prepare({ contract: reviewContract, activityRole: 'reviewer' }, createFinalizeHost({}), ctx);
  const tool = prepared.session.sessionTools.tools.find((t) => t.name === 'run_check');
  if (tool === undefined) throw new Error('no run_check');
  return tool;
}

// A member's own look-only copy for its checks went with review panels
// (obligation-list-review-and-scoped-revision 5.2): every run_check runs in the worktree.
describe('run_check (3.8, retired)', () => {
  let runner: FakeVerificationRunner;

  beforeEach(() => {
    runner = new FakeVerificationRunner();
    registerVerificationRunner(runner);
  });

  it('a single reviewer’s run_check still runs in the worktree', async () => {
    const tool = await runCheckOf(
      codeReviewContract,
      context({ activityType: 'code_review', stepKey: 'default-phase-2--code_review/cycle-1' }),
      runner,
    );
    await tool.handler({ check: 'lint' }, toolContext('c1'));
    expect(runner.calls.map((call) => call.worktreePath)).toEqual([worktree]);
  });
});

// ── A design member (_plans/mvp-rework/09-design-panel.md, "Members") ────────
//
// The REAL high-level design contract run as a panel member: its documents and ADR files move
// into its own step folder, it promotes nothing, and it runs no in-session judge — its completion
// workspace offers none, and its delivered validation summary carries no `judge` — and it is
// offered no `ask_person` (05) where the setting would give a single designer and the
// consolidator one. Readers skip a member's record
// whatever its type (`isPanelMember`, the prior-output reader contract's design case).

const DESIGN_MEMBER_KEY = 'default-cr-3--solution_architect~m1/cycle-1';

function designContext(over: Partial<EngineRunContext> = {}): EngineRunContext {
  return context({
    activityType: 'solution_architect',
    stepKey: 'default-cr-3--solution_architect/cycle-1',
    stepParameters: { cycle: 1 },
    priorOutputs: {
      design_triage: { depth: 'full', payload: { mustCover: [], requiredAnalyses: [] } },
      request_intake: { submitted: { requirements: [{ id: 'R1' }, { id: 'R2' }] } },
    },
    ...over,
  });
}

async function design(ctx: EngineRunContext) {
  registerCoChangeIndex(new FakeCoChangeIndex());
  try {
    const outcome = await engine().runActivity(
      { contract: solutionDesignContract, activityRole: 'designer' },
      createFinalizeHost(structuredClone(nullDesignPayload('full', ['R1', 'R2']))),
      ctx,
    );
    if (!outcome.delivered) throw new Error(`not delivered: ${outcome.message}`);
    return outcome;
  } finally {
    resetCoChangeIndex();
  }
}

describe('a design member has no side effects beyond its step folder (09)', () => {
  it('a single architect writes the CR-wide design and its decision files — the control', async () => {
    const outcome = await design(designContext());
    const paths = outcome.artifacts.map((a) => a.relativePath);
    expect(paths).toContain(`${DOCS}/design/design.md`);
  });

  it('a member writes only under its own step folder, and promotes nothing', async () => {
    const outcome = await design(
      designContext({
        activityRecordId: M1_RECORD,
        agentId: 'agent-m1',
        stepKey: DESIGN_MEMBER_KEY,
        panel: MEMBER('m1'),
      }),
    );
    const dir = `${DOCS}/steps/${DESIGN_MEMBER_KEY}/`;
    const written = persister.writtenArtifacts.map((w) => w.artifact.relativePath);
    expect(written.length).toBeGreaterThan(0);
    expect(written.filter((p) => !p.startsWith(dir))).toEqual([]);
    expect(written).toContain(`${dir}design.md`);
    expect(written.some((p) => p.startsWith('_rogo/decisions'))).toBe(false);
    // The artifacts the step commits are exactly what it wrote: no promoted decision or policy.
    expect(outcome.artifacts.map((a) => a.relativePath)).toEqual(written);
    expect(outputOf(M1_RECORD)['documents']).toEqual(outcome.output.documents);
  });
});

// The design's own members, as the consolidator is handed them: two minimal designs.
const DESIGN_CONSOLIDATOR: PanelRunContext = {
  role: 'consolidator',
  members: ['m1', 'm2'].map((key) => ({
    key,
    agentId: `agent-${key}`,
    agentName: key,
    family: 'anthropic',
    ranOnFamily: 'anthropic',
    recordId: `record-${key}`,
    stepKey: `default-cr-3--solution_architect~${key}/cycle-1`,
    outputData: {
      shape: 'structured',
      contractId: solutionDesignContract.id,
      payload: nullDesignPayload('minimal', ['R1', 'R2']),
    },
  })),
};

// A host that can deliver an ask, finalizing a full design.
function askingHost(): ActivityHost {
  return {
    ...createFinalizeHost(structuredClone(nullDesignPayload('full', ['R1', 'R2']))),
    personAsk: 'end_attempt',
  };
}

// Whether a run of the high-level design is offered `ask_person` (and allows it).
async function offered(ctx: EngineRunContext): Promise<boolean> {
  registerCoChangeIndex(new FakeCoChangeIndex());
  try {
    const prepared = await createEngine({
      ...specRunTools(),
      persister,
      comments,
      audit,
      personAsks: { store: new TestPersonAsks() },
    }).prepare({ contract: solutionDesignContract, activityRole: 'designer' }, askingHost(), ctx);
    const tool = prepared.session.sessionTools.tools.some((t) => t.name === ASK_PERSON_TOOL);
    const allowed = prepared.session.allowedTools.includes(
      toolWireName(solutionDesignContract.serverName, ASK_PERSON_TOOL),
    );
    expect(allowed).toBe(tool);
    return tool;
  } finally {
    resetCoChangeIndex();
  }
}

describe('a design member is offered no ask tool (09, 05)', () => {
  // A run the frozen settings let ask, on a host that can deliver one.
  const ASK_RUN = { maxPerStep: 3, askedSoFar: 0, priorItems: [], judgeDeadlineMs: 1000 };

  it('a single designer and the consolidator are offered `ask_person` — the control', async () => {
    expect(await offered(designContext({ askPerson: ASK_RUN }))).toBe(true);
    expect(
      await offered(
        designContext({
          activityRecordId: CONSOLIDATOR_RECORD,
          askPerson: ASK_RUN,
          panel: DESIGN_CONSOLIDATOR,
        }),
      ),
    ).toBe(true);
  });

  it('a member is not, even with the run’s ask settings handed to it', async () => {
    expect(
      await offered(
        designContext({
          activityRecordId: M1_RECORD,
          agentId: 'agent-m1',
          stepKey: DESIGN_MEMBER_KEY,
          panel: MEMBER('m1'),
          askPerson: ASK_RUN,
        }),
      ),
    ).toBe(false);
    // And the executor never hands it any: a member's seat asks nothing.
    const frozen = { 'workflow.askPerson.activities': ['solution_architect'] };
    expect(askPersonFor(frozen, 'solution_architect', { member: true })).toBeNull();
    expect(askPersonFor(frozen, 'solution_architect', { member: false })).not.toBeNull();
  });
});

// A run's completion workspace, as the model agent builds it.
function workspaceFor(panel?: PanelRunContext) {
  return completionWorkspaceFor({
    repositoryId: 'repo-1',
    changeRequestId: 'cr-1',
    worktreePath: '/nonexistent',
    ...(panel !== undefined && { panel }),
  });
}

// The obligation judge is retired (verified-review-cycle 11.4): no run's workspace offers one, and
// no delivered summary reports on it unless its record holds a judge round from before. A member's
// workspace still offers no verifier — the consolidator's delivery is the one verified.
describe('no run carries an in-session judge (09, 11.4)', () => {
  it('no completion workspace offers a judge; a member’s offers no verifier either', () => {
    for (const workspace of [
      workspaceFor(MEMBER('m1')),
      workspaceFor(),
      workspaceFor(CONSOLIDATOR),
    ]) {
      expect('judgeObligations' in workspace).toBe(false);
    }
    expect(workspaceFor(MEMBER('m1')).claimVerification).toBe('panel_member');
    expect('verifyClaims' in workspaceFor()).toBe(true);
  });

  it('a delivered validation summary carries no judge', () => {
    const payload = nullDesignPayload('full', ['R1', 'R2']);
    const ctx = DESIGN_OUTPUT_CTX;
    const record = emptyValidationRecord('record-x');
    // As the legacy readers see it: the flat view of the record (doer-reviewer 2.6).
    const single = flatLegacyView(
      structuredOutputOf(solutionDesignContract, payload, ctx, record, {}),
    );
    expect(VALIDATION_OUTPUT_KEY).toBe('validation');
    expect(single['validation']).not.toHaveProperty('judge');
    expect(single['validation']).toHaveProperty('readyCheck');
  });
});

// What `toOutput` reads of the design's gate context.
const DESIGN_OUTPUT_CTX: DesignGateContext = {
  triage: { depth: 'full', mustCover: [], requiredAnalyses: [] },
  requirementIds: ['R1', 'R2'],
  draft: { decisions: () => [], contradictionFlags: () => [] },
  listing: null,
  knownDecisionMemoryIds: [],
  documents: { profile: null, pathExists: null, acceptedDecisionIds: [] },
  areaIndex: {
    format: 'none',
    areas: [],
    definitions: [],
    hubs: [],
    warnings: [],
    errors: [],
    hierarchyErrors: [],
  },
  presentation: {
    revision: null,
    coChange: { partners: [], commitsScanned: 0 },
    adoptedAssumptions: [],
  },
};

import { reviewSession } from '../../../src/change-requests/core/doer-flows/doer-review-and-do/session.js';

describe('combined review and revision', () => {
  for (const revise of [true, false]) {
    it(
      revise
        ? 'records notes, checks and saves a revision with one model call'
        : 'approves only the unchanged candidate',
      async () => {
        const combined = reviewSession(contract(), contract(), comments, {
          authorType: 'agent',
          authorId: 'agent-single',
          changeRequestId: 'cr-1',
          activityRecordId: SINGLE_RECORD,
        });
        const spec = {
          contract: combined.contract,
          activityRole: 'reviewer',
          reviewAndDo: true,
        } as const;
        let calls = 0;
        const run = () =>
          engine().runActivity(
            spec,
            {
              obtainSubmission: async (input) => {
                calls++;
                await combined.attach(input, null);
                const call = (name: string, raw: Record<string, unknown>) => {
                  const tool = input.session.sessionTools.tools.find((t) => t.name === name);
                  if (!tool) throw new Error(name);
                  expect(input.session.allowedTools).toContain(toolWireName(SERVER, name));
                  return tool.handler(raw, toolContext(name));
                };
                await call('review_note', { text: 'An earlier failure is hidden.' });
                if (revise) {
                  await expect(
                    call(SUBMIT, { revision: { verdict: 'revise', note: 'forbidden' } }),
                  ).rejects.toThrow();
                  await call(SUBMIT, { revision: { verdict: 'revise', note: 'corrected' } });
                  await expect(call(SUBMIT, { approval: { note: 'approved' } })).rejects.toThrow();
                } else await call(SUBMIT, { approval: { note: 'approved' } });
                return { payload: input.session.state.submitted(), degraded: false };
              },
            },
            context(),
          );
        const outcome = await run();
        expect(outcome).toMatchObject({ delivered: true });
        if (revise) {
          expect(outcome).toMatchObject({
            artifacts: [],
            output: { reviewAndDo: true, payload: { note: 'corrected' } },
          });
          expect(await run()).toEqual(outcome);
        }
        expect(commentsIn(store)).toHaveLength(1);
        expect(calls).toBe(1);
      },
    );
  }
});
