// The audit facts one activity run leaves behind (audit-pipeline Phase 2),
// through the fakes: the delivery the gatherer records BEFORE the model sees
// a prompt, and the decisions the engine records on every validation — a
// deny, then an allow, on the same record, with each accepted conformance
// row saying whether its citation was actually checked.

import {
  type DocumentConformance,
  documentConformanceSchema,
  type Obligation,
  readyCheckShape,
  type UpstreamConformance,
  upstreamConformanceSchema,
} from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { AgentConfig } from '../../src/agent-execution/core/domain/agent.js';
import type { PanelMemberDelivery } from '../../src/change-requests/core/domain/activity-panel.js';
import type { SubmitEvidence } from '../../src/change-requests/core/domain/submit-evidence.js';
import { getArtifactPersister } from '../../src/change-requests/core/ports/ArtifactPersister.port.js';
import { getChangeRequestService } from '../../src/change-requests/core/ports/ChangeRequestService.port.js';
import { getContextGatherer } from '../../src/change-requests/core/ports/ContextGatherer.port.js';
import { getStepCommentService } from '../../src/change-requests/core/ports/StepCommentService.port.js';
import type {
  ActivityHost,
  ConsolidateMode,
  DispositionEntry,
  EngineRunContext,
  ObtainInput,
  StructuredContract,
} from '../../src/change-requests/core/structured-contract/index.js';
import {
  buildSubmitTool,
  createEngine,
  createFinalizeHost,
  DraftState,
  toolWireName,
} from '../../src/change-requests/core/structured-contract/index.js';
import {
  answerDigest,
  emptyValidationRecord,
  type ValidationRecord,
  withExchangeSent,
  withReadyQuestions,
  withReplies,
  withResults,
  withRound,
  withRoundFinished,
} from '../../src/change-requests/core/structured-contract/validation-record.js';
import { documentDigest } from '../../src/governance/core/document-driven-governance/compile.js';
import type {
  DocumentProfile,
  DocumentProfileEntry,
} from '../../src/governance/core/document-driven-governance/profile.js';
import type { AttestationGateContext } from '../../src/governance/core/obligation-ledger/attestation-rule.js';
import {
  attestationContextFor,
  attestationReason,
  claimsNotOwed,
  stampAttestationVerification,
} from '../../src/governance/core/obligation-ledger/attestation-rule.js';
import type { DocumentConformanceGateContext } from '../../src/governance/core/obligation-ledger/conformance-rule.js';
import {
  documentConformanceReason,
  stampDocumentVerification,
} from '../../src/governance/core/obligation-ledger/conformance-rule.js';
import { ledgerContextOf } from '../../src/governance/core/obligation-ledger/obligation-ledger-rule.js';
import { getDocumentCatalog } from '../../src/governance/core/ports/DocumentCatalog.port.js';
import type { FakeDocumentCatalog } from '../../src/shared/core/ports/__fakes__/FakeDocumentCatalog.js';
import { worktreeKey } from '../../src/shared/core/ports/__fakes__/store.js';
import { createCrWithBranch } from '../_helpers/change-requests.js';
import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from './_setup.js';

const STUB_CONFIG: AgentConfig = {
  id: 'agent-stub',
  name: 'stub',
  type: 'null',
  mode: null,
  harness: 'none',
  effort: null,
  model: null,
  modelEntryId: null,
  fallbackEntryIds: [],
  maxTurns: null,
  maxBudgetUsd: null,
  taskBudgetTokens: null,
  permissionMode: null,
  authMode: null,
  contextWindow: null,
  parameters: {},
};

const RECORD = 'record-1';

// ── A contract that gates on document conformance, like the real five ─────

const schema = z.object({
  verdict: z.enum(['approve']),
  documentConformance: z.array(documentConformanceSchema).default([]),
  // A review's attestation of the producer's rows (Phase 7) — hoisted like
  // the four real reviews do, copied by the engine the same way.
  upstreamConformance: z.array(upstreamConformanceSchema).default([]),
});
type Payload = z.infer<typeof schema>;
interface GateCtx {
  documents: DocumentConformanceGateContext;
}

const SERVER = 'rogo_audit_test';
const SUBMIT = 'submit_audit_test';
const CONTRACT_ID = 'audit_test@1';

function contract(pathExists: ((relPath: string) => boolean) | null) {
  const base: StructuredContract<Payload, GateCtx> = {
    id: CONTRACT_ID,
    activityType: 'solution_architect',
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
    buildGateContext: (input) =>
      Promise.resolve({
        documents: {
          profile: input.documentProfile ?? null,
          pathExists,
          acceptedDecisionIds: [],
        },
      }),
    gate: (payload, ctx) => documentConformanceReason(payload.documentConformance, ctx.documents),
    render: () => [],
    scenarios: ['minimal'],
    nullPayload: () => ({ verdict: 'approve', documentConformance: [], upstreamConformance: [] }),
    toOutput: (payload, ctx) => ({
      shape: 'structured',
      summary: 'ok',
      contractId: CONTRACT_ID,
      payload,
      documents: [],
      documentConformance: stampDocumentVerification(payload.documentConformance, ctx.documents),
      upstreamConformance: payload.upstreamConformance,
    }),
    allowedTools: [toolWireName(SERVER, SUBMIT)],
    disallowedTools: [],
  };
  return base;
}

function entry(id: string): DocumentProfileEntry {
  return {
    id,
    title: 'A rule',
    description: 'A rule for tests.',
    kind: 'rule',
    status: 'active',
    concerns: ['logging'],
    activities: { designer: 'Design against it.' },
    excludeActivities: [],
    functionalAreas: [],
    paths: [],
    excludePaths: [],
    requestKinds: [],
    severity: 'blocking',
    modality: 'must',
    evidence: 'cite_file',
    delivery: 'inline',
    replaces: [],
    supersededBy: null,
    sourceFile: `_rogo/${id}.md`,
    body: '## Statement\n\nIt holds.',
    bodySections: [],
    statement: 'It holds.',
    digest: documentDigest(id, 'It holds.', 'blocking', 'must'),
    matchedBy: ['solution_architect'],
  };
}

function profileOf(...ids: string[]): DocumentProfile {
  return {
    schemaVersion: 1,
    profileDigest: 'abcd1234abcd1234',
    warnings: [],
    entries: ids.map((id) => entry(id)),
  };
}

const HOLDS: DocumentConformance = {
  documentId: 'rule.logger-only',
  status: 'holds',
  locator: 'src/logger.ts',
};

let harness: TestHarness;

function context(documents: DocumentProfile | null): EngineRunContext {
  return {
    activityRecordId: RECORD,
    changeRequestId: 'cr-1',
    phaseId: null,
    planPhaseId: null,
    activityType: 'solution_architect',
    crNumber: 7,
    crSlug: 'seven',
    crTitle: 'Seven',
    worktreePath: '/nonexistent/worktree',
    crDocsDir: '/nonexistent/worktree/_rogo/change-requests/CR-7-seven',
    stepKey: 'step-1/cycle-1',
    priorOutputs: {},
    stepParameters: {},
    documents,
    today: '2026-09-16',
    agentId: 'agent-1',
  };
}

function seedRecord(): void {
  harness.store.activityRecords.set(RECORD, {
    id: RECORD,
    changeRequestId: 'cr-1',
    phaseId: null,
    activityType: 'solution_architect',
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

function engine() {
  return createEngine({
    persister: getArtifactPersister(),
    comments: getStepCommentService(),
    audit: harness.audit,
  });
}

async function decide(
  pathExists: ((relPath: string) => boolean) | null,
  payload: unknown,
  documents: DocumentProfile | null = profileOf('rule.logger-only'),
) {
  return await engine().runActivity(
    { contract: contract(pathExists), activityRole: 'designer' },
    createFinalizeHost(payload),
    context(documents),
  );
}

beforeEach(() => {
  harness = buildTestApp();
  seedRecord();
});

afterEach(() => {
  resetAllPorts();
});

describe('gate.decided', () => {
  it('a gate deny then an allow: two decisions on the same record, in order', async () => {
    const denied = await decide(() => true, { verdict: 'approve' });
    expect(denied.delivered).toBe(false);
    const allowed = await decide(() => true, { verdict: 'approve', documentConformance: [HOLDS] });
    expect(allowed.delivered).toBe(true);

    const decisions = harness.audit.ofType('gate.decided');
    expect(decisions.map((event) => event.payload.decision)).toEqual(['deny', 'allow']);
    expect(decisions[0]).toMatchObject({
      subject: {
        changeRequestId: 'cr-1',
        activityRecordId: RECORD,
        activityType: 'solution_architect',
      },
      payload: {
        contractId: CONTRACT_ID,
        decision: 'deny',
        denyKind: 'gate',
        reason: expect.stringContaining('rule.logger-only'),
      },
    });
    expect(decisions[1]).toMatchObject({
      subject: { activityRecordId: RECORD },
      payload: {
        contractId: CONTRACT_ID,
        decision: 'allow',
        documentConformance: [{ ...HOLDS, verified: 'checked' }],
      },
    });
    expect(decisions[1]?.payload).not.toHaveProperty('denyKind');
  });

  it('a schema reject is a deny of kind schema', async () => {
    const outcome = await decide(() => true, { verdict: 'nope' });
    expect(outcome.delivered).toBe(false);
    expect(harness.audit.ofType('gate.decided')[0]?.payload).toMatchObject({
      decision: 'deny',
      denyKind: 'schema',
    });
  });

  it('with no worktree snapshot the accepted rows are not_checked, never checked', async () => {
    const outcome = await decide(null, { verdict: 'approve', documentConformance: [HOLDS] });
    expect(outcome.delivered).toBe(true);
    // Since audit-events 0.14.0 the row keeps the document's force and evidence kind too.
    expect(harness.audit.ofType('gate.decided')[0]?.payload.documentConformance).toEqual([
      { ...HOLDS, verified: 'not_checked', severity: 'blocking', evidence: 'cite_file' },
    ]);
  });

  it('a step with no documents still records its decision, with no rows', async () => {
    await decide(() => true, { verdict: 'approve' }, null);
    expect(harness.audit.ofType('gate.decided')[0]?.payload).toMatchObject({
      decision: 'allow',
      documentConformance: [],
      upstreamConformance: [],
    });
  });

  it("an allow carries the review's attestation rows, as hoisted (Phase 7)", async () => {
    const attested: UpstreamConformance[] = [
      {
        documentId: 'rule.logger-only',
        activityType: 'solution_architect',
        assessment: 'confirmed',
      },
      {
        documentId: 'rule.tested',
        activityType: 'release_planner',
        assessment: 'disputed',
        reason: 'the named test was deleted in this phase',
      },
    ];
    const outcome = await decide(() => true, {
      verdict: 'approve',
      documentConformance: [HOLDS],
      upstreamConformance: attested,
    });
    expect(outcome.delivered).toBe(true);
    expect(harness.audit.ofType('gate.decided')[0]?.payload).toMatchObject({
      decision: 'allow',
      documentConformance: [{ ...HOLDS, verified: 'checked' }],
      upstreamConformance: attested,
    });
  });
});

// design-review-convergence 7.4: the per-obligation rows ride on the decision — a doer's answers
// per item, a reviewer's attestation per obligation, and the digests of the lists each answered
// and attested — where `gate.decided` once kept only the per-document row.
describe('gate.decided — the obligation ledger', () => {
  it("an allow carries the doer's item answers, the attestation per obligation and both digests", async () => {
    const answered: DocumentConformance = {
      documentId: 'rule.logger-only',
      status: 'holds',
      locator: 'src/logger.ts',
      items: [{ n: 1, status: 'holds', locator: 'src/logger.ts' }],
    };
    const attested: UpstreamConformance[] = [
      {
        obligationId: 'rule.tested#1',
        documentId: 'rule.tested',
        activityType: 'release_planner',
        assessment: 'disputed',
        reason: 'the named test was deleted in this phase',
      },
    ];
    const base = contract(() => true);
    const ledgered: typeof base = {
      ...base,
      toOutput: (payload, ctx) => ({
        ...base.toOutput(payload, ctx),
        obligationLedger: { digest: '0123456789abcdef', obligations: [] },
        attestedLedgers: { release_planner: 'fedcba9876543210' },
      }),
    };
    const outcome = await engine().runActivity(
      { contract: ledgered, activityRole: 'designer' },
      createFinalizeHost({
        verdict: 'approve',
        documentConformance: [answered],
        upstreamConformance: attested,
      }),
      context(profileOf('rule.logger-only')),
    );
    expect(outcome.delivered).toBe(true);
    const payload = harness.audit.ofType('gate.decided')[0]?.payload;
    expect(payload).toMatchObject({
      decision: 'allow',
      documentConformance: [{ ...answered, verified: 'checked' }],
      upstreamConformance: attested,
      ledgerDigest: '0123456789abcdef',
      attestedLedgers: { release_planner: 'fedcba9876543210' },
    });
    // Each item carries its own verification (in-session-doer-validation 1.6): the cited path is
    // in the snapshot, so the `cite_file` item is checked.
    expect(payload?.documentConformance?.[0]?.items).toEqual(
      answered.items?.map((item) => ({ ...item, verified: 'checked' })),
    );
    expect(payload?.upstreamConformance?.[0]?.obligationId).toBe('rule.tested#1');
  });
});

// review-gate-robustness 4b — a reviewer shaped like the real four: it
// attests its producer's rows, owes a row only for a document it was given,
// and hoists the claims it was not given for the engine to record.
interface ReviewGateCtx {
  attestation: AttestationGateContext;
}

function reviewContract(): StructuredContract<Payload, ReviewGateCtx> {
  const base = contract(() => true) as unknown as StructuredContract<Payload, ReviewGateCtx>;
  return {
    ...base,
    buildGateContext: (input) =>
      Promise.resolve({
        attestation: attestationContextFor(input.priorOutputs, input.documentProfile, null),
      }),
    gate: (payload, ctx) => attestationReason(payload.upstreamConformance, ctx.attestation, true),
    toOutput: (payload, ctx) => ({
      shape: 'structured',
      summary: 'ok',
      contractId: CONTRACT_ID,
      payload,
      documents: [],
      // Stamped as the real four stamp theirs (in-session-doer-validation 6.2).
      upstreamConformance: stampAttestationVerification(
        payload.upstreamConformance,
        ctx.attestation,
      ),
      claimsNotDelivered: claimsNotOwed(ctx.attestation),
    }),
  };
}

describe('gate.decided — claims on documents the reviewer was not given', () => {
  // The planner claimed two blocking documents; the reviewer's profile
  // delivered one of them (the other missed its cap).
  const priorOutputs = {
    release_planner: {
      documentConformance: [
        { documentId: 'rule.logger-only', status: 'holds', severity: 'blocking' },
        { documentId: 'arch.onion-layers', status: 'holds', severity: 'blocking' },
      ],
    },
  };
  // A confirm carries its own evidence (in-session-doer-validation 6.1): a reason, and on the
  // producer's `holds` the reviewer's locator. The row's evidence kind is not stamped, so the
  // locator is owed but not checked.
  const attestDelivered: UpstreamConformance = {
    documentId: 'rule.logger-only',
    activityType: 'release_planner',
    assessment: 'confirmed',
    reason: 'every runtime write goes through src/logger.ts',
    locator: 'src/logger.ts',
  };

  async function review(documents: DocumentProfile | null) {
    return await engine().runActivity(
      { contract: reviewContract(), activityRole: 'reviewer' },
      createFinalizeHost({ verdict: 'approve', upstreamConformance: [attestDelivered] }),
      { ...context(documents), priorOutputs },
    );
  }

  it('does not block the submit, and records the claim as not delivered', async () => {
    const outcome = await review(profileOf('rule.logger-only'));
    expect(outcome.delivered).toBe(true);
    // `gate.decided`'s attestation row carries the reason, the reviewer's locator and what the
    // gate checked of it (in-session-doer-validation 6.4) — `not_checked` here: the producer's
    // row names no evidence kind and there is no snapshot.
    expect(harness.audit.ofType('gate.decided')[0]?.payload).toMatchObject({
      decision: 'allow',
      upstreamConformance: [
        {
          documentId: attestDelivered.documentId,
          activityType: attestDelivered.activityType,
          assessment: attestDelivered.assessment,
          reason: attestDelivered.reason,
          locator: 'src/logger.ts',
          verified: 'not_checked',
        },
      ],
      claimsNotDelivered: [{ activityType: 'release_planner', documentId: 'arch.onion-layers' }],
    });
  });

  it('with no profile the claim is owed, as before', async () => {
    const outcome = await review(null);
    expect(outcome.delivered).toBe(false);
    expect(harness.audit.ofType('gate.decided')[0]?.payload).toMatchObject({
      decision: 'deny',
      reason: expect.stringContaining('release_planner:arch.onion-layers'),
    });
  });
});

// ── submit.rejected: every refusal, both layers, one shape ───────────────────
//
// A refused submit used to leave no durable trace at all. On 2026-09-21 two
// `solution_architect` runs were refused 17 and 4 times; the pipeline reported
// only which ceiling each run eventually hit, and every refusal was invisible.
// These pin the whole chain: the refusal reaches the contract's own gate (it
// used to be swallowed by the host SDK's schema check), it emits one audit
// fact per attempt, and the failure message leads with the cause.

// A host that drives the composed submit tool directly, the way a model would:
// one call per payload, each denial surfacing as a thrown error.
function submittingHost(payloads: unknown[], submits?: { rejected: number; last?: string }) {
  return {
    obtainSubmission: async (input: ObtainInput) => {
      const tool = input.session.sessionTools.tools.find((t) => t.name === SUBMIT);
      if (tool === undefined) throw new Error('no submit tool');
      const denials: string[] = [];
      for (const payload of payloads) {
        try {
          await tool.handler(payload as Record<string, unknown>, {
            callId: `call-${String(denials.length + 1)}`,
            emitEvent: () => {
              /* the engine's own emissions are what this spec reads */
            },
            awaitOwnerAnswer: () => Promise.reject(new Error('no owner')),
          });
        } catch (error) {
          denials.push(errorMessage(error));
        }
      }
      const payload = input.session.state.submitted();
      const last = submits?.last ?? denials.at(-1);
      const evidence: SubmitEvidence = {
        attempts: payloads.length,
        rejected: submits?.rejected ?? denials.length,
        ...(last !== undefined && { lastRejection: last }),
      };
      if (payload !== undefined) return { payload, degraded: false, submits: evidence };
      return {
        payload: undefined,
        degraded: false,
        reason: 'max_turns' as const,
        diagnostics: '',
        submits: evidence,
      };
    },
  };
}

async function run(host: ReturnType<typeof submittingHost>) {
  return await engine().runActivity(
    { contract: contract(() => true), activityRole: 'designer' },
    host,
    context(profileOf('rule.logger-only')),
  );
}

describe('submit.rejected', () => {
  it('a shape violation reaches the CONTRACT gate, not the host SDK', async () => {
    // `verdict: 'nope'` is not in the enum, and `documentConformance` is a
    // string where an array belongs. Before the submit tool stopped enforcing
    // its own advertised schema, the host SDK refused this and the contract
    // never saw it.
    const outcome = await run(
      submittingHost([{ verdict: 'nope', documentConformance: 'a paragraph' }]),
    );
    expect(outcome.delivered).toBe(false);

    const events = harness.audit.ofType('submit.rejected');
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      subject: {
        changeRequestId: 'cr-1',
        activityRecordId: RECORD,
        activityType: 'solution_architect',
      },
      payload: {
        contractId: CONTRACT_ID,
        submitTool: SUBMIT,
        layer: 'engine',
        kind: 'schema',
        attempt: 1,
        reason: expect.stringContaining(SUBMIT),
      },
    });
    const issues = events[0]?.payload.issues ?? [];
    expect(issues.map((issue) => issue.path)).toContain('documentConformance');
  });

  it('numbers each attempt, and a coherence denial is kind gate', async () => {
    await run(
      submittingHost([
        { verdict: 'nope' },
        // Parses, but cites no conformance row for a BLOCKING document.
        { verdict: 'approve' },
        { verdict: 'approve', documentConformance: [HOLDS] },
      ]),
    );
    const events = harness.audit.ofType('submit.rejected');
    expect(events.map((event) => event.payload.attempt)).toEqual([1, 2]);
    expect(events.map((event) => event.payload.kind)).toEqual(['schema', 'gate']);
    expect(events.map((event) => event.payload.layer)).toEqual(['engine', 'engine']);
  });

  it('a refusal the engine never saw is recorded as the host layer', async () => {
    // Three refusals happened; the engine's own gate accounted for one. The
    // other two were refused by the harness SDK before any handler ran — the
    // case a raw shape cannot express ("required, but accept undefined").
    await run(
      submittingHost([{ verdict: 'nope' }], {
        rejected: 3,
        last: 'Invalid arguments for tool submit_audit_test: verdict: expected nonoptional',
      }),
    );
    const events = harness.audit.ofType('submit.rejected');
    expect(events.map((event) => event.payload.layer)).toEqual(['engine', 'host', 'host']);
    expect(events.map((event) => event.payload.attempt)).toEqual([1, 2, 3]);
    expect(events[2]?.payload.reason).toContain('expected nonoptional');
  });

  it('the failure message leads with the cause, not with the ceiling', async () => {
    const outcome = await run(submittingHost([{ verdict: 'nope' }, { verdict: 'nope' }]));
    expect(outcome.delivered).toBe(false);
    if (outcome.delivered) throw new Error('expected a failure');
    // The sentence that cost an hour was "… before calling submit_audit_test",
    // on a run that HAD called it and been refused every time.
    expect(outcome.message).not.toContain('before calling');
    expect(outcome.message).toContain('2 submits, all rejected');
    expect(outcome.message).toContain('stopped on maxTurns');
    expect(outcome.message).toContain('verdict');
  });

  it('a submission that is accepted after a repair records only the refusals', async () => {
    const outcome = await run(
      submittingHost([{ verdict: 'nope' }, { verdict: 'approve', documentConformance: [HOLDS] }]),
    );
    expect(outcome.delivered).toBe(true);
    expect(harness.audit.ofType('submit.rejected')).toHaveLength(1);
    expect(harness.audit.ofType('gate.decided').map((e) => e.payload.decision)).toEqual(['allow']);
  });
});

function declareDocuments(activityType: string, mode: 'resolve' | 'pinned'): void {
  const activity = harness.store.activities.get(activityType);
  if (!activity) throw new Error(`seed missing ${activityType}`);
  harness.store.activities.set(activityType, {
    ...activity,
    contextRequirements: [{ kind: 'documents', mode }] as unknown as Record<string, unknown>,
  });
}

async function seedCr(): Promise<{ id: string; worktreePath: string }> {
  const cr = await createCrWithBranch(
    { repositoryId: TEST_IDS.repositoryId, title: 'CR with docs', requirements: 'R' },
    'tester',
  );
  return {
    id: cr.id,
    worktreePath: `/fake/repos/${TEST_IDS.repositoryId}/worktrees/cr-${cr.id}`,
  };
}

async function gather(changeRequestId: string) {
  return await getContextGatherer().gather({
    correlationId: 'corr-gather',
    activityType: 'solution_architect',
    changeRequestId,
    activityRecordId: RECORD,
    stepKey: 'step-1/cycle-1',
    agentConfig: STUB_CONFIG,
  });
}

describe('documents.delivered', () => {
  it('is recorded when the gatherer resolves the delivery — before any prompt exists', async () => {
    const { id, worktreePath } = await seedCr();
    declareDocuments('solution_architect', 'resolve');
    (getDocumentCatalog() as FakeDocumentCatalog).set(worktreePath, [
      { ...entry('rule.a'), digest: 'aaaa1111' },
    ]);

    const ctx = await gather(id);

    const delivered = harness.audit.ofType('documents.delivered');
    expect(delivered).toHaveLength(1);
    expect(delivered[0]).toEqual({
      type: 'documents.delivered',
      correlationId: 'corr-gather',
      subject: {
        changeRequestId: id,
        activityRecordId: RECORD,
        activityType: 'solution_architect',
      },
      payload: {
        profileDigest: ctx.documents?.profileDigest,
        mode: 'fresh',
        delivered: [
          {
            id: 'rule.a',
            digest: 'aaaa1111',
            severity: 'blocking',
            evidence: 'cite_file',
            delivery: 'inline',
          },
        ],
      },
    });
  });

  it('a pinned delivery whose profile is missing says so — fresh, with the reason', async () => {
    const { id, worktreePath } = await seedCr();
    declareDocuments('solution_architect', 'pinned');
    (getDocumentCatalog() as FakeDocumentCatalog).set(worktreePath, [entry('rule.a')]);

    await gather(id);

    expect(harness.audit.ofType('documents.delivered')[0]?.payload).toMatchObject({
      mode: 'fresh',
      fallbackReason: expect.stringContaining('documents-profile.json'),
    });
  });

  it('a pinned delivery that read the committed profile is pinned, with no reason', async () => {
    const { id, worktreePath } = await seedCr();
    declareDocuments('solution_architect', 'pinned');
    (getDocumentCatalog() as FakeDocumentCatalog).set(worktreePath, [entry('rule.live')]);
    const cr = await getChangeRequestService().findById(id);
    if (!cr) throw new Error('cr missing');
    const wt = harness.store.worktrees.get(worktreeKey(TEST_IDS.repositoryId, id));
    if (!wt) throw new Error('worktree missing');
    wt.files.set(
      `_rogo/change-requests/CR-${String(cr.crNumber)}-${cr.slug}/documents-profile.json`,
      JSON.stringify({
        schemaVersion: 1,
        profileDigest: 'ffff0000ffff0000',
        warnings: [],
        entries: [entry('rule.pinned')],
      }),
    );

    await gather(id);

    const delivered = harness.audit.ofType('documents.delivered')[0];
    expect(delivered?.payload.mode).toBe('pinned');
    expect(delivered?.payload).not.toHaveProperty('fallbackReason');
    expect(delivered?.payload.delivered.map((doc) => doc.id)).toEqual(['rule.pinned']);
  });

  it('an activity that declares no documents records no delivery', async () => {
    const { id } = await seedCr();
    await gather(id);
    expect(harness.audit.ofType('documents.delivered')).toEqual([]);
  });
});

// _plans/cr-retro/detailed-design.md §4, 1.4 — `review.decided` for every reviewer delivery:
// an agent's unattended verdict, a hosted session's, and a person's committed one.
const verdictSchema = z.object({
  decision: z.enum(['approved', 'rejected']),
  comments: z.string().default(''),
  evidence: z.array(z.string()).default([]),
  upstreamConformance: z.array(upstreamConformanceSchema).default([]),
});
type Verdict = z.infer<typeof verdictSchema>;

function verdictContract(): StructuredContract<Verdict, GateCtx> {
  const base = contract(() => true) as unknown as StructuredContract<Verdict, GateCtx>;
  return {
    ...base,
    schema: verdictSchema,
    gate: () => null,
    toOutput: (payload) => ({
      shape: 'structured',
      summary: payload.decision,
      contractId: CONTRACT_ID,
      payload,
      documents: [],
      decision: payload.decision,
      comments: payload.comments,
      upstreamConformance: payload.upstreamConformance,
    }),
  };
}

async function review(
  payload: unknown,
  over: { agentId?: string | null; role?: string; hosted?: boolean; cycle?: number } = {},
) {
  const host = createFinalizeHost(payload);
  return await engine().runActivity(
    { contract: verdictContract(), activityRole: over.role ?? 'reviewer' },
    over.hosted === true
      ? { ...host, ownerDialogue: { ask: () => Promise.resolve('ok') } as never }
      : host,
    {
      ...context(null),
      activityType: 'design_review_l1',
      agentId: over.agentId === undefined ? 'agent-1' : over.agentId,
      stepParameters: over.cycle === undefined ? {} : { cycle: over.cycle },
    },
  );
}

describe('review.decided', () => {
  it("an agent's rejection: by headless, the comment as the reason, the producer named", async () => {
    const outcome = await review(
      {
        decision: 'rejected',
        comments: 'Two migrations are not reversible.',
        evidence: ['db/migrations/0042.sql:12', 'db/migrations/0043.sql:3'],
        upstreamConformance: [
          { documentId: 'rule.a', activityType: 'solution_architect', assessment: 'disputed' },
        ],
      },
      { cycle: 2 },
    );
    expect(outcome.delivered).toBe(true);
    expect(harness.audit.ofType('review.decided')).toEqual([
      {
        type: 'review.decided',
        subject: {
          changeRequestId: 'cr-1',
          activityRecordId: RECORD,
          activityType: 'design_review_l1',
        },
        payload: {
          verdict: 'reject',
          by: 'headless',
          cycle: 2,
          reviewedActivityType: 'solution_architect',
          commentCount: 1,
          evidenceCount: 2,
          reason: 'Two migrations are not reversible.',
          // in-session-doer-validation 10.1 — the verdict's attestation counts.
          attestations: { confirmed: 0, confirmedWithoutReason: 0, disputed: 1 },
        },
      },
    ]);
  });

  it('counts its confirms, the confirms with no reason, and its disputes', async () => {
    await review({
      decision: 'approved',
      upstreamConformance: [
        {
          obligationId: 'rule.a#1',
          documentId: 'rule.a',
          activityType: 'solution_architect',
          assessment: 'confirmed',
          reason: 'src/a.ts:3 routes it through the logger',
        },
        {
          obligationId: 'rule.a#2',
          documentId: 'rule.a',
          activityType: 'solution_architect',
          assessment: 'confirmed',
          reason: '  ',
        },
        {
          obligationId: 'rule.b#1',
          documentId: 'rule.b',
          activityType: 'solution_architect',
          assessment: 'confirmed',
        },
        {
          obligationId: 'rule.b#2',
          documentId: 'rule.b',
          activityType: 'solution_architect',
          assessment: 'disputed',
          reason: 'the retry has no bound',
        },
      ],
    });
    expect(harness.audit.ofType('review.decided')[0]?.payload.attestations).toEqual({
      confirmed: 3,
      confirmedWithoutReason: 2,
      disputed: 1,
    });
  });

  it("a consolidator's counts name the member disputes its own rows confirm", async () => {
    const members: PanelMemberDelivery[] = [
      member('m1', [attests('rule.a#1', 'disputed', 'not met')]),
      member('m2', [
        attests('rule.a#1', 'disputed', 'not met'),
        attests('rule.b#1', 'disputed', 'not met'),
      ]),
    ];
    // The consolidator overrules both members on rule.a#1, and m2 on rule.b#1 with no reason of
    // its own on the row — the disposition carries the reasons, as the rule asks.
    const disposition: DispositionEntry[] = [
      {
        kind: 'attestation',
        member: 'm1',
        producer: 'solution_architect',
        obligationId: 'rule.a#1',
        reason: 'src/a.ts:3 holds it',
      },
      {
        kind: 'attestation',
        member: 'm2',
        producer: 'solution_architect',
        obligationId: 'rule.a#1',
        reason: 'src/a.ts:3 holds it',
      },
      {
        kind: 'attestation',
        member: 'm2',
        producer: 'solution_architect',
        obligationId: 'rule.b#1',
        reason: 'the bound is in config',
      },
    ];
    const outcome = await engine().runActivity(
      { contract: consolidatorContract(), activityRole: 'reviewer' },
      dispositionHost(
        {
          decision: 'approved',
          upstreamConformance: [
            attests('rule.a#1', 'confirmed', 'src/a.ts:3 holds it'),
            attests('rule.b#1', 'confirmed'),
          ],
        },
        disposition,
      ),
      {
        ...context(null),
        activityType: 'design_review_l2',
        panel: { role: 'consolidator', members },
      },
    );
    expect(outcome.delivered).toBe(true);
    const [fact] = harness.audit.ofType('review.decided');
    expect(fact?.subject.panel).toEqual({ role: 'consolidator' });
    expect(fact?.payload.attestations).toEqual({
      confirmed: 2,
      confirmedWithoutReason: 1,
      disputed: 0,
      memberDisputesConfirmed: 3,
    });
  });

  it("an agent's approval carries no reason", async () => {
    await review({ decision: 'approved' });
    const [fact] = harness.audit.ofType('review.decided');
    expect(fact?.payload).toMatchObject({ verdict: 'approve', by: 'headless', commentCount: 0 });
    expect(fact?.payload).not.toHaveProperty('reason');
  });

  it("a person's committed verdict is by committed", async () => {
    await review({ decision: 'rejected', comments: 'Not yet.' }, { agentId: null });
    expect(harness.audit.ofType('review.decided')[0]?.payload.by).toBe('committed');
  });

  it('a hosted session is by hosted_session', async () => {
    await review({ decision: 'approved' }, { hosted: true });
    expect(harness.audit.ofType('review.decided')[0]?.payload.by).toBe('hosted_session');
  });

  it('a producer delivers no review.decided', async () => {
    await review({ decision: 'approved' }, { role: 'designer' });
    expect(harness.audit.ofType('review.decided')).toEqual([]);
  });
});

// ── A panel's consolidator (in-session-doer-validation 7.1, 10.1) ───────────

// One attestation row of `solution_architect`'s obligation.
function attests(
  obligationId: string,
  assessment: UpstreamConformance['assessment'],
  reason?: string,
): UpstreamConformance {
  return {
    obligationId,
    documentId: obligationId.slice(0, obligationId.indexOf('#')),
    activityType: 'solution_architect',
    assessment,
    ...(reason !== undefined && { reason }),
  };
}

function member(key: string, upstreamConformance: UpstreamConformance[]): PanelMemberDelivery {
  return {
    key,
    agentId: `agent-${key}`,
    agentName: key,
    family: key === 'm1' ? 'anthropic' : 'openai',
    ranOnFamily: null,
    recordId: `record-${key}`,
    stepKey: `step-1/cycle-1/${key}`,
    outputData: {
      decision: 'approved',
      structuredVerdict: { decision: 'approved', comments: '', evidence: [], upstreamConformance },
    },
  };
}

// The verdict contract with a consolidate mode: no items, its attestation rows read off
// `upstreamConformance`.
function consolidatorContract(): StructuredContract<Verdict, GateCtx> {
  const consolidate: ConsolidateMode = {
    itemsOf: () => [],
    attestationsOf: (payload) =>
      verdictSchema.parse(payload).upstreamConformance.map((row) => ({
        producer: row.activityType,
        obligationId: row.obligationId ?? row.documentId,
        assessment: row.assessment,
      })),
    renderMembers: () => '',
    reviseBy: 'consolidator',
    owes: 'blockers',
    leadBlock: 'panel-consolidate.md',
  };
  return { ...verdictContract(), consolidate };
}

// A host that hands the payload over with the disposition the consolidator's submit would have
// kept on the draft.
function dispositionHost(payload: unknown, disposition: DispositionEntry[]): ActivityHost {
  return {
    obtainSubmission: (input: ObtainInput) => {
      input.session.state.recordPanelDisposition?.(disposition);
      return Promise.resolve({ payload, degraded: false });
    },
  };
}

// ── The doer's in-session checks at delivery (in-session-doer-validation 10.1) ──
//
// A doer that answers a two-`must` ledger, run on a host that leaves the validation record a
// fake judge and a ready turn would have left on the draft: the judge contradicted #1 and found
// #2 unsupported in round 1; the doer fixed #1 (a new locator, judged supports in round 2) and
// replied on #2; round 3 asked about #2 and the worker died mid-call.

const LEDGER: Obligation[] = [
  {
    id: 'rule.logger-only#1',
    documentId: 'rule.logger-only',
    n: 1,
    text: 'Every write goes through the logger.',
    level: 'must',
    evidence: 'cite_file',
    digest: '00000001',
  },
  {
    id: 'rule.logger-only#2',
    documentId: 'rule.logger-only',
    n: 2,
    text: 'No console call is left.',
    level: 'must',
    evidence: 'cite_file',
    digest: '00000002',
  },
];

const doerSchema = schema.extend(readyCheckShape);
type DoerPayload = z.infer<typeof doerSchema>;

function doerContract(): StructuredContract<DoerPayload, GateCtx> {
  const base = contract(() => true) as unknown as StructuredContract<DoerPayload, GateCtx>;
  return {
    ...base,
    schema: doerSchema,
    buildGateContext: (input) =>
      Promise.resolve({
        documents: {
          profile: input.documentProfile ?? null,
          pathExists: () => true,
          acceptedDecisionIds: [],
          ledger: { digest: '0123456789abcdef', obligations: LEDGER },
        },
      }),
    // The ledger rule alone judges the answers.
    gate: () => null,
    answersObligations: {
      answersOf: (payload) => payload.documentConformance,
      contextOf: (ctx) => ledgerContextOf(ctx),
    },
  };
}

function answered(locator1: string, extra: { judgeReply?: string } = {}): DocumentConformance {
  return {
    documentId: 'rule.logger-only',
    status: 'holds',
    items: [
      { n: 1, status: 'holds', locator: locator1 },
      { n: 2, status: 'holds', locator: 'src/write.ts', ...extra },
    ],
  };
}

function judgedRecord(): ValidationRecord {
  const at = '2026-10-16T10:00:00.000Z';
  const [first, second] = LEDGER as [Obligation, Obligation];
  const old = { n: 1, status: 'holds' as const, locator: 'src/old.ts' };
  const fixed = { n: 1, status: 'holds' as const, locator: 'src/logger.ts' };
  const write = { n: 2, status: 'holds' as const, locator: 'src/write.ts' };
  const asked = (obligation: Obligation, item: typeof old) => ({
    obligationId: obligation.id,
    documentId: obligation.documentId,
    level: obligation.level,
    locator: item.locator,
    workDigest: answerDigest(obligation.id, item),
  });
  const entry = (obligation: Obligation, item: typeof old, round: number) => ({
    round,
    ...asked(obligation, item),
  });
  let record = withReadyQuestions(
    emptyValidationRecord(RECORD),
    [
      { ref: first.id, obligationId: first.id, level: 'must' },
      { ref: second.id, obligationId: second.id, level: 'must' },
      { ref: 'T1' },
    ],
    at,
  );
  record = withRound(record, {
    round: 1,
    startedAt: at,
    calls: 1,
    asked: [asked(first, old), asked(second, write)],
  });
  record = withResults(record, [
    { ...entry(first, old, 1), result: 'contradicts', call: 'contradicts', at },
    { ...entry(second, write, 1), result: 'unsupported', call: 'unsupported', at },
  ]);
  record = withExchangeSent(withRoundFinished(record, 1, at), 1);
  record = withReplies(record, [
    {
      obligationId: second.id,
      round: 1,
      workDigest: answerDigest(second.id, write),
      reply: 'console.log is the logger here.',
      at,
    },
  ]);
  record = withRound(record, { round: 2, startedAt: at, calls: 1, asked: [asked(first, fixed)] });
  record = withResults(record, [
    { ...entry(first, fixed, 2), result: 'supports', call: 'supports', at },
  ]);
  record = withRoundFinished(record, 2, at);
  // Round 3 never finished: the delivery closes it.
  return withRound(record, { round: 3, startedAt: at, calls: 1, asked: [asked(second, write)] });
}

// A host that leaves `record` on the draft and hands `payload` over, as a headless run whose
// checks wrote the record would.
function recordingHost(payload: unknown, record: ValidationRecord): ActivityHost {
  return {
    obtainSubmission: (input: ObtainInput) => {
      input.session.state.recordValidationRecord?.(record);
      return Promise.resolve({ payload, degraded: false });
    },
  };
}

async function deliver(payload: unknown, record: ValidationRecord) {
  return await engine().runActivity(
    { contract: doerContract(), activityRole: 'designer' },
    recordingHost(payload, record),
    context(profileOf('rule.logger-only')),
  );
}

describe('ready_check.completed and obligation.judged — at delivery', () => {
  const delivered = {
    verdict: 'approve',
    documentConformance: [
      answered('src/logger.ts', { judgeReply: 'console.log is the logger here.' }),
    ],
    readyCheck: [
      { ref: 'rule.logger-only#1', outcome: 'changed', proof: 'src/logger.ts:4 — log(line)' },
      { ref: 'rule.logger-only#2', outcome: 'confirmed', proof: 'src/write.ts:2 — log(x)' },
      { ref: 'never-asked', outcome: 'changed', proof: 'nothing' },
    ],
  };

  it('the ready turn: what it asked, against what the delivered readyCheck says', async () => {
    const outcome = await deliver(delivered, judgedRecord());
    expect(outcome.delivered).toBe(true);
    expect(harness.audit.ofType('ready_check.completed')).toEqual([
      {
        type: 'ready_check.completed',
        subject: {
          changeRequestId: 'cr-1',
          activityRecordId: RECORD,
          activityType: 'solution_architect',
        },
        payload: {
          contractId: CONTRACT_ID,
          turns: 1,
          asked: 3,
          mustAsked: 2,
          confirmed: 1,
          changed: 1,
          unanswered: 1,
          changedRefs: ['rule.logger-only#1'],
        },
      },
    ]);
  });

  it('one fact per judge round: the calls, what the doer did, the round a restart cut short', async () => {
    await deliver(delivered, judgedRecord());
    const rounds = harness.audit.ofType('obligation.judged').map((fact) => fact.payload);
    expect(rounds).toEqual([
      {
        contractId: CONTRACT_ID,
        round: 1,
        calls: 1,
        exchange: 'sent',
        counts: { supports: 0, contradicts: 1, unsupported: 1, notChecked: 0, dropped: 0 },
        supports: [],
        // #1's locator moved on and was judged again: fixed. #2 kept its answer and replied.
        contradicts: [{ obligationId: 'rule.logger-only#1', reply: 'fixed' }],
        unsupported: [{ obligationId: 'rule.logger-only#2', reply: 'answered' }],
        notChecked: [],
        dropped: [],
      },
      {
        contractId: CONTRACT_ID,
        round: 2,
        calls: 1,
        counts: { supports: 1, contradicts: 0, unsupported: 0, notChecked: 0, dropped: 0 },
        supports: ['rule.logger-only#1'],
        contradicts: [],
        unsupported: [],
        notChecked: [],
        dropped: [],
      },
      {
        contractId: CONTRACT_ID,
        round: 3,
        calls: 1,
        interrupted: true,
        counts: { supports: 0, contradicts: 0, unsupported: 0, notChecked: 1, dropped: 0 },
        supports: [],
        contradicts: [],
        unsupported: [],
        notChecked: [{ obligationId: 'rule.logger-only#2', reason: 'interrupted' }],
        dropped: [],
      },
    ]);
    // Emitted after the allow, on the same record.
    const order = harness.audit.events.map((event) => event.type);
    expect(order.indexOf('gate.decided')).toBeLessThan(order.indexOf('ready_check.completed'));
    expect(order.indexOf('ready_check.completed')).toBeLessThan(order.indexOf('obligation.judged'));
  });

  it('a call whose answer was delivered unchanged and unanswered is none', async () => {
    await deliver({ ...delivered, documentConformance: [answered('src/old.ts')] }, judgedRecord());
    const [first] = harness.audit.ofType('obligation.judged');
    // #1 was judged again on another answer in round 2, so round 1's call still reads fixed;
    // #2 delivered without its reply reads answered — the reply is on the record, not the item.
    expect(first?.payload.contradicts).toEqual([
      { obligationId: 'rule.logger-only#1', reply: 'fixed' },
    ]);
    expect(first?.payload.unsupported).toEqual([
      { obligationId: 'rule.logger-only#2', reply: 'answered' },
    ]);
    const bare = withResults(
      withRound(emptyValidationRecord(RECORD), {
        round: 1,
        startedAt: '2026-10-16T10:00:00.000Z',
        finishedAt: '2026-10-16T10:00:01.000Z',
        calls: 1,
        asked: [],
      }),
      [
        {
          round: 1,
          obligationId: 'rule.logger-only#2',
          documentId: 'rule.logger-only',
          level: 'must',
          locator: 'src/write.ts',
          workDigest: answerDigest('rule.logger-only#2', {
            n: 2,
            status: 'holds',
            locator: 'src/write.ts',
          }),
          result: 'contradicts',
          call: 'contradicts',
          at: '2026-10-16T10:00:01.000Z',
        },
      ],
    );
    harness.audit.events.length = 0;
    await deliver({ ...delivered, documentConformance: [answered('src/logger.ts')] }, bare);
    expect(harness.audit.ofType('obligation.judged')[0]?.payload.contradicts).toEqual([
      { obligationId: 'rule.logger-only#2', reply: 'none' },
    ]);
    // Never sent a ready turn: no ready_check.completed.
    expect(harness.audit.ofType('ready_check.completed')).toEqual([]);
  });

  it('a run that kept no record, and a run that never delivers, emit neither', async () => {
    await engine().runActivity(
      { contract: doerContract(), activityRole: 'designer' },
      createFinalizeHost(delivered),
      context(profileOf('rule.logger-only')),
    );
    expect(harness.audit.ofType('gate.decided').map((fact) => fact.payload.decision)).toEqual([
      'allow',
    ]);
    expect(harness.audit.ofType('obligation.judged')).toEqual([]);
    expect(harness.audit.ofType('ready_check.completed')).toEqual([]);
    harness.audit.events.length = 0;
    // `must` #1 not followed: the ledger rule refuses, nothing is delivered.
    const outcome = await deliver(
      {
        ...delivered,
        documentConformance: [
          {
            documentId: 'rule.logger-only',
            status: 'holds',
            items: [
              { n: 1, status: 'not_followed', reason: 'later' },
              { n: 2, status: 'holds', locator: 'src/write.ts' },
            ],
          },
        ],
      },
      judgedRecord(),
    );
    expect(outcome.delivered).toBe(false);
    expect(harness.audit.ofType('obligation.judged')).toEqual([]);
    expect(harness.audit.ofType('ready_check.completed')).toEqual([]);
  });
});

describe('submit.rejected — the obligations a refusal named (in-session-doer-validation 1.6)', () => {
  it('a conformance refusal carries the obligation ids its findings name, on the draft too', async () => {
    const host = {
      obtainSubmission: async (input: ObtainInput) => {
        const tool = input.session.sessionTools.tools.find((t) => t.name === SUBMIT);
        if (tool === undefined) throw new Error('no submit tool');
        const call = {
          callId: 'call-1',
          emitEvent: () => {
            /* the engine's own emissions are what this spec reads */
          },
          awaitOwnerAnswer: () => Promise.reject(new Error('no owner')),
        };
        await tool
          .handler(
            {
              verdict: 'approve',
              documentConformance: [
                {
                  documentId: 'rule.logger-only',
                  status: 'holds',
                  // #1 a `must` not followed (and no reason); #2 cites nothing.
                  items: [
                    { n: 1, status: 'not_followed' },
                    { n: 2, status: 'holds' },
                  ],
                },
              ],
            },
            call,
          )
          .catch(() => {
            /* refused: the rejection is what this spec reads */
          });
        return {
          payload: undefined,
          degraded: false,
          reason: 'max_turns' as const,
          diagnostics: '',
          submits: { attempts: 1, rejected: 1 },
        };
      },
    };
    await engine().runActivity(
      { contract: doerContract(), activityRole: 'designer' },
      host,
      context(profileOf('rule.logger-only')),
    );
    const [fact] = harness.audit.ofType('submit.rejected');
    expect(fact?.payload).toMatchObject({
      layer: 'engine',
      kind: 'gate',
      codes: expect.arrayContaining([
        'obligation_must_not_followed',
        'obligation_evidence_missing',
      ]),
      obligationIds: ['rule.logger-only#1', 'rule.logger-only#2'],
    });
    expect(fact?.payload).not.toHaveProperty('obligationIdsTotal');
    // The draft's rejection carries them as well — what `activity_records.submit_rejections` keeps.
    const draft = await getArtifactPersister().readOutputData(RECORD);
    expect((draft as { rejections?: unknown[] } | null)?.rejections).toEqual([
      expect.objectContaining({
        kind: 'gate',
        obligationIds: ['rule.logger-only#1', 'rule.logger-only#2'],
      }),
    ]);
  });

  it('a schema refusal names no obligation', async () => {
    await run(submittingHost([{ verdict: 'nope' }]));
    expect(harness.audit.ofType('submit.rejected')[0]?.payload).not.toHaveProperty('obligationIds');
  });
});
