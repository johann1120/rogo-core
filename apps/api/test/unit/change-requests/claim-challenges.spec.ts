// verified-review-cycle 3.5 and 3.6 — the reviewer reads the verdict record, a verified claim is
// challenged with evidence or not disputed at all, and the detailed design leaves the obligation
// judge.
//
//   3.6  the detailed design's assembled completion checks hold no judge (the solution design, the
//        release plan and the developer keep it); its submit and revise tools take no
//        `judgeReply`, while a stored detail carrying one still parses, reply and all
//   3.5  the claims reach every detailed-design reviewer with their verdicts, in round 1 and after,
//        under the producer's list; a dispute resting on a `holds` claim without a challenge is
//        refused; a challenge sends its places to the same verifier (a fake here), whose answer
//        stands — a refutation lets the dispute stand and reaches the doer's revise, a `holds`
//        refuses the dispute; a challenge on the same places is answered once
//
// On fake workspaces (files in memory) and a fake verifier behind them.

import type { Claim, ObligationLedger } from '@rogo/api-schemas';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  designReviewContract,
  detailedDesignReviewContract,
} from '../../../src/change-requests/core/activities/design-review/contract.js';
import { detailedDesignContract } from '../../../src/change-requests/core/activities/detailed-design/contract.js';
import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import { planReviewContract } from '../../../src/change-requests/core/activities/plan-review/contract.js';
import {
  deliveredClaimChallenges,
  withChallengeVerdicts,
  withClaimChallengeVerdicts,
} from '../../../src/change-requests/core/structured-contract/claim-challenges.js';
import {
  CLAIM_CHALLENGE_CHECK_ID,
  claimChallengeCheckOf,
} from '../../../src/change-requests/core/structured-contract/completion/claim-challenge-check.js';
import {
  CLAIM_VERIFIER_CHECK_ID,
  claimVerifierCheckOf,
} from '../../../src/change-requests/core/structured-contract/completion/claim-verifier-check.js';
import type {
  CompletionContext,
  CompletionWorkspace,
  WorkspaceClaimVerifyRequest,
} from '../../../src/change-requests/core/structured-contract/completion/completion-check.js';
import {
  activityIoCompletionChecks,
  listStructuredContracts,
  obligationGateFindings,
  resetStructuredContracts,
  type StructuredContract,
} from '../../../src/change-requests/core/structured-contract/index.js';
import {
  createValidationRecordStore,
  deliveredClaimVerdicts,
  seededValidationRecord,
  type ValidationRecord,
  type ValidationRecordStore,
} from '../../../src/change-requests/core/structured-contract/validation-record.js';
import type { DocumentProfile } from '../../../src/governance/core/document-driven-governance/profile.js';
import { renderDocumentsSection } from '../../../src/governance/core/document-driven-governance/render.js';
import {
  type AttestationGateContext,
  attestationContextFor,
  attestationFindings,
  producerLedgersOf,
  renderAttestationFinding,
} from '../../../src/governance/core/obligation-ledger/attestation-rule.js';
import { ledgerDigestOf } from '../../../src/governance/core/obligation-ledger/ledger.js';
import type {
  ClaimVerification,
  ClaimVerifierResult,
} from '../../../src/governance/core/ports/ClaimVerifier.port.js';
import { verifierPromptOf } from '../../../src/models/infrastructure/agents/subscriptions/claim-verifier-prompt.js';
import { defaultHeadlessRunCaps } from '../../../src/platform/core/domain/settings/headless-limits.js';
import cr14Cycle1 from '../../fixtures/behaviour-baseline/cr-14/detailed_design.cycle-1.result.json' with {
  type: 'json',
};

// Reading is admitted for every kind here (3.3's list and its routing are
// `claim-reading-admission.spec.ts`'s): this spec is about what a challenge does.
// A test that is about the admission list sets `admission.kinds`: only those are admitted then.
const admission = vi.hoisted(() => ({ kinds: null as ReadonlySet<string> | null }));
vi.mock(
  '../../../src/change-requests/core/structured-contract/completion/claim-reading-admission.js',
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    readingAdmitted: (kind: string) => admission.kinds === null || admission.kinds.has(kind),
  }),
);

// ── 3.6 ─────────────────────────────────────────────────────────────────────

describe('the detailed design leaves the obligation judge (3.6)', () => {
  let contracts: StructuredContract[];
  beforeEach(() => {
    resetStructuredContracts();
    registerActivityContracts();
    contracts = listStructuredContracts();
  });
  afterEach(() => {
    resetStructuredContracts();
  });

  function checksOf(activityType: string): string[] {
    const contract = contracts.find((one) => one.activityType === activityType);
    if (contract === undefined) throw new Error(`no ${activityType} contract`);
    return activityIoCompletionChecks(contract).map((check) => check.id);
  }

  // The obligation judge is retired everywhere (verified-review-cycle 11.4): no doer's assembled
  // checks hold it, and the claim verifier is the claiming doers'.
  it('its assembled completion checks hold the claim verifier and no judge; no doer keeps a judge', () => {
    expect(checksOf('detailed_design')).toContain(CLAIM_VERIFIER_CHECK_ID);
    for (const doer of ['detailed_design', 'solution_architect', 'release_planner', 'developer']) {
      expect(checksOf(doer)).not.toContain('obligation-judge');
    }
  });

  it('no submit or revise tool takes a judgeReply (11.4)', () => {
    expect(shown(detailedDesignContract.schema)).not.toContain('judgeReply');
    expect(
      shown(detailedDesignContract.advertisedSchema ?? detailedDesignContract.schema),
    ).not.toContain('judgeReply');
    const revise = detailedDesignContract.forSettings?.(null, { revise: true });
    expect(revise).toBeDefined();
    expect(shown(revise?.schema ?? z.never())).not.toContain('judgeReply');
    for (const contract of contracts) {
      expect(shown(contract.schema), contract.activityType).not.toContain('judgeReply');
    }
  });

  it('a stored detail with a judgeReply still parses, reply kept; a submit drops it', () => {
    // CR-14's cycle-1 detail as its step folder kept it: its answers carry the judge replies.
    const stored: unknown = cr14Cycle1;
    expect(JSON.stringify(stored)).toContain('judgeReply');
    const read = detailedDesignContract.storedSchema?.safeParse(stored);
    expect(read?.success).toBe(true);
    expect(JSON.stringify(read?.data)).toContain('judgeReply');
    const submitted = detailedDesignContract.schema.safeParse(stored);
    expect(submitted.success).toBe(true);
    expect(JSON.stringify(submitted.data)).not.toContain('judgeReply');
  });
});

// ── fixtures ────────────────────────────────────────────────────────────────

// A schema as its tool advertises it.
function shown(schema: z.ZodType): string {
  return JSON.stringify(z.toJSONSchema(schema));
}

const SUBJECT = 'src/trace/recordAgentTrace.ts';
const CALLEE = 'src/trace/requests.ts';
const PLACE = 'src/trace/requests.ts:1';

// Read by the verifier (`order`), and by the deterministic checks (`exists`).
const ORDER: Claim = {
  id: 'k1',
  kind: 'order',
  statement: '`recordTurns` runs before `recordRequests`.',
  subject: { path: SUBJECT, symbol: 'recordAgentTrace' },
  locators: [],
  expected: ['recordTurns', 'recordRequests'],
};
const EXISTS: Claim = {
  id: 'k2',
  kind: 'exists',
  statement: '`recordAgentTrace` is declared in the trace module.',
  subject: { path: SUBJECT, symbol: 'recordAgentTrace' },
  locators: [],
  expected: true,
};

function files(): Map<string, string> {
  return new Map([
    [
      SUBJECT,
      'export async function recordAgentTrace(run) {\n  await recordTurns(run);\n  await recordRequests(run);\n}\n',
    ],
    [CALLEE, 'export async function recordRequests() {}\n'],
  ]);
}

const VERIFIER = {
  agent: 'headless-verifier',
  model: 'codex/gpt-6.1',
  promptVersion: 'claim-verifier@2',
};

type Answer = Partial<ClaimVerification> & Pick<ClaimVerification, 'verdict'>;

function workspaceOf(
  repo: Map<string, string>,
  answers: (request: WorkspaceClaimVerifyRequest) => Readonly<Record<string, Answer>>,
): { workspace: CompletionWorkspace; asked: WorkspaceClaimVerifyRequest[] } {
  const asked: WorkspaceClaimVerifyRequest[] = [];
  const workspace: CompletionWorkspace = {
    verification: () => Promise.reject(new Error('not used')),
    readFiles: (paths) =>
      Promise.resolve(
        paths.map((path) => {
          const content = repo.get(path);
          return content === undefined
            ? { path, content: null, notChecked: 'absent' as const }
            : { path, content };
        }),
      ),
    verifyClaims: (request): Promise<ClaimVerifierResult> => {
      asked.push(request);
      const by = answers(request);
      return Promise.resolve({
        ok: true,
        verifier: VERIFIER,
        verifications: request.items.flatMap((item) => {
          const one = by[item.claimId];
          return one === undefined
            ? []
            : [
                {
                  claimId: item.claimId,
                  answer: 'recordTurns',
                  premises: [],
                  evidence: [{ path: SUBJECT, line: 2, found: 'await recordTurns(run)' }],
                  filesRead: [SUBJECT],
                  ...one,
                },
              ];
        }),
      });
    },
  };
  return { workspace, asked };
}

const LIMITS = { ...defaultHeadlessRunCaps(), claimVerifierAttempts: 2 };

// The doer's delivery: its claims verified by the doer's own check, the verdicts it delivers.
async function doerDelivery(claims: readonly Claim[]): Promise<ValidationRecord> {
  const store = createValidationRecordStore({ activityRecordId: 'dd-1', state: {} });
  const check = claimVerifierCheckOf(detailedDesignContract, { validation: store });
  if (check === null) throw new Error('no verifier check');
  const { workspace } = workspaceOf(files(), () => ({ k1: { verdict: 'holds' } }));
  await check.check(
    {
      ...baseCtx('detailed_design', 'mcp__rogo_detailed_design__submit_detailed_design'),
      submitted: { claims },
    } as never,
    workspace,
  );
  return store.read();
}

function baseCtx(activityType: string, submitTool: string): Omit<CompletionContext, 'submitted'> {
  return {
    trigger: 'end_turn',
    activityType,
    submitTool,
    rejections: [],
    submits: { attempts: 1, rejected: 0 },
    finalText: 'Submitted.',
    gateContext: {},
    followUpsSent: [],
    run: { stepParameters: {}, priorOutputs: {} },
    limits: LIMITS,
  };
}

const OBLIGATION = {
  id: 'check.side-effects#1',
  documentId: 'check.side-effects',
  n: 1,
  text: 'Name every side effect of the change.',
  level: 'must' as const,
  evidence: 'cite_file' as const,
  digest: 'abcd1234',
};
const LEDGER: ObligationLedger = {
  digest: ledgerDigestOf([OBLIGATION]),
  obligations: [OBLIGATION],
};

// The detailed design's output as a reviewer is handed it: its list, its answer citing `claim:k1`,
// its claims and the verdicts its delivery carries.
function producerOutput(
  claims: readonly Claim[],
  record: ValidationRecord,
): Record<string, Record<string, unknown>> {
  const documentConformance = [
    {
      documentId: 'check.side-effects',
      status: 'holds',
      items: [{ n: 1, status: 'holds', locator: 'claim:k1' }],
    },
  ];
  return {
    detailed_design: {
      contractId: 'detailed_design@1',
      payload: { claims, documentConformance },
      documentConformance,
      obligationLedger: LEDGER,
      claimVerdicts: deliveredClaimVerdicts(record, claims),
    },
  };
}

const DISPUTE = {
  activityType: 'detailed_design',
  documentId: 'check.side-effects',
  obligationId: 'check.side-effects#1',
  assessment: 'disputed' as const,
  reason: 'The side effects rest on a wrong order of the two writes.',
};

const CHALLENGE = {
  activityType: 'detailed_design',
  claimId: 'k1',
  locators: [PLACE],
  toHold: 'recordRequests runs first.',
};

function claimRules(
  ctx: AttestationGateContext,
  challenges: Parameters<typeof attestationFindings>[4],
): string[] {
  return attestationFindings([DISPUTE], ctx, false, true, challenges)
    .map((finding) => finding.rule)
    .filter((rule) => rule.startsWith('attestation_claim_'));
}

// ── 3.5: the brief ───────────────────────────────────────────────────────────

function reviewerProfile(prior: Record<string, Record<string, unknown>>): DocumentProfile {
  return {
    schemaVersion: 1,
    profileDigest: 'abcd1234abcd1234',
    warnings: [],
    entries: [],
    ledgersOwed: producerLedgersOf(prior),
    rowsOwed: false,
  };
}

describe('every detailed-design reviewer reads the claims with their verdicts (3.5)', () => {
  it('in round 1: each claim, its verdict, how it was found and the places it rests on', async () => {
    const record = await doerDelivery([ORDER, EXISTS]);
    const text =
      renderDocumentsSection(
        reviewerProfile(producerOutput([ORDER, EXISTS], record)),
        'detailed_design_review_l1',
        'reviewer',
      ) ?? '';
    expect(text).toContain("detailed_design's claims about the existing code");
    expect(text).toContain(
      '- `claim:k1` (order) "`recordTurns` runs before `recordRequests`." on `src/trace/recordAgentTrace.ts` (`recordAgentTrace`) — **holds** (read); rests on `src/trace/recordAgentTrace.ts:2` ("await recordTurns(run)")',
    );
    expect(text).toMatch(/- `claim:k2` \(exists\) .* — \*\*holds\*\* \(checked\)/u);
  });

  it('in a later round: the revise’s verdicts, a challenge’s refutation among them', async () => {
    const record = await doerDelivery([ORDER]);
    // The revise's record, seeded from a base its reviewer's challenge refuted k1 on.
    const challenged = {
      ...record,
      claimVerdicts: [
        ...(record.claimVerdicts ?? []),
        {
          ...(record.claimVerdicts ?? [])[0],
          verdict: 'refuted' as const,
          reason: 'recordRequests runs first',
          challenge: { by: 'detailed_design_review_l1', locators: [PLACE] },
          round: 2,
          at: '2026-11-04T00:00:00.000Z',
        },
      ],
    } as ValidationRecord;
    const text =
      renderDocumentsSection(
        reviewerProfile(producerOutput([ORDER], challenged)),
        'detailed_design_review_l2',
        'reviewer',
      ) ?? '';
    expect(text).toContain(
      '**refuted** (read, on detailed_design_review_l1\'s challenge) — "recordRequests runs first"',
    );
  });

  // Both design families' reviewers: the high-level design states claims too since
  // verified-review-cycle 11.1. A plan reviewer takes none: since 11.2 it is shown the planner's
  // claims with their verdicts, read-only, as it is the detailed design's.
  it('the reviewers of a claim-stating design take claimChallenges; a plan reviewer does not', () => {
    for (const contract of [detailedDesignReviewContract, designReviewContract]) {
      expect(shown(contract.schema)).toContain('claimChallenges');
      expect('claimChallengesOf' in (contract.attestsObligations ?? {})).toBe(true);
      expect(activityIoCompletionChecks(contract).map((c) => c.id)).toEqual([
        CLAIM_CHALLENGE_CHECK_ID,
      ]);
    }
    const planReview = planReviewContract as unknown as StructuredContract;
    expect(shown(planReview.schema)).not.toContain('claimChallenges');
    expect('claimChallengesOf' in (planReview.attestsObligations ?? {})).toBe(false);
  });
});

// ── 3.5: the attestation rule ───────────────────────────────────────────────

describe('a dispute of a verified claim is a challenge or nothing (3.5)', () => {
  it('a dispute resting on a `holds` claim, with no challenge naming it, is refused', async () => {
    const record = await doerDelivery([ORDER]);
    const ctx = attestationContextFor(producerOutput([ORDER], record), null, null);
    const findings = attestationFindings([DISPUTE], ctx, false, true, []);
    const refused = findings.find(
      (finding) => finding.rule === 'attestation_claim_dispute_without_challenge',
    );
    expect(refused).toBeDefined();
    if (refused === undefined) return;
    const text = renderAttestationFinding(refused);
    expect(text).toContain('`claim:detailed_design/k1`');
    expect(text).toContain('claimChallenges');
    // Its row names the obligation, so the refusal is counted against it.
    expect(refused).toMatchObject({ rows: [{ obligationId: 'check.side-effects#1' }] });
  });

  it('a design review’s submit gate refuses it, by its contract; a plan review’s does not apply it', async () => {
    const record = await doerDelivery([ORDER]);
    const ctx = { attestation: attestationContextFor(producerOutput([ORDER], record), null, null) };
    const payload = {
      verdict: 'revise',
      revisionId: 1,
      conditions: [],
      comments: [
        {
          id: 'c1',
          doc: 'design/detailed-design.md',
          sectionId: 'detailed-design#side-effects',
          comment: ['The side effects rest on a wrong order.'],
          kind: 'must_fix',
          obligationId: 'check.side-effects#1',
          toHold: 'State the order the code has.',
        },
      ],
      mustAnswer: [],
      documentConformance: [],
      upstreamConformance: [DISPUTE],
    };
    const codes = (contract: StructuredContract, sent: Record<string, unknown>): string[] =>
      obligationGateFindings(contract, sent as never, ctx as never).map((finding) => finding.code);
    expect(codes(detailedDesignReviewContract as never, payload)).toContain(
      'attestation_claim_dispute_without_challenge',
    );
    expect(
      codes(detailedDesignReviewContract as never, { ...payload, claimChallenges: [CHALLENGE] }),
    ).not.toContain('attestation_claim_dispute_without_challenge');
    // The high-level design's reviewers too (verified-review-cycle 11.1).
    expect(codes(designReviewContract as never, payload)).toContain(
      'attestation_claim_dispute_without_challenge',
    );
    expect(
      codes(designReviewContract as never, { ...payload, claimChallenges: [CHALLENGE] }),
    ).not.toContain('attestation_claim_dispute_without_challenge');
    expect(codes(planReviewContract as never, payload)).not.toContain(
      'attestation_claim_dispute_without_challenge',
    );
  });

  it('a challenge naming it lets the dispute through until the verifier answers', async () => {
    const record = await doerDelivery([ORDER]);
    const ctx = attestationContextFor(producerOutput([ORDER], record), null, null);
    expect(claimRules(ctx, [CHALLENGE])).toEqual([]);
  });

  it('a challenge of a claim nobody states is refused', async () => {
    const record = await doerDelivery([ORDER]);
    const ctx = attestationContextFor(producerOutput([ORDER], record), null, null);
    expect(claimRules(ctx, [CHALLENGE, { ...CHALLENGE, claimId: 'k9' }])).toEqual([
      'attestation_claim_challenge_unknown',
    ]);
    // model-step-tools 2.6: the refusal names the claims there are to challenge.
    const finding = attestationFindings([DISPUTE], ctx, false, true, [
      { ...CHALLENGE, claimId: 'k9' },
    ]).find((f) => f.rule === 'attestation_claim_challenge_unknown');
    if (finding === undefined) throw new Error('no finding');
    expect(renderAttestationFinding(finding)).toMatch(/one of `[a-z_]+\/[^`]+`/u);
  });

  it('a refuted claim needs no challenge; a reviewer that cannot challenge is held to none of it', async () => {
    const refuted = await doerDeliveryRefuting();
    const ctx = attestationContextFor(producerOutput([ORDER], refuted), null, null);
    expect(claimRules(ctx, [])).toEqual([]);
    const held = attestationContextFor(
      producerOutput([ORDER], await doerDelivery([ORDER])),
      null,
      null,
    );
    expect(claimRules(held, null)).toEqual([]);
  });
});

async function doerDeliveryRefuting(): Promise<ValidationRecord> {
  const store = createValidationRecordStore({ activityRecordId: 'dd-1', state: {} });
  const check = claimVerifierCheckOf(detailedDesignContract, { validation: store });
  if (check === null) throw new Error('no verifier check');
  const { workspace } = workspaceOf(files(), () => ({
    k1: { verdict: 'refuted', answer: 'recordRequests' },
  }));
  await check.check(
    {
      ...baseCtx('detailed_design', 'mcp__rogo_detailed_design__submit_detailed_design'),
      submitted: { claims: [ORDER] },
    } as never,
    workspace,
  );
  return store.read();
}

// ── 3.5: the challenge goes to the same verifier ───────────────────────────

const REVIEW_TOOL = 'mcp__rogo_detailed_design_review__submit_detailed_design_review';

function reviewerCtx(
  prior: Record<string, Record<string, unknown>>,
  submitted: Record<string, unknown>,
): CompletionContext {
  return {
    ...baseCtx('detailed_design_review_l1', REVIEW_TOOL),
    submitted,
    gateContext: { attestation: attestationContextFor(prior, null, null) },
  };
}

function reviewerSetup(): {
  store: ValidationRecordStore;
  check: NonNullable<ReturnType<typeof claimChallengeCheckOf>>;
} {
  const store = createValidationRecordStore({ activityRecordId: 'rv-1', state: {} });
  const check = claimChallengeCheckOf(detailedDesignReviewContract, { validation: store });
  if (check === null) throw new Error('no challenge check');
  return { store, check };
}

describe('a challenge re-runs the same verifier with its places, and its answer stands (3.5)', () => {
  it('refuted: the verifier was asked on the places alone, the dispute stands, the doer’s revise is told', async () => {
    const delivered = await doerDelivery([ORDER]);
    const prior = producerOutput([ORDER], delivered);
    const { store, check } = reviewerSetup();
    const { workspace, asked } = workspaceOf(files(), () => ({
      k1: { verdict: 'refuted', answer: 'recordRequests' },
    }));
    const submitted = { upstreamConformance: [DISPUTE], claimChallenges: [CHALLENGE] };
    expect(await check.check(reviewerCtx(prior, submitted), workspace)).toBeNull();
    // Asked once, with the challenge's places — never its toHold, never the claim's statement.
    expect(asked).toHaveLength(1);
    const item = asked[0]?.items[0];
    expect(item?.challenge?.locators).toEqual([PLACE]);
    expect(JSON.stringify(item)).not.toContain('recordRequests runs first');
    expect(JSON.stringify(item)).not.toContain('runs before');
    // Recorded as the producer's claim, decided on this reviewer's challenge.
    const entry = store.read().claimVerdicts?.at(-1);
    expect(entry).toMatchObject({
      claimId: 'k1',
      verdict: 'refuted',
      method: 'reading',
      producer: 'detailed_design',
      challenge: { by: 'detailed_design_review_l1', locators: [PLACE] },
    });
    // The gate lets the dispute stand on it.
    const gate = withClaimChallengeVerdicts(true, submittedGateCtx(prior), store.read());
    expect(claimRules(gate.attestation, [CHALLENGE])).toEqual([]);
    // The delivery carries the challenge with its answer.
    const challenges = deliveredClaimChallenges(store.read(), [CHALLENGE]);
    expect(challenges).toMatchObject([{ claimId: 'k1', verdict: { verdict: 'refuted' } }]);

    // The doer's revise: the challenge's refutation is k1's standing verdict on its seeded record,
    // told to the doer once, and not verified away — the challenge stays its input.
    const base = withChallengeVerdicts(delivered, 'detailed_design', [
      {
        recordId: 'rv-1',
        outputData: { claimChallenges: challenges },
        at: '2026-11-04T00:00:00.000Z',
      },
    ]);
    const seeded = seededValidationRecord(base, { activityRecordId: 'dd-2', from: 'dd-1' });
    expect(seeded?.claimVerdicts?.at(-1)).toMatchObject({
      verdict: 'refuted',
      carriedFrom: 'rv-1',
    });
    if (seeded === undefined) throw new Error('nothing seeded');
    const doerStore = createValidationRecordStore({ activityRecordId: 'dd-2', state: {} });
    await doerStore.update(() => seeded);
    const doer = claimVerifierCheckOf(detailedDesignContract, { validation: doerStore });
    const doerSide = workspaceOf(files(), () => ({ k1: { verdict: 'holds' } }));
    const told = await doer?.check(
      {
        ...baseCtx('detailed_design', 'mcp__rogo_detailed_design__submit_detailed_design'),
        submitted: { claims: [ORDER] },
      } as never,
      doerSide.workspace,
    );
    expect(doerSide.asked).toHaveLength(0);
    expect(told?.message).toContain('found it does not hold');
    expect(deliveredClaimVerdicts(doerStore.read(), [ORDER])[0]).toMatchObject({
      verdict: 'refuted',
      challenge: { by: 'detailed_design_review_l1' },
    });
  });

  it('the verifier is asked the open question again with the reviewer’s places — no statement, no argument', () => {
    const prompt = verifierPromptOf(
      [
        {
          claimId: 'k1',
          kind: 'order',
          subject: ORDER.subject,
          expected: ORDER.expected,
          challenge: {
            locators: [PLACE],
            previous: { answer: 'recordTurns', evidence: [{ path: SUBJECT, line: 2 }] },
          },
        },
      ],
      { turnsPerClaim: 5 },
    );
    expect(prompt).toContain('a reviewer doubts the answer given before');
    expect(prompt).toContain(`\`${PLACE}\``);
    expect(prompt).toContain(`\`${SUBJECT}:2\``);
    expect(prompt).not.toContain(ORDER.statement);
    expect(prompt).not.toContain(CHALLENGE.toHold);
  });

  it('holds: the reviewer is told once that the answer stands, and the dispute is then refused', async () => {
    const prior = producerOutput([ORDER], await doerDelivery([ORDER]));
    const { store, check } = reviewerSetup();
    const { workspace, asked } = workspaceOf(files(), () => ({ k1: { verdict: 'holds' } }));
    const submitted = { upstreamConformance: [DISPUTE], claimChallenges: [CHALLENGE] };
    const finding = await check.check(reviewerCtx(prior, submitted), workspace);
    expect(finding?.checkId).toBe(CLAIM_CHALLENGE_CHECK_ID);
    expect(finding?.message).toContain('Its answer stands');
    expect(finding?.message).toContain('`claim:detailed_design/k1`');
    expect(finding?.claimRound).toBeTypeOf('number');
    const gate = withClaimChallengeVerdicts(true, submittedGateCtx(prior), store.read());
    const findings = attestationFindings([DISPUTE], gate.attestation, false, true, [CHALLENGE]);
    const answered = findings.find((one) => one.rule === 'attestation_claim_challenge_answered');
    expect(answered).toBeDefined();
    if (answered !== undefined) {
      expect(renderAttestationFinding(answered)).toContain('Its answer stands');
    }
    // Other places are a new input: the dispute passes again until the verifier answers them.
    expect(claimRules(gate.attestation, [{ ...CHALLENGE, locators: [`${SUBJECT}:3`] }])).toEqual(
      [],
    );
    expect(asked).toHaveLength(1);
  });

  it('a challenge on the same places is answered once; a reply changes nothing', async () => {
    const prior = producerOutput([ORDER], await doerDelivery([ORDER]));
    const { check } = reviewerSetup();
    const { workspace, asked } = workspaceOf(files(), () => ({ k1: { verdict: 'refuted' } }));
    const submitted = { upstreamConformance: [DISPUTE], claimChallenges: [CHALLENGE] };
    await check.check(reviewerCtx(prior, submitted), workspace);
    await check.check(reviewerCtx(prior, submitted), workspace);
    await check.check(
      reviewerCtx(prior, {
        ...submitted,
        coverage: { checked: ['I read it twice.'], notChecked: [] },
      }),
      workspace,
    );
    expect(asked).toHaveLength(1);
    await check.check(
      reviewerCtx(prior, {
        ...submitted,
        claimChallenges: [{ ...CHALLENGE, locators: [`${SUBJECT}:3`] }],
      }),
      workspace,
    );
    expect(asked).toHaveLength(2);
  });

  it('a deterministically verified claim is checked again the same way — no verifier, the same answer', async () => {
    const prior = producerOutput([EXISTS], await doerDelivery([EXISTS]));
    const { store, check } = reviewerSetup();
    const { workspace, asked } = workspaceOf(files(), () => ({ k2: { verdict: 'refuted' } }));
    const finding = await check.check(
      reviewerCtx(prior, { claimChallenges: [{ ...CHALLENGE, claimId: 'k2' }] }),
      workspace,
    );
    expect(asked).toHaveLength(0);
    expect(store.read().claimVerdicts?.at(-1)).toMatchObject({
      claimId: 'k2',
      verdict: 'holds',
      method: 'deterministic',
      challenge: { by: 'detailed_design_review_l1' },
    });
    expect(finding?.message).toContain('Its answer stands');
  });
});

describe('a refuted claim with an unchanged digest is not verified again (3.1, 3.4)', () => {
  it('the doer’s refuted claim is asked once; a reply changes nothing', async () => {
    const store = createValidationRecordStore({ activityRecordId: 'dd-1', state: {} });
    const check = claimVerifierCheckOf(detailedDesignContract, { validation: store });
    const { workspace, asked } = workspaceOf(files(), () => ({ k1: { verdict: 'refuted' } }));
    const ctx = (extra: Record<string, unknown> = {}) =>
      ({
        ...baseCtx('detailed_design', 'mcp__rogo_detailed_design__submit_detailed_design'),
        submitted: { claims: [ORDER], ...extra },
      }) as never;
    await check?.check(ctx(), workspace);
    await check?.check(ctx(), workspace);
    await check?.check(
      ctx({ weakestPoints: [{ text: 'The order is right, I read it twice.' }] }),
      workspace,
    );
    expect(asked).toHaveLength(1);
    expect(deliveredClaimVerdicts(store.read(), [ORDER])[0]?.verdict).toBe('refuted');
  });
});

// The reviewer's gate context, as built before the run (`attestation`).
function submittedGateCtx(prior: Record<string, Record<string, unknown>>): {
  attestation: AttestationGateContext;
} {
  return { attestation: attestationContextFor(prior, null, null) };
}

// ── 3.5 with 3.3: admission, counter-evidence, the folded refutation ─────────

// The doer's revise as seeded after its reviewer's challenge refuted k1 (`order`): the delivery
// verified while `order` was read, the challenge answered `refuted`, folded into the base.
async function revisedDoer(): Promise<ValidationRecordStore> {
  const delivered = await doerDelivery([ORDER]);
  const prior = producerOutput([ORDER], delivered);
  const { store, check } = reviewerSetup();
  const { workspace } = workspaceOf(files(), () => ({ k1: { verdict: 'refuted' } }));
  await check.check(
    reviewerCtx(prior, { upstreamConformance: [DISPUTE], claimChallenges: [CHALLENGE] }),
    workspace,
  );
  const base = withChallengeVerdicts(delivered, 'detailed_design', [
    {
      recordId: 'rv-1',
      outputData: { claimChallenges: deliveredClaimChallenges(store.read(), [CHALLENGE]) },
      at: '2026-11-04T00:00:00.000Z',
    },
  ]);
  const seeded = seededValidationRecord(base, { activityRecordId: 'dd-2', from: 'dd-1' });
  if (seeded === undefined) throw new Error('nothing seeded');
  const doerStore = createValidationRecordStore({ activityRecordId: 'dd-2', state: {} });
  await doerStore.update(() => seeded);
  return doerStore;
}

// The doer's turn end; its payload is the claims alone.
function doerCtx(claims: readonly Claim[]): never {
  return {
    ...baseCtx('detailed_design', 'mcp__rogo_detailed_design__submit_detailed_design'),
    submitted: { claims },
  } as never;
}

describe('challenges and the admission list, counter-evidence and the revise (3.3, 3.4, 3.5)', () => {
  afterEach(() => {
    admission.kinds = null;
  });

  it('a challenge of a claim whose kind is not admitted to reading is answered not_admitted, never read', async () => {
    const prior = producerOutput([ORDER], await doerDelivery([ORDER]));
    admission.kinds = new Set();
    const { store, check } = reviewerSetup();
    const { workspace, asked } = workspaceOf(files(), () => ({ k1: { verdict: 'holds' } }));
    const finding = await check.check(
      reviewerCtx(prior, { upstreamConformance: [DISPUTE], claimChallenges: [CHALLENGE] }),
      workspace,
    );
    expect(asked).toHaveLength(0);
    expect(finding).toBeNull();
    const entry = store.read().claimVerdicts?.at(-1);
    expect(entry).toMatchObject({
      claimId: 'k1',
      verdict: 'undeterminable',
      producer: 'detailed_design',
      challenge: { by: 'detailed_design_review_l1', locators: [PLACE] },
    });
    expect(entry?.reason).toMatch(/^not_admitted/u);
    // No longer a verified claim: the dispute resting on it stands.
    const gate = withClaimChallengeVerdicts(true, submittedGateCtx(prior), store.read());
    expect(claimRules(gate.attestation, [CHALLENGE])).toEqual([]);
  });

  it('the doer’s counter-evidence to a challenge’s refutation is read with both places, and the challenge stays an input', async () => {
    const doerStore = await revisedDoer();
    const doer = claimVerifierCheckOf(detailedDesignContract, { validation: doerStore });
    const { workspace, asked } = workspaceOf(files(), () => ({
      k1: { verdict: 'refuted', answer: 'recordRequests' },
    }));
    const countered = { ...ORDER, counterEvidence: [`${SUBJECT}:2`] };
    await doer?.check(doerCtx([countered]), workspace);
    expect(asked).toHaveLength(1);
    const item = asked[0]?.items[0];
    expect(item?.challenge?.locators).toEqual([PLACE]);
    expect(item?.counterEvidence?.locators).toEqual([`${SUBJECT}:2`]);
    const entry = doerStore.read().claimVerdicts?.at(-1);
    expect(entry).toMatchObject({
      verdict: 'refuted',
      counterEvidence: [`${SUBJECT}:2`],
      challenge: { by: 'detailed_design_review_l1', locators: [PLACE] },
    });
    // Its files are among the reads, and nothing re-opens it: asked again, nothing is read.
    expect(entry?.reads.map((read) => read.path)).toContain(CALLEE);
    await doer?.check(doerCtx([countered]), workspace);
    expect(asked).toHaveLength(1);
    expect(deliveredClaimVerdicts(doerStore.read(), [countered])[0]).toMatchObject({
      verdict: 'refuted',
      challenge: { by: 'detailed_design_review_l1' },
    });
  });

  it('a folded refutation of a kind no longer admitted stands — not overwritten by not_admitted — until counter-evidence re-opens it', async () => {
    const doerStore = await revisedDoer();
    admission.kinds = new Set();
    const doer = claimVerifierCheckOf(detailedDesignContract, { validation: doerStore });
    const { workspace, asked } = workspaceOf(files(), () => ({ k1: { verdict: 'holds' } }));
    const told = await doer?.check(doerCtx([ORDER]), workspace);
    expect(asked).toHaveLength(0);
    expect(told?.message).toContain('found it does not hold');
    expect(deliveredClaimVerdicts(doerStore.read(), [ORDER])[0]).toMatchObject({
      verdict: 'refuted',
      method: 'reading',
      challenge: { by: 'detailed_design_review_l1' },
    });
    // Counter-evidence is a new input: re-opened, and — `order` not read now — not_admitted, the
    // challenge still an input of it.
    const countered = { ...ORDER, counterEvidence: [`${SUBJECT}:2`] };
    await doer?.check(doerCtx([countered]), workspace);
    expect(asked).toHaveLength(0);
    const reopened = deliveredClaimVerdicts(doerStore.read(), [countered])[0];
    expect(reopened).toMatchObject({
      verdict: 'undeterminable',
      challenge: { by: 'detailed_design_review_l1' },
    });
    expect(reopened?.reason).toMatch(/^not_admitted/u);
    // A changed claim drops the challenge with the old claim.
    const changed = { ...ORDER, statement: '`recordRequests` runs before `recordTurns`.' };
    await doer?.check(doerCtx([changed]), workspace);
    expect(deliveredClaimVerdicts(doerStore.read(), [changed])[0]?.challenge).toBeUndefined();
  });
});
