// Typed gate findings (_plans/design-review-convergence.md 1.1, 1.2): a refused submit records
// the codes of the rules it broke — on the draft's rejection, on the `submit.rejected` audit
// event, and through a draft's hydration — beside the prose the model repairs from. And the
// design review's gate names every failing rule in one denial, as the solution design's does.
//
// The codes are labels, not content: they are recorded with content capture off
// (`CAPTURE_AGENT_CONTENT` unset), which every test here runs under.

import type { SubmitRejection } from '@rogo/api-schemas';
import { submitRejectedPayloadSchema } from '@rogo/audit-events';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import type {
  SessionToolContext,
  SessionToolDefinition,
} from '../../../src/agent-execution/core/ports/session-tools.js';
import type { DesignReviewGateContext } from '../../../src/change-requests/core/activities/design-review/gate.js';
import {
  designReviewGateFindings,
  designReviewGateReason,
} from '../../../src/change-requests/core/activities/design-review/gate.js';
import { designReviewContract } from '../../../src/change-requests/core/activities/design-review/index.js';
import type { DesignReviewVerdict } from '../../../src/change-requests/core/activities/design-review/schema.js';
import { designReviewVerdictSchema } from '../../../src/change-requests/core/activities/design-review/schema.js';
import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import { crIntakeContract } from '../../../src/change-requests/core/cr-intake/contract.js';
import { draftRejectionsOf } from '../../../src/change-requests/core/domain/submit-evidence.js';
import { mergeResolutionContract } from '../../../src/change-requests/core/pipeline/base-conflict/contract.js';
import {
  registerPriorOutputReader,
  resetPriorOutputReader,
} from '../../../src/change-requests/core/ports/PriorOutputReader.port.js';
import type {
  ActivityHost,
  EngineRunContext,
  GateFinding,
  StructuredContract,
} from '../../../src/change-requests/core/structured-contract/index.js';
import {
  buildSubmitTool,
  createEngine,
  DraftState,
  gateSubmit,
  listStructuredContracts,
  toolWireName,
} from '../../../src/change-requests/core/structured-contract/index.js';
import { resetStructuredContracts } from '../../../src/change-requests/core/structured-contract/registry.js';
import {
  registerDecisionMemory,
  resetDecisionMemory,
} from '../../../src/governance/core/ports/DecisionMemory.port.js';
import { analysisContractOf } from '../../../src/run-insights/core/run-analysis/kinds/contract.js';
import { FakeArtifactPersister } from '../../../src/shared/core/ports/__fakes__/FakeArtifactPersister.js';
import { FakeAuditEmitter } from '../../../src/shared/core/ports/__fakes__/FakeAuditEmitter.js';
import { FakeDecisionMemory } from '../../../src/shared/core/ports/__fakes__/FakeDecisionMemory.js';
import { FakePriorOutputReader } from '../../../src/shared/core/ports/__fakes__/FakePriorOutputReader.js';
import {
  createInMemoryStore,
  type InMemoryStore,
} from '../../../src/shared/core/ports/__fakes__/store.js';
import { TestStepComments } from '../../_helpers/store-records.js';

// ── The design review's gate: every failing rule, one denial ─────────────────

function reviewCtx(over: Partial<DesignReviewGateContext> = {}): DesignReviewGateContext {
  return {
    revisionId: 2,
    knownSections: ['design#approach', 'alternatives#alternatives'],
    mustAnswerQuestionIds: [],
    adoptedQuestionIds: [],
    assuranceLevel: 1,
    documents: { profile: null, pathExists: null, acceptedDecisionIds: [] },
    attestation: { producers: [], pathExists: null },
    ...over,
  };
}

const COMMENT = {
  id: 'c1',
  doc: 'design/design.md',
  sectionId: 'design#nowhere',
  comment: ['The queue is not named.'],
  kind: 'must_fix' as const,
};

// Breaks two rules at once: it names revision 1 while 2 is under review (R1), and its one
// comment is anchored to a section the design never rendered (R2).
const TWO_RULES_BROKEN = {
  verdict: 'revise',
  revisionId: 1,
  conditions: [],
  comments: [COMMENT],
  mustAnswer: [],
};

function verdict(raw: Record<string, unknown>): DesignReviewVerdict {
  return designReviewVerdictSchema.parse(raw);
}

describe('the design review gate names every failing rule in one denial', () => {
  it('a payload breaking two rules gets both, numbered, in one denial', () => {
    const reason = designReviewGateReason(verdict(TWO_RULES_BROKEN), reviewCtx());

    expect(reason).toMatch(
      /^This submission fails 2 checks\. Fix ALL of them, then re-submit once:/,
    );
    expect(reason).toContain(
      '1. This verdict names revision 1, but revision 2 is the one under review',
    );
    expect(reason).toContain(
      '2. Comment(s) anchored to section(s) that do not exist: design#nowhere.',
    );
  });

  it('the typed findings carry both rules as codes, each with the prose it renders to', () => {
    const findings = designReviewGateFindings(verdict(TWO_RULES_BROKEN), reviewCtx());

    expect(findings.map((finding) => finding.code)).toEqual(['stale_revision', 'unknown_section']);
    expect(findings[0]?.reason).toMatch(/changed underneath you/);
    expect(findings[1]?.reason).toMatch(/design#nowhere/);
  });

  it('a single failing rule still reads as it did: the bare finding, no numbering', () => {
    const reason = designReviewGateReason(
      verdict({ ...TWO_RULES_BROKEN, revisionId: 2 }),
      reviewCtx(),
    );

    expect(reason).toMatch(/^Comment\(s\) anchored to section\(s\) that do not exist/);
    expect(reason).not.toContain('checks');
  });

  it('a payload that holds raises no finding', () => {
    const holding = verdict({
      ...TWO_RULES_BROKEN,
      revisionId: 2,
      comments: [],
      verdict: 'approve',
    });
    expect(designReviewGateFindings(holding, reviewCtx())).toEqual([]);
    expect(designReviewGateReason(holding, reviewCtx())).toBeNull();
  });
});

// ── The submit gate records the codes ────────────────────────────────────────

const TOOL_CTX: SessionToolContext = {
  callId: 'call-1',
  emitEvent: () => {
    /* no viewer */
  },
  awaitOwnerAnswer: () => Promise.reject(new Error('no owner on a headless run')),
};

function passThroughTool(name: string): SessionToolDefinition {
  return {
    name,
    description: 'Submit.',
    inputSchema: {},
    handler: () => Promise.resolve({ submitted: true }),
  };
}

// Content capture off for the length of a test, whatever the shell running it set.
let savedCapture: string | undefined;
function captureOff(): void {
  savedCapture = process.env['CAPTURE_AGENT_CONTENT'];
  Reflect.deleteProperty(process.env, 'CAPTURE_AGENT_CONTENT');
}
function captureRestored(): void {
  if (savedCapture !== undefined) process.env['CAPTURE_AGENT_CONTENT'] = savedCapture;
}

describe('the submit gate records the rule codes on the rejection', () => {
  beforeEach(captureOff);
  afterEach(captureRestored);

  // A person's verdict: an agent's revision is stamped by Rogo (model-step-tools 2.1), so only a
  // person's can name a stale one.
  it('a design review refused on two rules records both codes, content capture off', async () => {
    expect(process.env['CAPTURE_AGENT_CONTENT']).toBeUndefined();
    const recorded: { rejection: SubmitRejection; reason: string }[] = [];
    const gated = gateSubmit(
      passThroughTool(designReviewContract.submitTool),
      designReviewContract,
      reviewCtx({ submittedBy: 'person' }),
      (rejection, reason) => {
        recorded.push({ rejection, reason });
        return Promise.resolve();
      },
    );

    await expect(gated.handler(TWO_RULES_BROKEN, TOOL_CTX)).rejects.toThrow(/fails 2 checks/);
    expect(recorded).toHaveLength(1);
    expect(recorded[0]?.rejection).toEqual({
      kind: 'gate',
      issues: [],
      codes: ['stale_revision', 'unknown_section'],
    });
    // The prose stays the corrective message: the record and the model agree.
    expect(recorded[0]?.reason).toContain('changed underneath you');
  });

  // model-step-tools 2.1: an agent's verdict carries the revision Rogo stamps, whatever it sent.
  it("an agent's verdict is stamped with the revision under review: a stale one is no refusal", async () => {
    const recorded: SubmitRejection[] = [];
    const gated = gateSubmit(
      passThroughTool(designReviewContract.submitTool),
      designReviewContract,
      reviewCtx(),
      (rejection) => {
        recorded.push(rejection);
        return Promise.resolve();
      },
    );
    await expect(gated.handler(TWO_RULES_BROKEN, TOOL_CTX)).rejects.toThrow(/anchored/u);
    expect(recorded[0]?.codes).toEqual(['unknown_section']);
    const withoutRevision: Record<string, unknown> = { ...TWO_RULES_BROKEN };
    delete withoutRevision['revisionId'];
    await expect(gated.handler(withoutRevision, TOOL_CTX)).rejects.toThrow(/anchored/u);
    expect(recorded[1]?.codes).toEqual(['unknown_section']);
  });

  it('a schema refusal records the zod issue codes, each once', async () => {
    const recorded: SubmitRejection[] = [];
    const gated = gateSubmit(
      passThroughTool(designReviewContract.submitTool),
      designReviewContract,
      reviewCtx(),
      (rejection) => {
        recorded.push(rejection);
        return Promise.resolve();
      },
    );

    await expect(
      gated.handler({ ...TWO_RULES_BROKEN, revisionId: 'two', verdict: 'maybe' }, TOOL_CTX),
    ).rejects.toThrow(/schema invalid/);
    expect(recorded[0]?.kind).toBe('schema');
    const issueCodes = recorded[0]?.issues.map((issue) => issue.code) ?? [];
    expect(issueCodes.length).toBeGreaterThan(0);
    expect(recorded[0]?.codes).toEqual([...new Set(issueCodes)]);
  });
});

describe('every contract names its refusals', () => {
  it('every registered activity contract declares typed gate findings', () => {
    // The roster alone: the default project shares one registry per worker, and a file before
    // this one may leave its own fixture contract registered.
    resetStructuredContracts();
    registerActivityContracts();
    const missing = listStructuredContracts()
      .filter((contract) => !('gateFindings' in contract))
      .map((contract) => contract.id);
    expect(missing).toEqual([]);
  });

  it("the feature contracts do too: the intake's, the merge resolution's, the analyst's", () => {
    expect('gateFindings' in crIntakeContract).toBe(true);
    expect('gateFindings' in mergeResolutionContract).toBe(true);
    const kind = {
      id: 'kind_test@1',
      schema: z.object({}),
      shape: {},
      tools: [],
      code: 'none',
    } as unknown as Parameters<typeof analysisContractOf>[0];
    expect('gateFindings' in analysisContractOf(kind)).toBe(true);
  });
});

// ── Through the engine: the audit event and the draft ────────────────────────

const schema = z.object({ note: z.string().min(1), title: z.string().min(1) });
type Payload = z.infer<typeof schema>;
interface GateCtx {
  forbidden: string;
}

const SERVER = 'rogo_codes_test';
const SUBMIT = 'submit_codes_test';
const CONTRACT_ID = 'codes_test@1';
const RECORD = 'record-codes';

// Two rules, both reported: the note and the title may not be the forbidden word.
function findingsOf(payload: Payload, ctx: GateCtx): GateFinding[] {
  return [
    ...(payload.note === ctx.forbidden
      ? [{ code: 'note_forbidden', reason: 'the note is forbidden' }]
      : []),
    ...(payload.title === ctx.forbidden
      ? [{ code: 'title_forbidden', reason: 'the title is forbidden' }]
      : []),
  ];
}

// `typed: false` = a contract that declares no `gateFindings`.
function contract(typed = true): StructuredContract<Payload, GateCtx> {
  return {
    id: CONTRACT_ID,
    activityType: 'codes_test',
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
    buildGateContext: () => Promise.resolve({ forbidden: 'forbidden' }),
    gate: (payload, ctx) => {
      const findings = findingsOf(payload, ctx);
      return findings.length === 0 ? null : findings.map((f) => f.reason).join('; ');
    },
    ...(typed && { gateFindings: findingsOf }),
    render: () => [],
    scenarios: ['minimal'],
    nullPayload: () => ({ note: 'canned', title: 'canned' }),
    toOutput: (payload) => ({
      shape: 'structured',
      summary: payload.title,
      contractId: CONTRACT_ID,
      payload,
      documents: [],
    }),
    allowedTools: [toolWireName(SERVER, SUBMIT)],
    disallowedTools: ['Write', 'Edit'],
  };
}

let store: InMemoryStore;
let persister: FakeArtifactPersister;
let comments: TestStepComments;
let audit: FakeAuditEmitter;

function seedRecord(): void {
  store.activityRecords.set(RECORD, {
    id: RECORD,
    changeRequestId: 'cr-1',
    phaseId: null,
    activityType: 'codes_test',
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

function context(): EngineRunContext {
  return {
    activityRecordId: RECORD,
    changeRequestId: 'cr-1',
    phaseId: null,
    planPhaseId: null,
    activityType: 'codes_test',
    crNumber: 7,
    crSlug: 'codes',
    crTitle: 'Codes',
    worktreePath: '/nonexistent/worktree',
    crDocsDir: '/nonexistent/worktree/_rogo/change-requests/CR-7-codes',
    stepKey: 'step-1/cycle-1',
    priorOutputs: {},
    stepParameters: {},
    documents: null,
    today: '2026-10-15',
    agentId: 'agent-1',
  };
}

// A headless-like host: makes the given submit calls in one session, in order.
function scriptedSession(calls: Record<string, unknown>[]): ActivityHost {
  return {
    async obtainSubmission({ session, spec }) {
      const tool = session.sessionTools.tools.find((t) => t.name === spec.contract.submitTool);
      if (tool === undefined) throw new Error('no submit tool');
      for (const call of calls) {
        try {
          await tool.handler(call, TOOL_CTX);
        } catch {
          // A refusal: the model reads it and makes the next call.
        }
      }
      return { payload: session.state.submitted(), degraded: false };
    },
  };
}

function draft(): Record<string, unknown> {
  const row = store.activityRecords.get(RECORD);
  if (row?.outputData === null || row?.outputData === undefined) throw new Error('no outputData');
  return row.outputData;
}

// Two refused calls — a gate refusal on two rules, then a schema refusal — and, unless
// `refusedOnly`, an accepted one.
async function run(refusedOnly = false): Promise<void> {
  await createEngine({ persister, comments, audit }).runActivity(
    { contract: contract(), activityRole: 'reviewer' },
    scriptedSession([
      { note: 'forbidden', title: 'forbidden' },
      { note: '', title: 'fine' },
      ...(refusedOnly ? [] : [{ note: 'fine', title: 'fine' }]),
    ]),
    context(),
  );
}

describe('codes on the audit event and the draft, through the engine', () => {
  beforeEach(() => {
    captureOff();
    store = createInMemoryStore();
    persister = new FakeArtifactPersister(store);
    comments = new TestStepComments(store);
    audit = new FakeAuditEmitter();
    registerDecisionMemory(new FakeDecisionMemory());
    registerPriorOutputReader(new FakePriorOutputReader());
    seedRecord();
  });

  afterEach(() => {
    captureRestored();
    resetDecisionMemory();
    resetPriorOutputReader();
  });

  it('every refusal carries its codes on the submit.rejected event, content capture off', async () => {
    expect(process.env['CAPTURE_AGENT_CONTENT']).toBeUndefined();
    await run();

    const rejected = audit.ofType('submit.rejected');
    expect(rejected.map((event) => [event.payload.kind, event.payload.codes])).toEqual([
      ['gate', ['note_forbidden', 'title_forbidden']],
      ['schema', ['too_small']],
    ]);
    // The event is valid against the published schema, codes and all.
    for (const event of rejected) {
      expect(submitRejectedPayloadSchema.parse(event.payload).codes).toEqual(event.payload.codes);
    }
  });

  const EXPECTED = [
    { kind: 'gate', issues: [], codes: ['note_forbidden', 'title_forbidden'] },
    { kind: 'schema', issues: [{ path: 'note', code: 'too_small' }], codes: ['too_small'] },
  ];

  it('the delivered record keeps the codes for the close-time read', async () => {
    await run();

    expect(draft()['rejections']).toEqual(EXPECTED);
    // What the executor reads before the result replaces `output_data`.
    expect(draftRejectionsOf(draft())).toEqual(EXPECTED);
  });

  it('a draft that never delivered is restored with its codes, and persists them again', async () => {
    await run(true);

    expect(draft()['shape']).toBe('structured_draft');
    expect(draftRejectionsOf(draft())).toEqual(EXPECTED);
    // What a restarted run's draft is rebuilt from.
    const restored = new DraftState<Payload>(CONTRACT_ID);
    restored.hydrate(draft());
    expect(restored.rejections()).toEqual(EXPECTED);
    expect(restored.draftPatch()['rejections']).toEqual(EXPECTED);
  });

  it('a contract with no typed findings still records a code: the generic one', async () => {
    await createEngine({ persister, comments, audit }).runActivity(
      { contract: contract(false), activityRole: 'reviewer' },
      scriptedSession([
        { note: 'forbidden', title: 'fine' },
        { note: 'fine', title: 'fine' },
      ]),
      context(),
    );

    expect(audit.ofType('submit.rejected')[0]?.payload.codes).toEqual(['gate_refused']);
  });

  it('a draft written before codes existed still hydrates, without them', () => {
    const old = {
      shape: 'structured_draft',
      contractId: CONTRACT_ID,
      rejections: [{ kind: 'gate', issues: [] }],
    };
    expect(draftRejectionsOf(old)).toEqual([{ kind: 'gate', issues: [] }]);
    const restored = new DraftState<Payload>(CONTRACT_ID);
    restored.hydrate(old);
    expect(restored.rejections()).toEqual([{ kind: 'gate', issues: [] }]);
  });
});
