// The release plan's `summary` and the review comments became lists of facts
// on 2026-09-24. The submit schemas take only the list — a model is never let
// off writing the paragraph — while the `stored*` schemas still read a payload
// written before the change, because records of CRs already in flight hold the
// string: `synthesize-phases` re-reads the release plan when such a CR reaches
// its phases, and prod CR-1 was one.

import {
  asFacts,
  designReviewVerdictSchema,
  storedCodeReviewSchema,
  storedDesignReviewVerdictSchema,
  storedFileChangesSchema,
  storedPlanReviewSchema,
  storedRefutationSchema,
  storedReleasePlanSchema,
  storedReviewSchema,
  submitCodeReviewGateSchema,
  submitFileChangesGateSchema,
  submitPlanReviewSchema,
  submitRefutationGateSchema,
  submitReleasePlanSchema,
  submitReviewGateSchema,
} from '@rogo/api-schemas';
import { afterEach, describe, expect, it } from 'vitest';

import { codeReviewContract } from '../../../src/change-requests/core/activities/code-review/contract.js';
import { crReviewContract } from '../../../src/change-requests/core/activities/cr-reviewer/contract.js';
import { designReviewContract } from '../../../src/change-requests/core/activities/design-review/contract.js';
import { developerContract } from '../../../src/change-requests/core/activities/developer/contract.js';
import { structuredSpec } from '../../../src/change-requests/core/deliverables/index.js';
import {
  registerStructuredContract,
  resetStructuredContracts,
} from '../../../src/change-requests/core/structured-contract/index.js';

const PHASE = {
  id: 'P1',
  title: 'One phase',
  delivers: ['The change.'],
  files: [{ path: 'README.md', status: 'existing' }],
  after: [],
  beyondCode: [],
  satisfies: ['R1'],
};

const PARAGRAPH = 'One phase rewrites the README; acceptance is a green check.';

describe('release plan summary', () => {
  it('the submit schema takes a list and refuses the old string', () => {
    const list = { summary: ['One phase rewrites the README.'], phases: [PHASE] };
    expect(submitReleasePlanSchema.safeParse(list).success).toBe(true);
    const old = { summary: PARAGRAPH, phases: [PHASE] };
    expect(submitReleasePlanSchema.safeParse(old).success).toBe(false);
  });

  it('a plan stored with the old string still reads, as a one-entry list', () => {
    const parsed = storedReleasePlanSchema.parse({ summary: PARAGRAPH, phases: [PHASE] });
    expect(parsed.summary).toEqual([PARAGRAPH]);
  });
});

describe('review comments', () => {
  const oldComment = { id: 'c1', doc: 'design/design.md', sectionId: 'design#approach' };

  it('design review: the submit schema refuses a string comment, the stored one reads it', () => {
    const raw = {
      verdict: 'revise',
      revisionId: 1,
      comments: [{ ...oldComment, comment: PARAGRAPH, kind: 'suggestion' }],
    };
    expect(designReviewVerdictSchema.safeParse(raw).success).toBe(false);
    const parsed = storedDesignReviewVerdictSchema.parse(raw);
    expect(parsed.comments[0]?.comment).toEqual([PARAGRAPH]);
  });

  it('plan review: the submit schema refuses a string comment, the stored one reads it', () => {
    const raw = {
      verdict: 'revise',
      comments: [{ id: 'c1', phaseId: 'P1', comment: PARAGRAPH, kind: 'must_fix' }],
    };
    expect(submitPlanReviewSchema.safeParse(raw).success).toBe(false);
    const parsed = storedPlanReviewSchema.parse(raw);
    expect(parsed.comments[0]?.comment).toEqual([PARAGRAPH]);
  });

  it('a list comment passes through the stored schema unchanged', () => {
    const parsed = storedPlanReviewSchema.parse({
      verdict: 'revise',
      comments: [{ id: 'c1', comment: ['Split P1.', 'Order P2 after P1.'], kind: 'must_fix' }],
    });
    expect(parsed.comments[0]?.comment).toEqual(['Split P1.', 'Order P2 after P1.']);
  });
});

describe('asFacts — raw JSON with no schema in hand', () => {
  it('reads a string, a list, and anything else', () => {
    expect(asFacts(PARAGRAPH)).toEqual([PARAGRAPH]);
    expect(asFacts(['a', 'b'])).toEqual(['a', 'b']);
    expect(asFacts('')).toEqual([]);
    expect(asFacts(null)).toEqual([]);
    expect(asFacts(['a', 3, null])).toEqual(['a']);
  });
});

// The remaining agents' descriptive fields became lists on 2026-09-25
// (lists-not-paragraphs-remaining-agents). Same rule: the submit side takes
// only the list, and every stored reader still reads the string.

const FILE_CHANGE = { filePath: 'src/a.ts', operation: 'modify', isTest: false };

const OLD_DEVELOPER = {
  summary: PARAGRAPH,
  fileChanges: [{ ...FILE_CHANGE, summary: 'Handled the null case.' }],
};

const FINDING = {
  id: 'f1',
  file: 'src/a.ts',
  line: 3,
  quote: 'const x = maybeNull.value;',
  category: 'correctness',
  severity: 'major',
  verification: 'test_fails',
};

describe('developer summaries', () => {
  it('the submit gate refuses the old strings, the stored schema reads them', () => {
    expect(submitFileChangesGateSchema.safeParse(OLD_DEVELOPER).success).toBe(false);
    const parsed = storedFileChangesSchema.parse(OLD_DEVELOPER);
    expect(parsed.summary).toEqual([PARAGRAPH]);
    expect(parsed.fileChanges[0]?.summary).toEqual(['Handled the null case.']);
  });

  it('a list passes through the stored schema unchanged', () => {
    const parsed = storedFileChangesSchema.parse({
      summary: ['Adds x.', 'Tests x.'],
      fileChanges: [{ ...FILE_CHANGE, summary: ['One.', 'Two.'] }],
    });
    expect(parsed.summary).toEqual(['Adds x.', 'Tests x.']);
    expect(parsed.fileChanges[0]?.summary).toEqual(['One.', 'Two.']);
  });
});

describe('code review summary, finding and evidence', () => {
  const old = {
    verdict: 'revise',
    changedLoc: 5,
    summary: PARAGRAPH,
    findings: [{ ...FINDING, finding: 'maybeNull can be null.', evidence: 'a.spec.ts fails' }],
  };

  it('the submit gate refuses the old strings, the stored schema reads them', () => {
    expect(submitCodeReviewGateSchema.safeParse(old).success).toBe(false);
    const parsed = storedCodeReviewSchema.parse(old);
    expect(parsed.summary).toEqual([PARAGRAPH]);
    expect(parsed.findings[0]?.finding).toEqual(['maybeNull can be null.']);
    expect(parsed.findings[0]?.evidence).toEqual(['a.spec.ts fails']);
  });

  it('an absent evidence stays absent', () => {
    const parsed = storedCodeReviewSchema.parse({
      ...old,
      findings: [{ ...FINDING, verification: 'static_confirmed', finding: 'maybeNull.' }],
    });
    expect(parsed.findings[0]?.evidence).toBeUndefined();
  });
});

describe('cr review comments and issue description', () => {
  const old = {
    decision: 'rejected',
    comments: PARAGRAPH,
    issues: [{ severity: 'blocker', description: 'The migration is missing.' }],
  };

  it('the submit gate refuses the old strings, the stored schema reads them', () => {
    expect(submitReviewGateSchema.safeParse(old).success).toBe(false);
    const parsed = storedReviewSchema.parse(old);
    expect(parsed.comments).toEqual([PARAGRAPH]);
    expect(parsed.issues[0]?.description).toEqual(['The migration is missing.']);
  });
});

// The refuter is retired (obligation-list-review-and-scoped-revision 5.5); a past CR's refutation
// record is still read through the stored schema.
describe('refutation reason', () => {
  const old = {
    verdicts: [{ findingId: 'f1', outcome: 'refuted', reason: 'The caller validates.' }],
  };

  it('the submit gate refuses the old string, the stored schema reads it', () => {
    expect(submitRefutationGateSchema.safeParse(old).success).toBe(false);
    expect(storedRefutationSchema.parse(old).verdicts[0]?.reason).toEqual([
      'The caller validates.',
    ]);
  });
});

describe('design review must-answer answer', () => {
  const old = {
    verdict: 'approve',
    revisionId: 1,
    mustAnswer: [{ questionId: 'dq-1', answer: 'Yes, one hour is fine.' }],
  };

  it('the submit schema refuses the old string, the stored one reads it', () => {
    expect(designReviewVerdictSchema.safeParse(old).success).toBe(false);
    expect(storedDesignReviewVerdictSchema.parse(old).mustAnswer[0]?.answer).toEqual([
      'Yes, one hour is fine.',
    ]);
  });
});

// A `result.json` a person committed before the deploy is re-validated when
// the reconciler reads it (`deliverables/spec.ts`) and again by the engine's
// finalize path — both through the contract's `storedSchema`.
describe('a result.json committed before the change', () => {
  afterEach(() => {
    resetStructuredContracts();
  });

  it('still validates at finalize, as one-entry lists', () => {
    registerStructuredContract(developerContract);
    const result = structuredSpec(developerContract.id).validate(JSON.stringify(OLD_DEVELOPER));
    expect(result.ok ? result.result.payload?.['summary'] : result.reasons).toEqual([PARAGRAPH]);
  });

  it('every converted contract reads its stored shape through storedSchema', () => {
    for (const contract of [
      developerContract,
      codeReviewContract,
      crReviewContract,
      designReviewContract,
    ]) {
      expect(contract.storedSchema, contract.id).toBeDefined();
    }
    expect(developerContract.storedSchema?.safeParse(OLD_DEVELOPER).success).toBe(true);
    expect(developerContract.schema.safeParse(OLD_DEVELOPER).success).toBe(false);
  });
});
