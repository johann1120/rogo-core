// verified-review-cycle 11.3 — developer and code review.
//
//   behaviour kinds   `can_throw`, `reachable`, `failure`, `retention` in the shared claim schema:
//                     each kind's expected shape parses and a wrong one does not; the deterministic
//                     check settles only what is mechanical (shape, the subject there, its symbol in
//                     it) and leaves the rest to reading; the verifier asks an open question that
//                     never gives the claimed answer away, compares its answer by kind, and holds a
//                     behaviour answer to its certificate
//   finding claims    a code reviewer's finding states a claim about the code: owed on a blocking
//                     correctness finding established by reading; the same verifier checks it at
//                     the reviewer's turn end and tells it a refutation; a submit keeping a blocking
//                     finding on that refuted claim is refused, and a claim changed since, or given
//                     counter-evidence, is not; a confirmed claim keeps the finding blocking
//   code rounds       checkpoint progression (Phase 5) on the developer → code review gate: a
//                     developer delivery is a checkpoint of one part per reported file, round N+1
//                     is diffed against N part by part, and the code reviewer answers its last
//                     verdict's findings (closed rows), targets a reported file, and records no
//                     escapes (a new finding there keeps its blocking force, 11.2)
//   design tests      the specs the detailed design's verification names are checked for existence
//                     at code review (design-levels-adoption 6.2: read off `verification.specs`,
//                     no longer off table cells; 7.2: by the central check `code.requirement-specs`):
//                     an approval at the plan's last phase is refused while one is missing; an
//                     earlier phase's is not

import type { Claim, CodeReviewPayload } from '@rogo/api-schemas';
import { claimSchema, findingClaimOwed } from '@rogo/api-schemas';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CodeReviewGateContext } from '../../../src/change-requests/core/activities/code-review/gate.js';
import { codeReviewGateFindings } from '../../../src/change-requests/core/activities/code-review/gate.js';
import { codeReviewProtocol } from '../../../src/change-requests/core/activities/code-review/review-protocol.js';
import { developerProtocol } from '../../../src/change-requests/core/activities/developer/review-protocol.js';
import { verificationLinksOf } from '../../../src/change-requests/core/activities/requirement-spec-links.js';
import { checkOf } from '../../../src/change-requests/core/levels/checks.js';
import { statedClaimsOf } from '../../../src/change-requests/core/review-protocol/adapter.js';
import {
  checkpointDiff,
  checkpointOf,
} from '../../../src/change-requests/core/review-protocol/checkpoint.js';
import { missingSpecsIn } from '../../../src/change-requests/core/structured-contract/checks/requirement-specs.js';
import { claimsToCheckOf } from '../../../src/change-requests/core/structured-contract/claim-rule.js';
import {
  claimVerifierCheckOf,
  verifiesClaimsOf,
} from '../../../src/change-requests/core/structured-contract/completion/claim-verifier-check.js';
import type {
  CompletionContext,
  CompletionWorkspace,
} from '../../../src/change-requests/core/structured-contract/completion/completion-check.js';
import {
  findingClaimFindings,
  findingClaimGateFindings,
  withFindingClaimVerdicts,
} from '../../../src/change-requests/core/structured-contract/finding-claim-rule.js';
import { createValidationRecordStore } from '../../../src/change-requests/core/structured-contract/validation-record.js';
import {
  certificateGap,
  questionOf,
  verdictOf,
  verificationsOf,
} from '../../../src/models/infrastructure/agents/subscriptions/claim-verifier-prompt.js';
import { defaultHeadlessRunCaps } from '../../../src/platform/core/domain/settings/headless-limits.js';
import {
  type ClaimInputs,
  checkClaim,
} from '../../../src/shared/core/domain/citation/claim-checks.js';

// The admission the code under test reads: the real list, unless a spec stands one in.
const admit = vi.hoisted(() => ({ fn: null as ((kind: string) => boolean) | null }));
vi.mock(
  '../../../src/change-requests/core/structured-contract/completion/claim-reading-admission.js',
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import('../../../src/change-requests/core/structured-contract/completion/claim-reading-admission.js')
      >();
    return {
      ...actual,
      readingAdmitted: (kind: string) =>
        admit.fn === null ? actual.readingAdmitted(kind) : admit.fn(kind),
    };
  },
);

afterEach(() => {
  admit.fn = null;
});

const SUBJECT = 'src/sessions/bridge.ts';
const SOURCE = [
  'export class Bridge {',
  '  private readonly turns = new Map<string, number>();',
  '  async recordOwnerTurn(id: string, body: string) {',
  '    const event = await this.record(id, body);',
  '    this.turns.set(id, event);',
  '  }',
  '}',
  '',
].join('\n');

const CAN_THROW: Claim = {
  id: 'k1',
  kind: 'can_throw',
  statement: 'recordOwnerTurn lets a failed append escape to its caller.',
  subject: { path: SUBJECT, symbol: 'recordOwnerTurn' },
  locators: [],
  expected: true,
};
const FAILURE: Claim = {
  id: 'k2',
  kind: 'failure',
  statement: 'A failed append in recordOwnerTurn propagates.',
  subject: { path: SUBJECT, symbol: 'this.record(id, body)' },
  locators: [],
  expected: { outcome: 'propagates', within: 'recordOwnerTurn' },
};
const RETENTION: Claim = {
  id: 'k3',
  kind: 'retention',
  statement: 'The turn cursor is kept after the session closes.',
  subject: { path: SUBJECT, symbol: 'turns' },
  locators: [],
  expected: { retained: true, after: 'the session closes' },
};
const REACHABLE: Claim = {
  id: 'k4',
  kind: 'reachable',
  statement: 'recordOwnerTurn is never run.',
  subject: { path: SUBJECT, symbol: 'recordOwnerTurn' },
  locators: [],
  expected: { reachable: false },
};

function read(content: string | null): ClaimInputs {
  return {
    files: new Map([
      [SUBJECT, content === null ? { read: 'absent' as const } : { read: 'ok' as const, content }],
    ]),
  };
}

// ── the kinds ────────────────────────────────────────────────────────────────

describe('behaviour claim kinds in the shared claim schema', () => {
  it('each kind parses in its expected shape, and a wrong shape is refused', () => {
    for (const claim of [CAN_THROW, FAILURE, RETENTION, REACHABLE]) {
      expect(claimSchema.safeParse(claim).success).toBe(true);
    }
    expect(claimSchema.safeParse({ ...CAN_THROW, expected: 'yes' }).success).toBe(false);
    expect(claimSchema.safeParse({ ...FAILURE, expected: { outcome: 'logged' } }).success).toBe(
      false,
    );
    expect(claimSchema.safeParse({ ...RETENTION, expected: { retained: true } }).success).toBe(
      false,
    );
    expect(
      claimSchema.safeParse({ ...REACHABLE, expected: { reachable: false, from: 'main' } }).success,
    ).toBe(true);
  });

  it('the deterministic check settles only the mechanical part and leaves the rest to reading', () => {
    for (const claim of [CAN_THROW, FAILURE, RETENTION, REACHABLE]) {
      const check = checkClaim(claim, read(SOURCE));
      expect(check).toMatchObject({ outcome: 'undeterminable', why: 'needs_reading' });
    }
    // Nothing at the path: refuted.
    expect(checkClaim(CAN_THROW, read(null))).toMatchObject({ outcome: 'refuted' });
    // The symbol does not occur in the subject: the claim names the wrong file — restate it.
    expect(
      checkClaim({ ...CAN_THROW, subject: { path: SUBJECT, symbol: 'persistTurn' } }, read(SOURCE)),
    ).toMatchObject({ outcome: 'undeterminable', why: 'malformed' });
    // A call's arguments are not what it names; a phrase names no one identifier and is not held to it.
    expect(
      checkClaim(
        { ...FAILURE, subject: { path: SUBJECT, symbol: 'the append call' } },
        read(SOURCE),
      ),
    ).toMatchObject({ why: 'needs_reading' });
    // No symbol, or an expected of another kind's shape: malformed.
    expect(checkClaim({ ...CAN_THROW, subject: { path: SUBJECT } }, read(SOURCE))).toMatchObject({
      why: 'malformed',
    });
    expect(checkClaim({ ...RETENTION, expected: true }, read(SOURCE))).toMatchObject({
      why: 'malformed',
    });
  });
});

// ── the verifier ─────────────────────────────────────────────────────────────

// A claim as the verifier is asked it: never its statement or locators.
function item(claim: Claim) {
  return { claimId: claim.id, kind: claim.kind, subject: claim.subject, expected: claim.expected };
}

describe('the verifier on behaviour claims', () => {
  it('asks an open question: never the claimed answer', () => {
    expect(questionOf(item(CAN_THROW))).toContain('recordOwnerTurn');
    expect(questionOf(item({ ...CAN_THROW, expected: false }))).toBe(questionOf(item(CAN_THROW)));
    // Every outcome is offered; the claimed one is not singled out.
    const asked = questionOf(item(FAILURE));
    expect(
      questionOf(item({ ...FAILURE, expected: { outcome: 'retried', within: 'recordOwnerTurn' } })),
    ).toBe(asked);
    expect(asked).toContain('inside `recordOwnerTurn`');
    expect(
      questionOf(
        item({ ...RETENTION, expected: { retained: false, after: 'the session closes' } }),
      ),
    ).toBe(questionOf(item(RETENTION)));
    expect(questionOf(item({ ...REACHABLE, expected: { reachable: true } }))).toBe(
      questionOf(item(REACHABLE)),
    );
    expect(
      questionOf(
        item({ ...REACHABLE, expected: { reachable: false, from: 'handleClientMessage' } }),
      ),
    ).toContain('when `handleClientMessage` runs');
  });

  it('compares the answer by kind', () => {
    expect(verdictOf('can_throw', true, true)).toBe('holds');
    expect(verdictOf('can_throw', true, false)).toBe('refuted');
    expect(verdictOf('reachable', { reachable: false }, false)).toBe('holds');
    expect(verdictOf('reachable', { reachable: false }, true)).toBe('refuted');
    expect(verdictOf('failure', { outcome: 'propagates' }, '"propagates"')).toBe('holds');
    expect(verdictOf('failure', { outcome: 'propagates' }, 'caught_logged')).toBe('refuted');
    expect(verdictOf('failure', { outcome: 'propagates' }, 'it is logged')).toBe('undeterminable');
    expect(verdictOf('retention', { retained: true, after: 'x' }, false)).toBe('refuted');
    expect(verdictOf('retention', { retained: true, after: 'x' }, 'kept')).toBe('undeterminable');
  });

  it('holds a behaviour answer to its certificate', () => {
    // A positive answer rests on a traced step; a negative one on what was checked.
    expect(certificateGap('can_throw', true, 0, 3)).toMatch(/no certificate/);
    expect(certificateGap('can_throw', true, 1, 0)).toBeNull();
    expect(certificateGap('can_throw', false, 0, 0)).toMatch(/no certificate/);
    expect(certificateGap('can_throw', false, 0, 1)).toBeNull();
    expect(certificateGap('retention', false, 0, 2)).toMatch(/no certificate/);
    expect(certificateGap('failure', 'propagates', 0, 2)).toMatch(/no certificate/);
    // The design kinds ask none.
    expect(certificateGap('order', 'a', 0, 0)).toBeNull();
    const [bare] = verificationsOf([item(CAN_THROW)], {
      answers: [{ claimId: 'k1', premises: [], steps: [], filesRead: [], answer: true }],
    });
    expect(bare).toMatchObject({ verdict: 'undeterminable' });
    expect(bare?.cannotTell).toMatch(/no certificate/);
    const [traced] = verificationsOf([item(CAN_THROW)], {
      answers: [
        {
          claimId: 'k1',
          premises: [],
          steps: [{ locator: `${SUBJECT}:4`, shows: 'awaits this.record with no try' }],
          filesRead: [SUBJECT],
          answer: true,
        },
      ],
    });
    expect(traced).toMatchObject({ verdict: 'holds' });
  });
});

// ── a code reviewer's finding claims ─────────────────────────────────────────

function finding(over: Partial<CodeReviewPayload['findings'][number]> = {}) {
  return {
    id: 'f1',
    file: SUBJECT,
    line: 4,
    quote: 'const event = await this.record(id, body);',
    finding: ['A failed append escapes recordOwnerTurn.'],
    category: 'correctness' as const,
    severity: 'blocking' as const,
    verification: 'static_confirmed' as const,
    obligationId: 'check.side-effects#3',
    toHold: 'Catch and log the failed append.',
    ...over,
  };
}

function review(findings: CodeReviewPayload['findings']): CodeReviewPayload {
  return {
    verdict: 'revise',
    findings,
    suppressedNitCount: 0,
    summary: ['Revise.'],
    documentConformance: [],
    upstreamConformance: [],
  };
}

describe('a code reviewer’s finding states a claim', () => {
  it('owed on a blocking correctness finding established by reading, and nowhere else', () => {
    expect(findingClaimOwed(finding())).toBe(true);
    expect(findingClaimOwed(finding({ verification: 'reproduced' }))).toBe(false);
    expect(findingClaimOwed(finding({ category: 'tests' }))).toBe(false);
    expect(findingClaimOwed(finding({ severity: 'major' }))).toBe(false);
  });

  it('the code review states its findings’ claims for the one verifier', () => {
    const payload = review([
      finding({ claim: FAILURE }),
      finding({ id: 'f2', severity: 'major', outOfScope: true }),
    ]);
    expect(codeReviewProtocol.findingClaimsOf?.(payload)).toEqual([
      { findingId: 'f1', blocking: true, claim: FAILURE, owed: true },
      { findingId: 'f2', blocking: false, claim: null, owed: false },
    ]);
    expect(statedClaimsOf(codeReviewProtocol, payload)).toEqual([FAILURE]);
    expect(claimsToCheckOf({ reviewProtocol: codeReviewProtocol }, payload)).toEqual([FAILURE]);
    expect(verifiesClaimsOf({ reviewProtocol: codeReviewProtocol })).toBe(true);
  });

  it('refuses a finding owing a claim without one, and claim ids used twice', () => {
    const refs = codeReviewProtocol.findingClaimsOf?.(
      review([
        finding(),
        finding({ id: 'f2', claim: CAN_THROW }),
        finding({ id: 'f3', claim: CAN_THROW }),
      ]),
    );
    const codes = findingClaimFindings(refs ?? [], new Map()).map((one) => one.code);
    expect(codes).toEqual(['finding_claim_missing', 'finding_claim_id_repeated']);
  });
});

// The reviewer's turn end, as the claim verifier check runs it, with a verifier that answers each
// item as `answer` says.
function reviewerWorkspace(
  answer: (claimId: string) => { verdict: 'holds' | 'refuted' | 'undeterminable'; answer: string },
): { workspace: CompletionWorkspace; asked: string[][] } {
  const asked: string[][] = [];
  return {
    asked,
    workspace: {
      verification: () => Promise.reject(new Error('not used')),
      readFiles: (paths) =>
        Promise.resolve(
          paths.map((one) =>
            one === SUBJECT
              ? { path: one, content: SOURCE }
              : { path: one, content: null, notChecked: 'absent' as const },
          ),
        ),
      verifyClaims: (request) => {
        asked.push(request.items.map((one) => one.claimId));
        return Promise.resolve({
          ok: true,
          verifier: { agent: 'a', model: 'm', promptVersion: 'claim-verifier@4' },
          verifications: request.items.map((one) => ({
            claimId: one.claimId,
            ...answer(one.claimId),
            premises: [],
            evidence: [{ path: SUBJECT, line: 4, found: 'awaited inside a try' }],
            filesRead: [SUBJECT],
          })),
        });
      },
    },
  };
}

function reviewerTurn(payload: CodeReviewPayload): CompletionContext {
  return {
    trigger: 'end_turn',
    activityType: 'code_review_l3',
    submitTool: 'submit_code_review',
    submitted: payload,
    rejections: [],
    submits: { attempts: 1, rejected: 0 },
    finalText: '',
    gateContext: {},
    followUpsSent: [],
    run: { stepParameters: {}, priorOutputs: {} },
    limits: defaultHeadlessRunCaps(),
  };
}

const REVIEWER = { activityType: 'code_review_l3', reviewProtocol: codeReviewProtocol } as never;

describe('the one verifier checks a finding’s claim before the developer sees it', () => {
  it('a refutation is told, and a resubmit keeping the blocking finding on it is refused', async () => {
    admit.fn = (kind) => kind === 'failure';
    const store = createValidationRecordStore({ activityRecordId: 'ar-cr', state: {} });
    const check = claimVerifierCheckOf(REVIEWER, { validation: store, canAskPerson: true });
    const { workspace, asked } = reviewerWorkspace(() => ({
      verdict: 'refuted',
      answer: 'caught_logged',
    }));
    const payload = review([finding({ claim: FAILURE })]);
    const told = await check?.check(reviewerTurn(payload), workspace);
    expect(asked).toEqual([['k2']]);
    expect(told?.message).toMatch(/your finding states a claim/);
    expect(told?.message).toMatch(/`k2` \(failure\)/);
    // Never the person's to settle: a reviewer changes or drops the finding.
    expect(told?.message).not.toMatch(/ask_person/);

    const ctx = withFindingClaimVerdicts(codeReviewProtocol as never, {}, store.read());
    expect(
      findingClaimGateFindings({ reviewProtocol: codeReviewProtocol }, payload, ctx as never).map(
        (one) => one.code,
      ),
    ).toEqual(['finding_claim_refuted']);
    // The claim changed: the verifier reads it again at the turn end — not refused here.
    const changed = review([
      finding({
        claim: { ...FAILURE, expected: { outcome: 'caught_logged', within: 'recordOwnerTurn' } },
      }),
    ]);
    expect(
      findingClaimGateFindings({ reviewProtocol: codeReviewProtocol }, changed, ctx as never),
    ).toEqual([]);
    // Counter-evidence it has not read: not refused either.
    const countered = review([
      finding({ claim: { ...FAILURE, counterEvidence: [`${SUBJECT}:4`] } }),
    ]);
    expect(
      findingClaimGateFindings({ reviewProtocol: codeReviewProtocol }, countered, ctx as never),
    ).toEqual([]);
    // The finding no longer blocks: nothing refused.
    const lowered = review([finding({ claim: FAILURE, severity: 'major', outOfScope: true })]);
    expect(
      findingClaimGateFindings({ reviewProtocol: codeReviewProtocol }, lowered, ctx as never),
    ).toEqual([]);
  });

  it('a confirmed claim keeps the finding blocking; an unadmitted kind leaves it on the reviewer’s grade', async () => {
    admit.fn = (kind) => kind === 'failure';
    const store = createValidationRecordStore({ activityRecordId: 'ar-cr', state: {} });
    const check = claimVerifierCheckOf(REVIEWER, { validation: store });
    const { workspace } = reviewerWorkspace(() => ({ verdict: 'holds', answer: 'propagates' }));
    const payload = review([finding({ claim: FAILURE }), finding({ id: 'f2', claim: RETENTION })]);
    expect(await check?.check(reviewerTurn(payload), workspace)).toBeNull();
    expect((store.read().claimVerdicts ?? []).map((v) => [v.claimId, v.method, v.verdict])).toEqual(
      [
        ['k3', 'deterministic', 'undeterminable'],
        ['k2', 'reading', 'holds'],
      ],
    );
    const ctx = withFindingClaimVerdicts(codeReviewProtocol as never, {}, store.read());
    expect(
      findingClaimGateFindings({ reviewProtocol: codeReviewProtocol }, payload, ctx as never),
    ).toEqual([]);
  });
});

// ── the design's named specs ─────────────────────────────────────────────────

// A delivered detailed design's verification: each spec under the requirement it shows.
function designPayload(specs: string[]): Record<string, unknown> {
  return {
    verification: specs.map((spec, i) => ({
      requirementId: `R${String(i + 1)}`,
      method: 'test',
      shape: 'example',
      strategy: 'The spec shows it.',
      specs: [spec],
      cases: [`shows R${String(i + 1)} holds`],
    })),
  };
}

// The central check's result on a design's specs, as the code review's gate context holds it.
function designTestsOf(
  payload: unknown,
  pathExists: ((path: string) => boolean) | null,
  lastPhase: boolean | null,
): CodeReviewGateContext['requirementSpecs'] {
  // The detailed design's verification source (5.1): its links, named by its level.
  const links = verificationLinksOf(payload);
  const delivery = links.length === 0 ? null : { source: 'detailed_design', links };
  if (delivery === null || pathExists === null) return null;
  return checkOf('code.requirement-specs').run(delivery, {
    lastPhase,
    pathExists,
    manifest: new Set(),
  });
}

const HAVE = 'apps/api/test/unit/a.spec.ts';
const LACK = 'apps/api/test/unit/b.spec.ts';

function gateCtx(
  requirementSpecs: CodeReviewGateContext['requirementSpecs'],
): CodeReviewGateContext {
  return {
    cycle: 1,
    assuranceLevel: 3,
    pathExists: () => true,
    documents: { profile: null, pathExists: () => true, acceptedDecisionIds: [] },
    attestation: { producers: [] } as never,
    requirementSpecs,
  };
}

// The worktree as the review sees it: the one spec it has.
function exists(path: string): boolean {
  return path === HAVE;
}

describe('the detailed design’s named specs are checked for existence at code review', () => {
  it('reads each named spec and which the worktree lacks', () => {
    const tests = designTestsOf(designPayload([HAVE, LACK]), exists, true);
    expect(tests?.items.map((item) => [item.id, item.outcome])).toEqual([
      ['R1', 'not_checked'],
      ['R2', 'flagged'],
    ]);
    expect(missingSpecsIn(tests?.findings ?? [])).toEqual([{ requirementId: 'R2', path: LACK }]);
    // Nothing can be told: no snapshot, no phase position, no detailed design naming a spec.
    expect(designTestsOf(designPayload([LACK]), null, true)).toBeNull();
    expect(designTestsOf(designPayload([LACK]), exists, null)?.findings).toEqual([]);
    expect(designTestsOf(null, exists, true)).toBeNull();
    expect(designTestsOf({ verification: [] }, exists, true)).toBeNull();
  });

  it('an approval at the last phase is refused while one is missing; an earlier phase’s is not', () => {
    const approve: CodeReviewPayload = { ...review([]), verdict: 'approve' };
    const last = designTestsOf(designPayload([HAVE, LACK]), exists, true);
    const refused = codeReviewGateFindings(approve, gateCtx(last));
    expect(refused.map((one) => one.code)).toEqual(['design_test_missing']);
    expect(refused[0]?.reason).toContain(LACK);
    expect(refused[0]?.reason).toContain('`R2`');
    const earlier = designTestsOf(designPayload([HAVE, LACK]), exists, false);
    expect(codeReviewGateFindings(approve, gateCtx(earlier))).toEqual([]);
    const allThere = designTestsOf(designPayload([HAVE]), exists, true);
    expect(codeReviewGateFindings(approve, gateCtx(allThere))).toEqual([]);
  });
  it('does not re-refuse a named check the person waived on the saved developer delivery', () => {
    const last = designTestsOf(designPayload([HAVE, LACK]), exists, true);
    if (last == null) throw new Error('No saved check fixture');
    const waived = {
      ...last,
      waiver: {
        id: 'w',
        checkId: last.checkId,
        evidenceId: 'e',
        by: 'Ada',
        reason: 'Accept this exact result.',
        grantedAt: '2026-11-11T12:00:00.000Z',
        consumedAt: '2026-11-11T12:00:01.000Z',
      },
    };
    expect(codeReviewGateFindings({ ...review([]), verdict: 'approve' }, gateCtx(waived))).toEqual(
      [],
    );
  });

  it('a spec is named once per requirement, its path normalised; a malformed entry names none', () => {
    expect(
      verificationLinksOf({
        verification: [
          { requirementId: 'R1', specs: [`./${HAVE}`, HAVE, ''] },
          { requirementId: 'D1', specs: [HAVE] },
          { specs: [LACK] },
          'not an entry',
        ],
      }),
    ).toEqual([
      { requirementId: 'R1', specs: [HAVE] },
      { requirementId: 'D1', specs: [HAVE] },
    ]);
  });
});

// ── checkpoint progression on code rounds ────────────────────────────────────

function developerDelivery(id: string, changes: { filePath: string; summary: string }[]) {
  return {
    record: { id, activityType: 'developer', outputData: { contractId: 'developer@1' } },
    contract: { readPayload: (raw: unknown) => raw, reviewProtocol: developerProtocol },
    payload: {
      fileChanges: changes.map((change) => ({ ...change, changeType: 'modify' })),
    },
    entry: { side: 'doer', author: { activityType: 'developer', memberKey: null } },
  } as never;
}

describe('checkpoint progression on code rounds (Phase 5 at the code gate)', () => {
  it('a developer delivery is a checkpoint of its reported files; round 2 is diffed part by part', () => {
    const one = checkpointOf(
      developerDelivery('dev-1', [
        { filePath: 'src/a.ts', summary: 'Adds the retry.' },
        { filePath: 'src/b.ts', summary: 'Logs the failure.' },
      ]),
      { round: 1 },
    );
    const two = checkpointOf(
      developerDelivery('dev-2', [
        { filePath: 'src/a.ts', summary: 'Adds the retry, bounded.' },
        { filePath: 'src/b.ts', summary: 'Logs the failure.' },
      ]),
      { round: 2 },
    );
    expect(one.parts.map((part) => part.part)).toEqual(['src/a.ts', 'src/b.ts']);
    const diff = checkpointDiff(one, two);
    expect(diff.changed.map((change) => change.part)).toEqual(['src/a.ts']);
    expect(diff.unchanged).toEqual(['src/b.ts']);
  });

  it('the code reviewer answers its findings, targets a reported file, and records no escapes', () => {
    expect('closedRowsOf' in codeReviewProtocol).toBe(true);
    expect(codeReviewProtocol.findingTargets).toBe(true);
    expect(codeReviewProtocol.recordsEscapes).toBeUndefined();
    expect('findingClaimsOf' in codeReviewProtocol).toBe(true);
  });
});
