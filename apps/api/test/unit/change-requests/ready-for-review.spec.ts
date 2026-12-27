// The "ready for review?" turn (design-review-convergence 8.8): a completion check every doer and
// every reviewer contract takes by its capabilities, asked once after the first accepted submit,
// built from what comes next. Run against the REGISTERED contracts — their own adapters read the
// payloads — so a contract that gains or loses a capability shows here.

import type { Obligation, ObligationLevel } from '@rogo/api-schemas';
import { READY_CHECK_MAX_ITEMS, readyCheckShape } from '@rogo/api-schemas';
import { beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import { NO_SUBMITS } from '../../../src/change-requests/core/domain/submit-evidence.js';
import { statesClaims } from '../../../src/change-requests/core/structured-contract/completion/claim-verifier-check.js';
import { stepQuestionsOpen } from '../../../src/change-requests/core/structured-contract/completion/ready-for-review.js';
import { SELF_REVIEW_CHECK_ID } from '../../../src/change-requests/core/structured-contract/completion/self-review.js';
import {
  activityCompletionChecks,
  activityIoCompletionChecks,
  type CompletionContext,
  CompletionVerifier,
  listStructuredContracts,
  namedSymbolsIn,
  READY_FOR_REVIEW_CHECK_ID,
  readyForReviewCheckOf,
  readyForReviewSide,
  resetStructuredContracts,
  type StructuredContract,
  SubmitCalledCheck,
} from '../../../src/change-requests/core/structured-contract/index.js';
import {
  deliveredValidation,
  emptyValidationRecord,
  withReadyQuestions,
} from '../../../src/change-requests/core/structured-contract/validation-record.js';
import { gateDefinitionFixture } from '../../_helpers/gate-definition-fixture.js';
import {
  detailGateContext,
  recorded,
  storedDetail,
} from '../../fixtures/behaviour-baseline/cr-14.js';

let contracts: StructuredContract[];

const byName = (a: string, b: string): number => a.localeCompare(b);

beforeEach(() => {
  resetStructuredContracts();
  registerActivityContracts();
  contracts = listStructuredContracts();
});

function contractFor(activityType: string): StructuredContract {
  const found = contracts.find(
    (contract) =>
      contract.activityType === activityType ||
      contract.alsoServes?.includes(activityType) === true,
  );
  if (found === undefined) throw new Error(`no contract serves ${activityType}`);
  if (found.readyForReview !== false) return found;
  const asked = { ...found };
  delete asked.readyForReview;
  delete asked.selfReview;
  return asked;
}

function registered(activityType: string): StructuredContract {
  const found = contracts.find((contract) => contract.activityType === activityType);
  if (found === undefined) throw new Error(`no contract serves ${activityType}`);
  return found;
}

const SUBMIT = 'mcp__rogo__submit';
// What the draft holds before any accepted submit.
const NOT_SUBMITTED: unknown = void 0;

function ctx(
  activityType: string,
  submitted: unknown,
  over: Partial<CompletionContext> = {},
): CompletionContext {
  return {
    trigger: 'end_turn',
    activityType,
    submitTool: SUBMIT,
    submitted,
    rejections: [],
    submits: { attempts: 1, rejected: 0 },
    finalText: 'Submitted.',
    gateContext: {},
    followUpsSent: [],
    run: { stepParameters: { assuranceLevel: 2 }, priorOutputs: {} },
    ...over,
  };
}

function protocolContext(memberKey: string | null = null) {
  return {
    reviewProtocol: {
      submittedBy: 'agent',
      run: { activityType: 'x', memberKey },
      round: 2,
    },
  };
}

// A doer's payload as every doer contract carries the protocol: its conformance rows, its weakest
// points — and, for a design, a citation that names a symbol. Its `replies` to the retired review
// threads (obligation-list-review-and-scoped-revision 5.4) are a past payload's: asked about by
// nothing.
const DOER_PAYLOAD = {
  documentConformance: [
    {
      documentId: 'checklists.side-effects',
      status: 'holds',
      items: [
        { n: 1, status: 'holds', locator: 'src/retry.ts:14' },
        { n: 2, status: 'not_applicable', reason: 'no write path' },
      ],
    },
    { documentId: 'rules.no-secrets', status: 'waived', decisionId: 'DD-7' },
  ],
  replies: [
    { threadId: 'T1', kind: 'fixed', anchor: 'design#approach' },
    { threadId: 'T2', kind: 'disagree', reason: 'the cap is in the runner' },
  ],
  weakestPoints: [{ text: 'The retry ceiling is untested' }],
  components: [
    {
      citations: [
        { path: 'src/runner.ts', line: 12, symbol: 'MAX_RETRIES', justification: 'caps it' },
        { path: 'src/new.ts', symbol: 'RetryBudget', proposed: true, justification: 'new' },
      ],
    },
  ],
};

// What the turn no longer asks (verified-review-cycle 4.4): whether what the work cites is TRUE —
// what a line, a test, a claim or a symbol does or shows, whether a decision is accepted, whether
// a reason will be accepted, whether the rest of an edited part still stands — and, of a reviewer
// that can challenge a claim, whether its evidence is real or the finding in scope.
const TRUTH_QUESTION =
  /What does that|Quote that line|Does it occur there|doing what you claim|exist there already|What did you check|holds up under review|Is that decision accepted|does it cover this change|reviewer will accept|bears it out|still stand|Is the evidence real|the obligation it breaks|inside this change, not a follow-up|is it, and so never blocking/u;

describe('which contracts take the turn — by capability, never by activity type', () => {
  it('every doer and every reviewer contract takes it; the triages and the refuter do not', () => {
    const sides = Object.fromEntries(
      contracts.map((contract) => [contract.id, readyForReviewSide(contract)]),
    );
    const doers = Object.entries(sides).filter(([, side]) => side === 'doer');
    const reviewers = Object.entries(sides).filter(([, side]) => side === 'reviewer');
    expect(doers.map(([id]) => id).toSorted(byName)).toStrictEqual(
      ['solution_architect', 'detailed_design', 'release_planner']
        .map((t) => contractFor(t).id)
        .toSorted(byName),
    );
    expect(reviewers.map(([id]) => id).toSorted(byName)).toStrictEqual(
      [
        'design_review_l2',
        'detailed_design_review_l2',
        'plan_review_l2',
        'code_review_l2',
        'cr_reviewer',
      ]
        .map((t) => contractFor(t).id)
        .toSorted(byName),
    );
    for (const contract of contracts) {
      const capable =
        contract.answersObligations !== undefined ||
        contract.attestsObligations !== undefined ||
        contract.reviewProtocol !== undefined;
      expect(readyForReviewCheckOf(contract) !== null, contract.id).toBe(
        capable && contract.readyForReview !== false,
      );
    }
  });

  it('`readyForReview: false` turns it off', () => {
    const contract = { ...contractFor('developer'), readyForReview: false as const };
    expect(readyForReviewSide(contract)).toBeNull();
    expect(readyForReviewCheckOf(contract)).toBeNull();
    expect(activityCompletionChecks(contract)).toStrictEqual(contract.completionChecks ?? []);
  });

  it('the developer takes its own self-review in place of the turn', () => {
    const contract = registered('developer');
    expect(readyForReviewSide(contract)).toBeNull();
    expect(activityCompletionChecks(contract).map((check) => check.id)).toStrictEqual([
      ...(contract.completionChecks ?? []).map((check) => check.id),
      SELF_REVIEW_CHECK_ID,
    ]);
    const selfReviewing = contracts.filter((candidate) => candidate.selfReview !== undefined);
    expect(selfReviewing.map((candidate) => candidate.activityType)).toStrictEqual(['developer']);
  });

  it('comes after the contract’s own completion checks', () => {
    const contract = {
      ...contractFor('developer'),
      completionChecks: [{ id: 'own', check: () => null }],
    };
    expect(activityCompletionChecks(contract).map((check) => check.id)).toStrictEqual([
      'own',
      READY_FOR_REVIEW_CHECK_ID,
    ]);
  });
});

describe('a doer: what goes to review next, one question per claim', () => {
  it('names the reviewers in its exact recorded gate, for an opening run and a revise', async () => {
    const definition = await gateDefinitionFixture();
    const opening = definition.cr.steps.find((step) => step.id === 'default-cr-2');
    const gate = definition.cr.steps.find((step) => step.id === 'default-cr-3');
    if (opening === undefined || gate?.kind !== 'gate_cycle') throw new Error('missing design');
    opening.id = 'recorded-design';
    gate.id = 'recorded-review';
    gate.config.validatorsByLevel = {
      1: ['design_review_ops'],
      2: ['design_review_ops', 'design_review_security'],
      3: ['design_review_security'],
    };
    const check = readyForReviewCheckOf(contractFor('solution_architect'));
    for (const stepKey of [
      'recorded-design--solution_architect/cycle-1',
      'recorded-review--solution_architect/cycle-2',
    ]) {
      const run = { definition, stepKey, stepParameters: { assuranceLevel: 2 }, priorOutputs: {} };
      const message = check?.check(ctx('solution_architect', DOER_PAYLOAD, { run }))?.message ?? '';
      expect(message).toContain('`design_review_ops`');
      expect(message).toContain('`design_review_security`');
      expect(message).not.toContain('`design_review_l2`');
      const unavailable =
        check?.check(ctx('solution_architect', DOER_PAYLOAD, { run: { ...run, definition: null } }))
          ?.message ?? '';
      expect(unavailable).not.toContain('`design_review_l2`');
      expect(unavailable).not.toContain('`design_review_ops`');
    }
  });

  it.each([
    // One reviewer per level in the design gate (obligation-list-review-and-scoped-revision 1.4).
    ['solution_architect', '`design_review_l2`'],
    ['release_planner', '`plan_review_l2`'],
    ['developer', '`code_review_l2` (after `local_verification`'],
  ])('%s names its reviewers and the items it answered — never a thread', (type, who) => {
    const check = readyForReviewCheckOf(contractFor(type));
    const finding = check?.check(ctx(type, DOER_PAYLOAD, { gateContext: protocolContext() }));
    const message = finding?.message ?? '';
    expect(finding?.checkId).toBe(READY_FOR_REVIEW_CHECK_ID);
    expect(message).toContain(`This goes to review next: ${who}`);
    expect(message).toContain(
      'will check items `checklists.side-effects#1`, `checklists.side-effects#2` and `rules.no-secrets`.',
    );
    expect(message).toContain(
      'Are you ready to be reviewed on this? For each item, show where your work answers it — quote the sentence that states it — or fix it now. This asks where your work says it, not whether the code does: that is checked apart.',
    );
    // One concrete question per item — never a bare "double-check". No ledger was delivered
    // (an empty gate context): the answer is asked about its citation, as before the ledger —
    // where the work relies on it, never what the line shows (verified-review-cycle 4.4).
    expect(message).toContain(
      '- `checklists.side-effects#1`: you answered holds, citing `src/retry.ts:14`. Which section of your work relies on it? Quote the sentence.',
    );
    expect(message).toContain(
      '- `checklists.side-effects#2`: you answered not_applicable ("no write path").',
    );
    expect(message).toContain('- `rules.no-secrets`: you waived it under `DD-7`.');
    expect(message).not.toMatch(/`T1`|`T2`|thread|you replied/u);
    // A symbol cited as existing is asked nothing (4.4): that it occurs at its path is the
    // gate's, what it does the reviewer's. One the work introduces is asked where it is created.
    expect(message).not.toContain('`MAX_RETRIES`:');
    expect(message).toContain(
      '- `RetryBudget`: you introduce it in `src/new.ts`. Does the work say where it is created?',
    );
    expect(message).toContain(
      '- `weakest-1`: your weakest point "The retry ceiling is untested". Which section of your work answers it? Quote the sentence, or fix it now.',
    );
    expect(message).not.toMatch(TRUTH_QUESTION);
    expect(message).toContain('add `readyCheck`');
    expect(message).toContain('That submission replaces the accepted one.');
    // model-step-tools 3.4: or the answers alone, bound to the accepted payload by its digest.
    expect(message).toMatch(
      /call `answer_ready_check` instead, with only `readyCheck` and `acceptedDigest: "[0-9a-f]+"`/u,
    );
    expect(message).not.toMatch(/double-check/i);
  });

  it('names the gate when it was told no level and nothing upstream hoisted one', () => {
    const check = readyForReviewCheckOf(contractFor('release_planner'));
    const message =
      check?.check(
        ctx('release_planner', DOER_PAYLOAD, { run: { stepParameters: {}, priorOutputs: {} } }),
      )?.message ?? '';
    expect(message).toContain(
      "This goes to review next: the reviewers of the Plan review gate at this change's assurance level will check",
    );
  });

  it('reads the level the prior outputs hoisted when it was told none', () => {
    const check = readyForReviewCheckOf(contractFor('release_planner'));
    const message =
      check?.check(
        ctx('release_planner', DOER_PAYLOAD, {
          run: { stepParameters: {}, priorOutputs: { design_triage: { assuranceLevel: 3 } } },
        }),
      )?.message ?? '';
    expect(message).toContain('This goes to review next: `plan_review_l3` will check');
  });

  it('asks nothing of a payload that claims nothing', () => {
    const check = readyForReviewCheckOf(contractFor('developer'));
    expect(check?.check(ctx('developer', { documentConformance: [] }))).toBeNull();
  });

  it('collects every citation that names a symbol, once', () => {
    expect(namedSymbolsIn(DOER_PAYLOAD).map((named) => named.symbol)).toStrictEqual([
      'MAX_RETRIES',
      'RetryBudget',
    ]);
  });
});

// ── a doer with a ledger: asked about the obligation, not the citation (in-session-doer-validation
// Phase 4) ──────────────────────────────────────────────────────────────────

function obligation(
  id: string,
  level: ObligationLevel,
  text: string,
  evidence: Obligation['evidence'] = 'cite_file',
): Obligation {
  const hash = id.lastIndexOf('#');
  return {
    id,
    documentId: id.slice(0, hash),
    n: Number(id.slice(hash + 1)),
    text,
    level,
    evidence,
    digest: '00000000',
  };
}

// The gate context a doer's run was built with, carrying its ledger and the files its own
// submission writes (`written`, as the judged gate context counts them).
function ledgerContext(obligations: Obligation[], written: string[] = []) {
  return {
    documents: {
      profile: null,
      pathExists: null,
      acceptedDecisionIds: [],
      ledger: { digest: '0000000000000000', obligations },
      written: written.map((path) => ({ path })),
    },
  };
}

const DESIGN_DOC = '_rogo/change-requests/CR-1-x/design.md';

const LEDGER = [
  obligation('checklists.side-effects#1', 'must', 'Every retry is bounded\n  by a ceiling.'),
  obligation('checklists.side-effects#2', 'explain', 'A write path names its rollback.'),
  obligation('checklists.side-effects#3', 'must', 'The ceiling is configurable.'),
  obligation('standards.tests#1', 'must', 'A changed behaviour has a test.', 'name_test'),
];

const LEDGER_PAYLOAD = {
  documentConformance: [
    {
      documentId: 'checklists.side-effects',
      status: 'holds',
      items: [
        { n: 2, status: 'not_applicable', reason: 'no write path' },
        { n: 1, status: 'holds', locator: `${DESIGN_DOC}#Retries` },
        { n: 3, status: 'holds', locator: 'src/runner.ts:12' },
      ],
    },
    {
      documentId: 'standards.tests',
      status: 'holds',
      items: [{ n: 1, status: 'holds', locator: 'retry ceiling stops the fourth attempt' }],
    },
  ],
  replies: [{ threadId: 'T1', kind: 'fixed', anchor: 'design#approach' }],
  weakestPoints: [{ text: 'The retry ceiling is untested' }],
  fileChanges: [],
};

function lineOf(message: string, ref: string): number {
  return message.split('\n').findIndex((line) => line.startsWith(`- \`${ref}\`:`));
}

describe('a doer with a ledger: each answer is asked about its obligation', () => {
  it.each([
    'solution_architect',
    'release_planner',
    'developer',
  ])('%s: the question carries the obligation text and level, and asks where the work meets it', (type) => {
    // The high-level design states claims (verified-review-cycle 11.1), and the release plan
    // (11.2): an answer citing existing code is asked, too, whether what it shows is stated as a
    // claim.
    const adopter = type === 'solution_architect' || type === 'release_planner';
    const message =
      readyForReviewCheckOf(contractFor(type))?.check(
        ctx(type, LEDGER_PAYLOAD, { gateContext: ledgerContext(LEDGER, [DESIGN_DOC]) }),
      )?.message ?? '';
    // A locator into the doer's own work: which section states the obligation.
    expect(message).toContain(
      `- \`checklists.side-effects#1\`: \`must\` obligation "Every retry is bounded by a ceiling." — you answered holds, citing \`${DESIGN_DOC}#Retries\` in your work. Which section of your work states this obligation? Quote the sentence.`,
    );
    // A locator into code already in the repository: where the work relies on it — what that
    // line shows is the obligation judge's for this doer (4.4), never the turn's.
    expect(message).toContain(
      '- `checklists.side-effects#3`: `must` obligation "The ceiling is configurable." — you answered holds, citing `src/runner.ts:12`, which is already in the repository, not your work. Which section of your work relies on it for this obligation? Quote the sentence.',
    );
    expect(message.includes('Is what it shows about existing code stated as a claim')).toBe(
      adopter,
    );
    // A test the document asks for: where the work names it — not what it asserts.
    expect(message).toContain(
      '- `standards.tests#1`: `must` obligation "A changed behaviour has a test." — you answered holds, naming the test `retry ceiling stops the fourth attempt`. Where does your work name that test for this obligation — the section, or the spec file it changes? Quote it.',
    );
    expect(message).toContain(
      '- `checklists.side-effects#2`: `explain` obligation "A write path names its rollback." — you answered not_applicable ("no write path"). What in this change makes this obligation not apply? Point at it.',
    );
    expect(message).not.toContain('Quote that line');
    expect(message).not.toContain('the line you cited');
    // A doer that states no claims is never asked to state one.
    if (!adopter) expect(message).not.toContain('stated as a claim');
    expect(message).not.toMatch(TRUTH_QUESTION);
  });

  it('tells the work from existing code by the files the submission itself writes', () => {
    const payload = {
      ...LEDGER_PAYLOAD,
      fileChanges: [
        { filePath: 'src/runner.ts', operation: 'modify' },
        { filePath: 'src/gone.ts', operation: 'delete' },
      ],
    };
    const message =
      readyForReviewCheckOf(contractFor('developer'))?.check(
        ctx('developer', payload, { gateContext: ledgerContext(LEDGER) }),
      )?.message ?? '';
    // The developer changes `src/runner.ts`: its own work, by its contract's `citablePaths`.
    expect(message).toContain(
      'citing `src/runner.ts:12` in your work. Which section of your work states this obligation? Quote the sentence.',
    );
    // A design section nobody's submission writes here is the repository's.
    expect(message).toContain(
      `citing \`${DESIGN_DOC}#Retries\`, which is already in the repository, not your work. Which section of your work relies on it for this obligation?`,
    );
  });

  // one-citation-reader-and-shared-helpers 4.3: the locator read by the one grammar
  // (`parseLocator`), so a name after a dash names its file (D5) and `#L12` is a line (D19).
  it('reads a locator as the gate does: `path — name` names the path, `#L12` and `:L12` are lines', () => {
    const payload = {
      ...LEDGER_PAYLOAD,
      documentConformance: [
        {
          documentId: 'checklists.side-effects',
          status: 'holds',
          items: [
            { n: 2, status: 'not_applicable', reason: 'no write path' },
            { n: 1, status: 'holds', locator: `${DESIGN_DOC} — the retry section` },
            { n: 3, status: 'holds', locator: 'src/runner.ts#L12' },
          ],
        },
      ],
    };
    const message =
      readyForReviewCheckOf(contractFor('solution_architect'))?.check(
        ctx('solution_architect', payload, { gateContext: ledgerContext(LEDGER, [DESIGN_DOC]) }),
      )?.message ?? '';
    expect(message).toContain(
      `citing \`${DESIGN_DOC} — the retry section\` in your work. Which section of your work states this obligation?`,
    );
    expect(message).toContain(
      'citing `src/runner.ts#L12`, which is already in the repository, not your work. Which section of your work relies on it for this obligation?',
    );
  });

  // verified-review-cycle 1.4: a claim the delivery states is its work; an upstream delivery's
  // claim is what exists — asked where the work relies on it, never what it shows (4.4: its
  // verdict is on the record).
  it('a claim cite: its own claim is the work, an upstream claim is not', () => {
    const payload = {
      ...LEDGER_PAYLOAD,
      documentConformance: [
        {
          documentId: 'checklists.side-effects',
          status: 'holds',
          items: [
            { n: 2, status: 'not_applicable', reason: 'no write path' },
            { n: 1, status: 'holds', locator: 'claim:k1' },
            { n: 3, status: 'holds', locator: 'claim:detailed_design/k2' },
          ],
        },
      ],
    };
    const message =
      readyForReviewCheckOf(contractFor('release_planner'))?.check(
        ctx('release_planner', payload, { gateContext: ledgerContext(LEDGER) }),
      )?.message ?? '';
    expect(message).toContain(
      'citing `claim:k1` in your work. Which section of your work states this obligation? Quote the sentence.',
    );
    expect(message).toContain(
      'citing `claim:detailed_design/k2`, which is already in the repository, not your work. Which section of your work relies on it for this obligation? Quote the sentence.',
    );
  });

  // in-session-doer-validation (formerly design-in-session-validation.e2e, "the design's delivered
  // record carries the ready turn"): two `must` items answered in the design's own sections — the
  // one turn asks both, each question keyed on its obligation and level, and the delivered record
  // carries that one turn and no dropped follow-up.
  it('two work-answered `must` items: one turn asks both, and the delivered record carries it', () => {
    const doc = 'check.e2e-validation';
    const ledger = [
      obligation(`${doc}#1`, 'must', 'A failed write is retried once.'),
      obligation(`${doc}#2`, 'must', 'A write path names its rollback.'),
    ];
    const payload = {
      ...LEDGER_PAYLOAD,
      documentConformance: [
        {
          documentId: doc,
          status: 'holds',
          items: [
            { n: 1, status: 'holds', locator: `${DESIGN_DOC}#goals` },
            { n: 2, status: 'holds', locator: `${DESIGN_DOC}#non-goals` },
          ],
        },
      ],
    };
    const finding = readyForReviewCheckOf(contractFor('solution_architect'))?.check(
      ctx('solution_architect', payload, { gateContext: ledgerContext(ledger, [DESIGN_DOC]) }),
    );
    expect(finding?.checkId).toBe(READY_FOR_REVIEW_CHECK_ID);
    expect(finding?.message).toContain('Are you ready to be reviewed on this?');
    const asked = (finding?.issued ?? []).filter((q) => q.obligationId !== undefined);
    expect(asked).toEqual([
      { ref: `${doc}#1`, obligationId: `${doc}#1`, level: 'must' },
      { ref: `${doc}#2`, obligationId: `${doc}#2`, level: 'must' },
    ]);

    const record = withReadyQuestions(
      emptyValidationRecord('rec-1'),
      finding?.issued ?? [],
      '2026-01-01T00:00:00.000Z',
    );
    const delivered = deliveredValidation(record, []);
    expect(delivered.readyCheck).toHaveLength(1);
    expect(delivered.readyCheck[0]?.questions).toEqual(expect.arrayContaining(asked));
    expect(delivered.droppedFollowUps).toEqual([]);
    expect(delivered.judge).toBeUndefined();

    // Asked once: with its own follow-up sent, the turn has nothing more to say.
    expect(
      readyForReviewCheckOf(contractFor('solution_architect'))?.check(
        ctx('solution_architect', payload, {
          gateContext: ledgerContext(ledger, [DESIGN_DOC]),
          followUpsSent: [READY_FOR_REVIEW_CHECK_ID],
        }),
      ),
    ).toBeNull();
  });

  it('asks every `must` first — before the `explain` answers and the rest', () => {
    const message =
      readyForReviewCheckOf(contractFor('release_planner'))?.check(
        ctx('release_planner', LEDGER_PAYLOAD, { gateContext: ledgerContext(LEDGER) }),
      )?.message ?? '';
    const musts = ['checklists.side-effects#1', 'checklists.side-effects#3', 'standards.tests#1'];
    const rest = ['checklists.side-effects#2', 'weakest-1'];
    const lastMust = Math.max(...musts.map((ref) => lineOf(message, ref)));
    const firstRest = Math.min(...rest.map((ref) => lineOf(message, ref)));
    expect(musts.every((ref) => lineOf(message, ref) > 0)).toBe(true);
    expect(lastMust).toBeLessThan(firstRest);
  });

  it('a row answered as a whole is asked at the highest level of what it covers', () => {
    const ledger = [
      ...LEDGER,
      obligation('rules.no-secrets#1', 'must', 'No secret is logged.'),
      obligation('rules.no-secrets#2', 'must', 'No secret is committed.'),
      obligation('rules.no-secrets#3', 'explain', 'Secrets rotate.'),
    ];
    const payload = {
      ...LEDGER_PAYLOAD,
      documentConformance: [
        {
          documentId: 'checklists.side-effects',
          status: 'holds',
          items: [{ n: 2, status: 'not_applicable', reason: 'no write path' }],
        },
        { documentId: 'rules.no-secrets', status: 'waived', decisionId: 'DD-7' },
      ],
    };
    const message =
      readyForReviewCheckOf(contractFor('release_planner'))?.check(
        ctx('release_planner', payload, { gateContext: ledgerContext(ledger) }),
      )?.message ?? '';
    expect(message).toContain(
      '- `rules.no-secrets`: its obligations: 2 `must`, 1 `explain` — you waived it under `DD-7`. Which section of your work cites that decision? Quote the sentence.',
    );
    expect(lineOf(message, 'rules.no-secrets')).toBeLessThan(
      lineOf(message, 'checklists.side-effects#2'),
    );
  });

  it('more than 80 `must` items are all asked, and a complete `readyCheck` of them parses', () => {
    // 120 `must` obligations over three documents, and 40 `explain` ones: more than the old
    // `readyCheck` bound of 80, and more than the turn's cap of 30.
    const docs = ['checklists.a', 'checklists.b', 'checklists.c'];
    const ledger = [
      ...docs.flatMap((doc) =>
        Array.from({ length: 40 }, (_, i) =>
          obligation(`${doc}#${String(i + 1)}`, 'must', `Must ${doc} ${String(i + 1)}.`),
        ),
      ),
      ...Array.from({ length: 40 }, (_, i) =>
        obligation(`standards.d#${String(i + 1)}`, 'explain', `Explain ${String(i + 1)}.`),
      ),
    ];
    const rowOf = (doc: string) => ({
      documentId: doc,
      status: 'holds',
      items: Array.from({ length: 40 }, (_, i) => ({
        n: i + 1,
        status: 'holds',
        locator: 'src/a.ts:1',
      })),
    });
    // The `explain` document first: payload order never puts a `must` under the cap.
    const payload = {
      documentConformance: [rowOf('standards.d'), ...docs.map((doc) => rowOf(doc))],
      replies: [{ threadId: 'T1', kind: 'fixed', anchor: 'design#approach' }],
      weakestPoints: [{ text: 'The retry ceiling is untested' }],
    };
    const message =
      readyForReviewCheckOf(contractFor('release_planner'))?.check(
        ctx('release_planner', payload, { gateContext: ledgerContext(ledger) }),
      )?.message ?? '';
    const asked = message.split('\n').flatMap((line) => /^- `([^`]+)`:/.exec(line)?.[1] ?? []);
    const mustRefs = ledger.filter((item) => item.level === 'must').map((item) => item.id);
    // Every `must`, first, then the cap's 30 of the 42 others.
    expect(asked.slice(0, 120)).toStrictEqual(mustRefs);
    expect(asked).toHaveLength(150);
    expect(asked.slice(120).every((ref) => ref.startsWith('standards.d#'))).toBe(true);
    // The tail counts only what it did not ask: 40 + 1 weakest point − 30 (a past reply is asked
    // about by nothing).
    expect(message).toContain('\n… and 11 more of the same kinds: ask yourself each the same way.');

    const readyCheck = asked.map((ref) => ({ ref, outcome: 'confirmed', proof: 'src/a.ts:1 — x' }));
    const schema = z.object(readyCheckShape);
    expect(schema.safeParse({ readyCheck }).success).toBe(true);
    expect(READY_CHECK_MAX_ITEMS).toBeGreaterThan(120);
    const overBound = Array.from({ length: READY_CHECK_MAX_ITEMS + 1 }, (_, i) => ({
      ref: `r${String(i)}`,
      outcome: 'confirmed',
      proof: 'x',
    }));
    expect(schema.safeParse({ readyCheck: overBound }).success).toBe(false);
  });

  it('the tail never covers a `must`: 31 of them and nothing else, all asked, no tail', () => {
    const ledger = Array.from({ length: 31 }, (_, i) =>
      obligation(`checklists.a#${String(i + 1)}`, 'must', `Must ${String(i + 1)}.`),
    );
    const payload = {
      documentConformance: [
        {
          documentId: 'checklists.a',
          status: 'holds',
          items: ledger.map((item) => ({ n: item.n, status: 'holds', locator: 'src/a.ts:1' })),
        },
      ],
    };
    const message =
      readyForReviewCheckOf(contractFor('release_planner'))?.check(
        ctx('release_planner', payload, { gateContext: ledgerContext(ledger) }),
      )?.message ?? '';
    expect(ledger.every((item) => lineOf(message, item.id) > 0)).toBe(true);
    // No questions tail (the opening sentence's id list has its own `… and N more`).
    expect(message).not.toContain('more of the same kinds');
  });

  it('a contract adapter that throws reading the frame asks as before the ledger', () => {
    const contract = contractFor('developer');
    const answering = contract.answersObligations;
    if (answering === undefined) throw new Error('the developer answers obligations');
    const throwing = {
      ...contract,
      answersObligations: {
        ...answering,
        citablePaths: (): never => {
          throw new Error('render failed');
        },
      },
    };
    const message =
      readyForReviewCheckOf(throwing)?.check(
        ctx('developer', LEDGER_PAYLOAD, { gateContext: ledgerContext(LEDGER) }),
      )?.message ?? '';
    expect(message).toContain(
      `- \`checklists.side-effects#1\`: you answered holds, citing \`${DESIGN_DOC}#Retries\`. Which section of your work relies on it? Quote the sentence.`,
    );
  });

  it.each([
    [
      'no ledger delivered',
      { documents: { profile: null, pathExists: null, acceptedDecisionIds: [], ledger: null } },
    ],
    [
      'an item the ledger does not list',
      ledgerContext([obligation('rules.other#1', 'must', 'Other.')]),
    ],
  ])('%s: the answer is asked about its citation, as before the ledger', (_, gateContext) => {
    const message =
      readyForReviewCheckOf(contractFor('release_planner'))?.check(
        ctx('release_planner', DOER_PAYLOAD, { gateContext }),
      )?.message ?? '';
    expect(message).toContain(
      '- `checklists.side-effects#1`: you answered holds, citing `src/retry.ts:14`. Which section of your work relies on it? Quote the sentence.',
    );
    expect(message).toContain(
      '- `checklists.side-effects#2`: you answered not_applicable ("no write path"). What in this change makes it not apply? Point at it.',
    );
    // Whether the decision is accepted is the gate's (`doc_waiver_uncited`).
    expect(message).toContain(
      '- `rules.no-secrets`: you waived it under `DD-7`. Which section of your work cites that decision? Quote the sentence.',
    );
  });
});

describe('a reviewer: the verdict goes to the doer next, one question per finding', () => {
  const findings = {
    design_review_l2: {
      comments: [
        {
          id: 'c1',
          sectionId: 'design#approach',
          comment: ['Retries are unbounded'],
          kind: 'must_fix',
          obligationId: 'checklists.side-effects#2',
        },
        { id: 'c2', sectionId: 'design#ops', comment: ['Name the alert'], kind: 'suggestion' },
      ],
    },
    plan_review_l2: {
      comments: [
        {
          id: 'c1',
          phaseId: 'P2',
          comment: ['Retries are unbounded'],
          kind: 'must_fix',
          obligationId: 'checklists.side-effects#2',
        },
        { id: 'c2', phaseId: 'P1', comment: ['Name the alert'], kind: 'suggestion' },
      ],
    },
    code_review_l2: {
      findings: [
        {
          id: 'c1',
          file: 'src/retry.ts',
          line: 14,
          finding: ['Retries are unbounded'],
          severity: 'blocking',
          obligationId: 'checklists.side-effects#2',
        },
        { id: 'c2', file: 'src/a.ts', line: 1, finding: ['Name the alert'], severity: 'nit' },
      ],
    },
  } as const;

  it.each([
    ['plan_review_l2', 'release_planner', 'P2'],
    ['code_review_l2', 'developer', 'src/retry.ts:14'],
  ] as const)('%s names its doer and asks of each finding', (type, doer, anchor) => {
    const check = readyForReviewCheckOf(contractFor(type));
    const finding = check?.check(
      ctx(type, new Map(Object.entries(findings)).get(type), { gateContext: protocolContext() }),
    );
    const message = finding?.message ?? '';
    expect(finding?.checkId).toBe(READY_FOR_REVIEW_CHECK_ID);
    expect(message).toContain(
      `This verdict goes to \`${doer}\` next: every obligation you dispute is on its failed list, and it fixes what failed.`,
    );
    expect(message).toContain(
      'For each finding: is the evidence real, is it on the list, in scope, already answered by a decision or a rejected alternative?',
    );
    expect(message).toContain(
      `- \`c1\`: blocking at \`${anchor}\` "Retries are unbounded". Is the evidence real — quote the line or name the test? Is \`checklists.side-effects#2\` the obligation it breaks? Is it inside this change, not a follow-up? Did a decision of the doer, or an alternative it rejected, already answer it?`,
    );
    expect(message).toContain('- `c2`: not blocking');
    expect(message).toContain('It names no obligation, so it never blocks');
    expect(message).toContain('add `readyCheck`: one entry per finding above, `ref` its id');
  });

  it('checks every pinned decision and blocker, including a no-edit response, without asking the verifier’s question', () => {
    const check = readyForReviewCheckOf(contractFor('code_review_l2'));
    const owedRows = Array.from({ length: 100 }, (_, i) => ({ id: `review-a:${String(i)}` }));
    const gateContext = {
      reviewProtocol: { ...protocolContext().reviewProtocol, findingProtocol: 2, owedRows },
    };
    const ready = check?.check(ctx('code_review_l2', findings.code_review_l2, { gateContext }));
    expect(ready?.message).toContain('supported path, failure, impact');
    expect(ready?.message).toContain('review-a:99');
    expect(ready?.issued).toHaveLength(102);
    expect(
      check?.check(ctx('code_review_l2', { findings: [] }, { gateContext }))?.issued,
    ).toHaveLength(100);
  });

  it('a panel member’s verdict goes through the consolidator first', () => {
    const check = readyForReviewCheckOf(contractFor('code_review_l2'));
    const message =
      check?.check(
        ctx('code_review_l2', findings.code_review_l2, {
          gateContext: protocolContext('m1'),
        }),
      )?.message ?? '';
    expect(message).toContain(
      "This verdict goes to the panel's consolidator, who merges it with the other members', and then to `developer`",
    );
  });

  // final-review-sends-fixes-to-developer 3.1: a final-review reject is the developer's to fix.
  it('the final review’s verdict goes to the developer, who fixes what failed', () => {
    const check = readyForReviewCheckOf(contractFor('cr_reviewer'));
    const message =
      check?.check(
        ctx('cr_reviewer', {
          issues: [
            { id: 'i1', severity: 'blocker', description: ['The migration drops a column'] },
          ],
        }),
      )?.message ?? '';
    expect(message).toContain(
      'This verdict goes to `developer` next: every obligation you dispute is on its failed list, and it fixes what failed.',
    );
    expect(message).toContain('- `i1`: blocking "The migration drops a column".');
    expect(message).toContain(
      'It names no obligation — which one on the list does it break? Dispute the obligation it fails, or drop it.',
    );
  });

  it('caps its questions at 30 and says how many more — no finding is asked first', () => {
    const many = Array.from({ length: 35 }, (_, i) => ({
      id: `c${String(i + 1)}`,
      file: 'src/a.ts',
      line: i + 1,
      finding: [`Finding ${String(i + 1)}`],
      severity: i === 34 ? 'blocking' : 'nit',
      ...(i === 34 && { obligationId: 'checklists.side-effects#1' }),
    }));
    const message =
      readyForReviewCheckOf(contractFor('code_review_l2'))?.check(
        ctx('code_review_l2', { findings: many }, { gateContext: ledgerContext(LEDGER) }),
      )?.message ?? '';
    const asked = message.split('\n').flatMap((line) => /^- `([^`]+)`:/.exec(line)?.[1] ?? []);
    expect(asked).toStrictEqual(many.slice(0, 30).map((finding) => finding.id));
    expect(message).toContain('\n… and 5 more of the same kinds: ask yourself each the same way.');
    expect(message).toContain(
      'For each finding: is the evidence real, is it on the list, in scope, already answered by a decision or a rejected alternative?',
    );
    expect(message).toContain('`proof` the quoted line (`path:line — text`) or the test name.');
  });

  it('asks nothing of a verdict with no finding', () => {
    const check = readyForReviewCheckOf(contractFor('plan_review_l2'));
    expect(check?.check(ctx('plan_review_l2', { comments: [] }))).toBeNull();
  });
});

// ── structural questions only (verified-review-cycle 4.4) ─────────────────────

// Every question line of a turn's message, `ref` and text.
function questionsOf(message: string): { ref: string; text: string }[] {
  return message.split('\n').flatMap((line) => {
    const match = /^- `([^`]+)`: (.*)$/u.exec(line);
    return match?.[1] === undefined || match[2] === undefined
      ? []
      : [{ ref: match[1], text: match[2] }];
  });
}

function pinned(round = 1) {
  return {
    reviewProtocol: {
      submittedBy: 'agent',
      run: { activityType: 'x', memberKey: null },
      round,
      findingProtocol: 2,
    },
  };
}

describe('a code review may block on a defect no obligation describes', () => {
  const DEFECT_QUESTION =
    'It names no obligation, so it blocks as a defect in this change on its own evidence — does its relevance state the requirement it fails or the regression against the phase base, and does `verification` say whether you reproduced the failure or read it in the code?';
  const LIST_QUESTION =
    'It names no obligation — which one on the list does it break? Dispute the obligation it fails, or drop it.';
  const codeFinding = {
    id: 'd1',
    file: 'src/retry.ts',
    line: 14,
    finding: ['Retries are unbounded'],
    severity: 'blocking',
  };

  it.each([
    'code_review_l1',
    'code_review_l2',
    'code_review_l3',
  ])('%s is asked about the defect’s own basis', (type) => {
    const check = readyForReviewCheckOf(contractFor(type));
    const message =
      check?.check(ctx(type, { findings: [codeFinding] }, { gateContext: pinned() }))?.message ??
      '';
    expect(message).toContain(DEFECT_QUESTION);
    expect(message).not.toContain(LIST_QUESTION);
    expect(message).toContain('show a defect in this change');
    expect(message).toContain(
      'one that neither fails an obligation nor shows a defect in this change dropped',
    );
  });

  it('a code review on a change request pinned before the finding protocol is asked as before', () => {
    const check = readyForReviewCheckOf(contractFor('code_review_l2'));
    const message =
      check?.check(
        ctx('code_review_l2', { findings: [codeFinding] }, { gateContext: protocolContext() }),
      )?.message ?? '';
    expect(message).toContain(LIST_QUESTION);
    expect(message).not.toContain(DEFECT_QUESTION);
  });

  it.each([
    ['design_review_l2', { id: 'c1', sectionId: 'design#ops', comment: ['x'], kind: 'must_fix' }],
    ['plan_review_l2', { id: 'c1', phaseId: 'P1', comment: ['x'], kind: 'must_fix' }],
  ] as const)('%s keeps its wording', (type, comment) => {
    const check = readyForReviewCheckOf(contractFor(type));
    const message =
      check?.check(ctx(type, { comments: [comment] }, { gateContext: pinned() }))?.message ?? '';
    expect(message).toContain(LIST_QUESTION);
    expect(message).not.toContain('defect in this change');
  });
});

describe('the turn asks structural questions only — truth is answered apart (4.4)', () => {
  // CR-14's recorded detail, given claims and answers of every kind: its own claim, an upstream
  // claim, existing code, a named test, not applicable, not followed — over a list of its own.
  const DETAIL_DOC = 'checklists.side-effects';
  const detailLedger = [
    obligation(`${DETAIL_DOC}#1`, 'must', 'Every retry is bounded by a ceiling.'),
    obligation(`${DETAIL_DOC}#2`, 'must', 'The ceiling is configurable.'),
    obligation(`${DETAIL_DOC}#3`, 'must', 'A changed behaviour has a test.', 'name_test'),
    obligation(`${DETAIL_DOC}#4`, 'explain', 'A write path names its rollback.'),
    obligation(`${DETAIL_DOC}#5`, 'guideline', 'Retries log their attempt.'),
    obligation(`${DETAIL_DOC}#6`, 'explain', 'The retry is traced.'),
  ];
  const detailPayload = () => ({
    ...storedDetail(recorded('detailed_design.cycle-1')),
    documentConformance: [
      {
        documentId: DETAIL_DOC,
        status: 'holds',
        items: [
          { n: 1, status: 'holds', locator: 'claim:k1' },
          { n: 2, status: 'holds', locator: 'apps/api/src/runner.ts:12' },
          { n: 3, status: 'holds', locator: 'retry ceiling stops the fourth attempt' },
          { n: 4, status: 'not_applicable', reason: 'no write path' },
          { n: 5, status: 'holds', locator: 'claim:solution_architect/k4' },
          { n: 6, status: 'not_followed', reason: 'tracing is out of this change' },
        ],
      },
    ],
    claims: [
      {
        id: 'k1',
        kind: 'exists',
        statement: 'The runner caps retries at MAX_RETRIES.',
        subject: { path: 'apps/api/src/runner.ts', symbol: 'MAX_RETRIES' },
        locators: ['apps/api/src/runner.ts:12'],
        expected: true,
      },
      {
        id: 'k2',
        kind: 'order',
        statement: 'recordRequests runs before recordTurns.',
        subject: { path: 'apps/api/src/trace.ts', symbol: 'recordAgentTrace' },
        locators: [],
        expected: ['recordRequests', 'recordTurns'],
      },
    ],
    weakestPoints: [{ text: 'The ceiling may be read before the settings load.' }],
  });
  const detailMessage = () =>
    readyForReviewCheckOf(contractFor('detailed_design'))?.check(
      ctx('detailed_design', detailPayload(), {
        gateContext: detailGateContext({ digest: '0000000000000000', obligations: detailLedger }),
      }),
    )?.message ?? '';

  it('a detailed design with claims: every question is structural', () => {
    const message = detailMessage();
    const asked = questionsOf(message);
    // Every answer, the symbol it introduces, the weakest point and both claims are asked — none
    // about what the code does.
    expect(asked.map((question) => question.ref)).toStrictEqual([
      `${DETAIL_DOC}#1`,
      `${DETAIL_DOC}#2`,
      `${DETAIL_DOC}#3`,
      `${DETAIL_DOC}#4`,
      `${DETAIL_DOC}#5`,
      `${DETAIL_DOC}#6`,
      // The one symbol CR-14's files introduce (`proposed`): asked where it is created.
      'ModelRateOverride',
      'weakest-1',
      'claim:k1',
      'claim:k2',
    ]);
    for (const question of asked) expect(question.text, question.ref).not.toMatch(TRUTH_QUESTION);
    expect(message).not.toMatch(TRUTH_QUESTION);
    const textOf = (ref: string): string =>
      asked.find((question) => question.ref === ref)?.text ?? '';
    // Its own claim is its work: where the work states the obligation.
    expect(textOf(`${DETAIL_DOC}#1`)).toContain(
      'citing `claim:k1` in your work. Which section of your work states this obligation? Quote the sentence.',
    );
    // Existing code cited directly: where the work relies on it, and whether what it shows is
    // stated as a claim — the verifier settles a claim; nothing settles a bare line.
    expect(textOf(`${DETAIL_DOC}#2`)).toContain(
      'citing `apps/api/src/runner.ts:12`, which is already in the repository, not your work. Which section of your work relies on it for this obligation? Quote the sentence. Is what it shows about existing code stated as a claim, and cited here (`claim:<id>`)?',
    );
    // An upstream claim is already a claim, its verdict on the record: not asked to restate it.
    expect(textOf(`${DETAIL_DOC}#5`)).toContain(
      'citing `claim:solution_architect/k4`, which is already in the repository, not your work. Which section of your work relies on it for this obligation? Quote the sentence.',
    );
    expect(textOf(`${DETAIL_DOC}#5`)).not.toContain('stated as a claim');
    expect(textOf(`${DETAIL_DOC}#3`)).toContain(
      'Where does your work name that test for this obligation — the section, or the spec file it changes? Quote it.',
    );
    expect(textOf(`${DETAIL_DOC}#6`)).toContain(
      'you did not follow it ("tracing is out of this change"). Which section of your work states that reason? Quote the sentence.',
    );
    // Each claim: where the work cites it — never whether it holds (the verifier's).
    expect(textOf('claim:k1')).toBe(
      'you state "The runner caps retries at MAX_RETRIES.". Which section of your work cites it (`claim:k1`) where it relies on it? Quote the sentence — or remove the claim if nothing relies on it.',
    );
    expect(textOf('ModelRateOverride')).toContain('Does the work say where it is created?');
    // No existing symbol is asked about: a claim's subject and a file's citations are not
    // questions.
    expect(asked.some((question) => question.ref === 'MAX_RETRIES')).toBe(false);
    expect(namedSymbolsIn(detailPayload()).some((named) => !named.proposed)).toBe(true);
  });

  it('the detailed design is a claim adopter: the verifier, not the judge, answers its truth', () => {
    const contract = contractFor('detailed_design');
    expect(statesClaims(contract)).toBe(true);
    expect(judgeOf(contract)).toBeNull();
  });

  // verified-review-cycle 11.1: the high-level design states claims too, and the release plan
  // (11.2). The verifier settles them; the judge that read their `must` answers is retired (11.4).
  it.each([
    'solution_architect',
    'release_planner',
  ])('%s is a claim adopter, and has no judge on its answers', (type) => {
    const contract = contractFor(type);
    expect(statesClaims(contract)).toBe(true);
    expect(judgeOf(contract)).toBeNull();
    const payload = { ...DOER_PAYLOAD, ...LEDGER_PAYLOAD, components: DOER_PAYLOAD.components };
    const message =
      readyForReviewCheckOf(contract)?.check(
        ctx(type, payload, { gateContext: ledgerContext(LEDGER, [DESIGN_DOC]) }),
      )?.message ?? '';
    expect(questionsOf(message).length).toBeGreaterThan(0);
    expect(message).not.toMatch(TRUTH_QUESTION);
  });

  // The scope decision: the turn is structural for every doer. A doer that states no claims has no
  // truth check of its own any more (the obligation judge is retired, 11.4): what exists and which
  // decisions are accepted are the gate's, and what a cited symbol does the reviewer's
  // (`citationSchema`).
  it.each([
    'developer',
  ])('%s states no claims and is asked structurally too — no judge reads its answers', (type) => {
    const contract = contractFor(type);
    expect(statesClaims(contract)).toBe(false);
    expect(judgeOf(contract)).toBeNull();
    const payload = { ...DOER_PAYLOAD, ...LEDGER_PAYLOAD, components: DOER_PAYLOAD.components };
    const message =
      readyForReviewCheckOf(contract)?.check(
        ctx(type, payload, { gateContext: ledgerContext(LEDGER, [DESIGN_DOC]) }),
      )?.message ?? '';
    expect(questionsOf(message).length).toBeGreaterThan(0);
    expect(message).not.toMatch(TRUTH_QUESTION);
    expect(message).not.toContain('stated as a claim');
    expect(message).not.toContain('claim:k');
  });

  const designComments = {
    comments: [
      {
        id: 'c1',
        sectionId: 'design#approach',
        comment: ['Retries are unbounded'],
        kind: 'must_fix',
        obligationId: 'checklists.side-effects#2',
      },
      { id: 'c2', sectionId: 'design#ops', comment: ['Name the alert'], kind: 'must_fix' },
    ],
  };

  // The detailed design's reviewers, and the high-level design's since it states claims
  // (verified-review-cycle 11.1).
  it.each([
    'detailed_design_review_l2',
    'design_review_l2',
  ])('%s can challenge a claim, and is asked structurally only', (type) => {
    const contract = contractFor(type);
    expect(typeof contract.attestsObligations?.claimChallengesOf).toBe('function');
    const message =
      readyForReviewCheckOf(contract)?.check(
        ctx(type, designComments, { gateContext: protocolContext() }),
      )?.message ?? '';
    expect(message).not.toMatch(TRUTH_QUESTION);
    expect(message).toContain(
      'For each finding: does it name the obligation it fails, does it name the claim it rests on where it rests on how existing code behaves, and is it already answered by a decision or a rejected alternative? Whether a claim holds is not asked here: one you hold wrong is a claim challenge, which the verifier answers.',
    );
    expect(message).toContain(
      '- `c1`: blocking at `design#approach` "Retries are unbounded". Where it rests on how existing code behaves, does it name the claim it rests on? Did a decision of the doer, or an alternative it rejected, already answer it?',
    );
    // A blocking finding naming no obligation is asked to name one: structural.
    expect(message).toContain(
      '- `c2`: blocking at `design#ops` "Name the alert". It names no obligation — which one on the list does it break? Dispute the obligation it fails, or drop it.',
    );
    expect(message).toContain('a claim you hold wrong filed as a claim challenge');
    expect(message).toContain('`proof` the quoted sentence of the work, or the claim it names.');
  });

  // The one exception: nothing else checks a reviewer's evidence before the doer is told to fix
  // what failed — no judge reads a verdict, no verifier, and the doer owes the protocol nothing —
  // so a reviewer that cannot challenge a claim keeps its evidence and scope questions.
  it.each([
    'plan_review_l2',
    'code_review_l2',
    'cr_reviewer',
  ])('%s cannot challenge a claim: its evidence and scope questions stay', (type) => {
    const contract = contractFor(type);
    expect(typeof contract.attestsObligations?.claimChallengesOf).toBe('undefined');
    expect(judgeOf(contract)).toBeNull();
    const payloads = new Map<string, unknown>([
      [
        'plan_review_l2',
        { comments: [{ id: 'c1', phaseId: 'P2', comment: ['x'], kind: 'must_fix' }] },
      ],
      [
        'code_review_l2',
        {
          findings: [{ id: 'c1', file: 'src/a.ts', line: 1, finding: ['x'], severity: 'blocking' }],
        },
      ],
      ['cr_reviewer', { issues: [{ id: 'c1', severity: 'blocker', description: ['x'] }] }],
    ]);
    const message =
      readyForReviewCheckOf(contract)?.check(
        ctx(type, payloads.get(type), { gateContext: protocolContext() }),
      )?.message ?? '';
    expect(message).toContain('Is the evidence real — quote the line or name the test?');
    expect(message).toContain('Is it inside this change, not a follow-up?');
    expect(message).not.toContain('claim challenge');
  });
});

const releasePlanner = (): StructuredContract => contractFor('release_planner');

const ask = (activityType: string, payload: unknown, over: Partial<CompletionContext> = {}) =>
  readyForReviewCheckOf(contractFor(activityType))?.check(ctx(activityType, payload, over));

describe('the architect is asked about its risks and guesses', () => {
  const design = {
    ...DOER_PAYLOAD,
    risks: [{ id: 'RK1', risk: 'The list is lost after Close' }],
    assumptions: {
      none: false,
      items: [
        { assumption: 'Clear can be spoken', insteadOfAsking: 'Can Clear be spoken?' },
        { assumption: 'The host stays on one version' },
      ],
    },
  };

  const asking = {
    run: { canAskPerson: true, stepParameters: { assuranceLevel: 2 }, priorOutputs: {} },
  };

  it('asks one question per risk and one per guess, before everything else', () => {
    const finding = ask('solution_architect', design, asking);
    const message = finding?.message ?? '';
    expect(finding?.issued?.slice(0, 2)).toEqual([
      { ref: 'risk:RK1', subject: 'The list is lost after Close' },
      { ref: 'guess:1', subject: 'Can Clear be spoken?' },
    ]);
    expect(message).toContain('What did you try, and what happened?');
    expect(message).toContain('If customers would see something wrong, change the design');
    expect(message).toContain('ask the owner now with `ask_person`');
    expect(message).not.toContain('guess:2');
    expect(message.indexOf('risk:RK1')).toBeLessThan(
      message.indexOf('checklists.side-effects#1`:'),
    );
  });

  it('keeps the risk or guess with the issued question, and no subject on any other', () => {
    const issued = ask('solution_architect', design)?.issued ?? [];
    const own = issued.filter(({ ref }) => ref.startsWith('risk:') || ref.startsWith('guess:'));
    expect(own.map(({ subject }) => subject)).toEqual([
      'The list is lost after Close',
      'Can Clear be spoken?',
    ]);
    expect(issued.length).toBeGreaterThan(own.length);
    for (const question of issued.filter((one) => !own.includes(one))) {
      expect(question).not.toHaveProperty('subject');
    }
  });

  it('cuts a long subject to 200 characters on one line', () => {
    const long = `A risk\nover two lines ${'x'.repeat(300)}`;
    const [risk] = ask('solution_architect', { ...design, risks: [{ id: 'RK1', risk: long }] })
      ?.issued ?? [undefined];
    expect(risk?.subject).toHaveLength(200);
    expect(risk?.subject).not.toContain('\n');
  });

  it('a reworded risk and a reordered guess are issued under the same ref with their new subject', () => {
    const reworded = {
      ...design,
      risks: [{ id: 'RK1', risk: 'The list is kept after Close' }],
      assumptions: {
        none: false,
        items: [
          { assumption: 'Sorting stays', insteadOfAsking: 'Does the sort order stay?' },
          { assumption: 'Clear can be spoken', insteadOfAsking: 'Can Clear be spoken?' },
        ],
      },
    };
    const issued = ask('solution_architect', reworded)?.issued ?? [];
    expect(issued.slice(0, 3)).toEqual([
      { ref: 'risk:RK1', subject: 'The list is kept after Close' },
      { ref: 'guess:1', subject: 'Does the sort order stay?' },
      { ref: 'guess:2', subject: 'Can Clear be spoken?' },
    ]);
  });

  it('tells a seat that cannot ask to keep the question in its delivery, never to call ask_person', () => {
    for (const run of [
      { stepParameters: { assuranceLevel: 2 }, priorOutputs: {} },
      { canAskPerson: false, stepParameters: { assuranceLevel: 2 }, priorOutputs: {} },
    ]) {
      const finding = ask('solution_architect', design, { run });
      const message = finding?.message ?? '';
      const own = message
        .split('\n')
        .filter((line) => line.startsWith('- `risk:') || line.startsWith('- `guess:'));
      expect(own).toHaveLength(2);
      for (const line of own) {
        expect(line).not.toContain('ask_person');
        expect(line).toContain('You cannot ask the owner from this seat');
        expect(line).toContain('`insteadOfAsking`');
        expect(line).toContain('the consolidator');
      }
      expect(own[0]).toContain('What did you try, and what happened?');
      expect(own[0]).toContain('change the design; do not accept it yourself');
      expect(finding?.issued?.slice(0, 2)).toEqual([
        { ref: 'risk:RK1', subject: 'The list is lost after Close' },
        { ref: 'guess:1', subject: 'Can Clear be spoken?' },
      ]);
    }
  });

  it('asks every one of them, past the cap on the rest', () => {
    const risks = Array.from({ length: 35 }, (_, at) => ({ id: `RK${String(at)}`, risk: 'r' }));
    const issued = ask('solution_architect', { ...design, risks })?.issued ?? [];
    expect(issued.filter(({ ref }) => ref.startsWith('risk:'))).toHaveLength(35);
  });

  it('asks no other step', () => {
    for (const type of ['release_planner', 'detailed_design']) {
      const refs = (ask(type, design)?.issued ?? []).map(({ ref }) => ref);
      expect(refs.some((ref) => ref.startsWith('risk:') || ref.startsWith('guess:'))).toBe(false);
    }
  });

  it('stays open from the turn until the submission answers it', () => {
    const contract = contractFor('solution_architect');
    const issued = withReadyQuestions(
      emptyValidationRecord('rec-1'),
      ask('solution_architect', design)?.issued ?? [],
      '2026-01-01T00:00:00.000Z',
    ).readyCheck;
    expect(stepQuestionsOpen(contract, design, [])).toBe(false);
    expect(stepQuestionsOpen(contract, design, issued)).toBe(true);
    expect(stepQuestionsOpen(contract, { ...design, readyCheck: [] }, issued)).toBe(false);
    expect(stepQuestionsOpen(contractFor('release_planner'), design, issued)).toBe(false);
  });
});

describe('once per run, after the first accepted submit, never beside `submit-called`', () => {
  const contract = releasePlanner;

  it('is null before a submission is accepted', () => {
    const check = readyForReviewCheckOf(contract());
    expect(check?.check(ctx('release_planner', NOT_SUBMITTED))).toBeNull();
  });

  it('is null once its own finding was sent', () => {
    const check = readyForReviewCheckOf(contract());
    expect(
      check?.check(
        ctx('release_planner', DOER_PAYLOAD, {
          followUpsSent: ['last-submit-accepted', READY_FOR_REVIEW_CHECK_ID],
        }),
      ),
    ).toBeNull();
    // Another check's follow-up before it does not spend it.
    expect(
      check?.check(ctx('release_planner', DOER_PAYLOAD, { followUpsSent: ['submit-called'] }))
        ?.checkId,
    ).toBe(READY_FOR_REVIEW_CHECK_ID);
  });

  it('never fires beside the submit-called nudge: that one is null once a submission is accepted', () => {
    const verifier = new CompletionVerifier({
      activity: { checks: activityCompletionChecks(contract()) },
    });
    // Nothing accepted, nothing called: the nudge speaks, the turn does not.
    const before = ctx('release_planner', NOT_SUBMITTED, { submits: NO_SUBMITS });
    expect(verifier.firstFinding(before)?.checkId).toBe('submit-called');
    expect(readyForReviewCheckOf(contract())?.check(before)).toBeNull();
    // Accepted — even with no submit call the evidence could read: the nudge is null, the turn
    // speaks.
    const after = ctx('release_planner', DOER_PAYLOAD, { submits: NO_SUBMITS });
    expect(new SubmitCalledCheck().check(after)).toBeNull();
    expect(verifier.firstFinding(after)?.checkId).toBe(READY_FOR_REVIEW_CHECK_ID);
  });

  it('is asked at the end of a turn only — never at the deadline or the turn budget', () => {
    const verifier = new CompletionVerifier({
      activity: { checks: activityCompletionChecks(contract()) },
    });
    expect(
      verifier.firstFinding(ctx('release_planner', DOER_PAYLOAD, { trigger: 'deadline' })),
    ).toBeNull();
    expect(
      verifier.firstFinding(ctx('release_planner', DOER_PAYLOAD, { trigger: 'turn_budget' })),
    ).toBeNull();
  });
});

// The obligation judge is retired everywhere (verified-review-cycle 11.4): no contract's I/O checks
// hold it.
function judgeOf(contract: Parameters<typeof activityIoCompletionChecks>[0]) {
  return (
    activityIoCompletionChecks(contract).find((check) => check.id === 'obligation-judge') ?? null
  );
}
