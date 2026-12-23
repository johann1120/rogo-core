// The review contracts' consolidate mode (_plans/review-panels.md 1.1, 1.3, 1.4):
//
//   - each review contract's `reviewAsks` gives every ask its payload's id, unique within the
//     payload and the same on every read, and its rank on the `severity.md` scale — legacy
//     payloads read through `storedSchema` included; a final review's issues numbered `i1`, …
//     when they came without ids, the same way on the submit path and on a stored read;
//   - an ask read out of prose has neither, so it is never an item;
//   - no contract declares the mode any more: a review runs one reviewer
//     (obligation-list-review-and-scoped-revision 5.2), and its member renderings went with it.

import { submitReviewGateSchema } from '@rogo/api-schemas';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { codeReviewContract } from '../../../src/change-requests/core/activities/code-review/index.js';
import type { CrReviewGateContext } from '../../../src/change-requests/core/activities/cr-reviewer/gate.js';
import { crReviewContract } from '../../../src/change-requests/core/activities/cr-reviewer/index.js';
import { advertisedCrReviewSchema } from '../../../src/change-requests/core/activities/cr-reviewer/server-filled.js';
import { designReviewContract } from '../../../src/change-requests/core/activities/design-review/index.js';
import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import { planReviewContract } from '../../../src/change-requests/core/activities/plan-review/index.js';
import { proseAsk } from '../../../src/change-requests/core/decide/gate-ledger/items.js';
import type { StructuredContract } from '../../../src/change-requests/core/structured-contract/contract.js';
import {
  listStructuredContracts,
  resetStructuredContracts,
} from '../../../src/change-requests/core/structured-contract/registry.js';

const NONE = { refutedIds: new Set<string>() };

const CR_CTX: CrReviewGateContext = {
  attestation: { producers: [], pathExists: null },
  adoptedAssumptions: [],
};

// Every ask's id and rank, read through the contract's stored schema as a stored payload is.
function idsAndRanks(
  contract: StructuredContract,
  raw: unknown,
  refutedIds: ReadonlySet<string> = new Set(),
): { id: string | null; rank: string | null; weight: string | null }[] {
  const payload = (contract.storedSchema ?? contract.schema).parse(raw);
  return (contract.reviewAsks?.(payload, { refutedIds }) ?? []).map((ask) => ({
    id: ask.id,
    rank: ask.rank,
    weight: ask.weight,
  }));
}

function uniqueIds(asks: { id: string | null }[]): boolean {
  const ids = asks.map((ask) => ask.id);
  return ids.every((id) => id !== null) && new Set(ids).size === ids.length;
}

// ── fixtures ────────────────────────────────────────────────────────────────

const DESIGN = {
  verdict: 'revise',
  revisionId: 2,
  conditions: [
    { id: 'cond-1', condition: 'Backfill runs before the cutover.', checkAt: 'planning' },
  ],
  comments: [
    {
      id: 'c1',
      doc: 'design/design.md',
      sectionId: 'design#approach',
      comment: ['The retry has no ceiling.'],
      kind: 'must_fix',
      conditionId: 'cond-1',
    },
    {
      id: 'c2',
      doc: 'design/design.md',
      sectionId: 'design#data',
      comment: ['Which table owns the counter?'],
      kind: 'question',
    },
    {
      id: 'c3',
      doc: 'design/design.md',
      sectionId: 'design#naming',
      comment: ['Call it RetryBudget.'],
      kind: 'suggestion',
    },
  ],
  mustAnswer: [{ questionId: 'dq-1', answer: ['One hour is fine.'] }],
  documentConformance: [
    { documentId: 'rule.retries', status: 'holds', locator: 'design/design.md' },
  ],
  upstreamConformance: [
    { documentId: 'rule.retries', activityType: 'solution_architect', assessment: 'confirmed' },
  ],
};

// The same verdict as stored before `comment` and `answer` became lists.
const DESIGN_LEGACY = {
  ...DESIGN,
  comments: DESIGN.comments.map((c) => ({ ...c, comment: c.comment.join(' ') })),
  mustAnswer: [{ questionId: 'dq-1', answer: 'One hour is fine.' }],
};

const PLAN = {
  verdict: 'revise',
  comments: [
    { id: 'p1', phaseId: 'P2', comment: ['P2 cannot be verified alone.'], kind: 'must_fix' },
    { id: 'p2', comment: ['Is the backfill its own phase?'], kind: 'question' },
    { id: 'p3', phaseId: 'P1', comment: ['Name P1 after its slice.'], kind: 'suggestion' },
  ],
  acceptedOutOfScope: [{ id: 'R4', reason: 'Reporting is a later change request.' }],
};

function finding(id: string, severity: string, line: number) {
  return {
    id,
    file: 'src/retry.ts',
    line,
    quote: 'for (;;) { await attempt(); }',
    finding: [`Finding ${id}.`],
    category: 'correctness',
    severity,
    verification: 'static_confirmed',
    evidence: ['Read the loop.'],
  };
}

const CODE = {
  verdict: 'revise',
  findings: [
    finding('f1', 'blocking', 14),
    finding('f2', 'major', 20),
    finding('f3', 'minor', 31),
    finding('f4', 'nit', 40),
  ],
  suppressedNitCount: 2,
  summary: ['The retry loop never ends.'],
};

const CODE_LEGACY = {
  ...CODE,
  summary: 'The retry loop never ends.',
  findings: CODE.findings.map((f) => ({ ...f, finding: f.finding.join(' ') })),
};

const CR_NO_IDS = {
  decision: 'rejected',
  comments: ['Merge blocked.'],
  issues: [
    { severity: 'blocker', description: ['The migration is missing.'] },
    { severity: 'major', description: ['No test for the empty path.'] },
    { severity: 'minor', description: ['A redundant branch.'] },
    { severity: 'note', description: ['The flag reads well.'] },
  ],
};

// ── reviewAsks: ids and ranks ───────────────────────────────────────────────

describe('design_review@1 asks', () => {
  it('keep their comment ids and rank must_fix as blocker, question as major', () => {
    expect(idsAndRanks(designReviewContract, DESIGN)).toEqual([
      { id: 'c1', rank: 'blocker', weight: 'must_fix' },
      { id: 'c2', rank: 'major', weight: 'question' },
    ]);
  });

  it('are the same on every read, unique, and the same for the legacy shape', () => {
    const first = idsAndRanks(designReviewContract, DESIGN);
    expect(idsAndRanks(designReviewContract, DESIGN)).toEqual(first);
    expect(idsAndRanks(designReviewContract, DESIGN_LEGACY)).toEqual(first);
    expect(uniqueIds(first)).toBe(true);
  });
});

describe('plan_review@1 asks', () => {
  it('keep their comment ids and rank must_fix as blocker, question as major', () => {
    expect(idsAndRanks(planReviewContract, PLAN)).toEqual([
      { id: 'p1', rank: 'blocker', weight: 'must_fix' },
      { id: 'p2', rank: 'major', weight: 'question' },
    ]);
  });

  it('are the same on every read, and unique', () => {
    const first = idsAndRanks(planReviewContract, PLAN);
    expect(idsAndRanks(planReviewContract, PLAN)).toEqual(first);
    expect(uniqueIds(first)).toBe(true);
  });
});

describe('code_review@1 asks', () => {
  it('keep their finding ids and map blocking/major/minor/nit onto the scale', () => {
    expect(idsAndRanks(codeReviewContract, CODE)).toEqual([
      { id: 'f1', rank: 'blocker', weight: 'blocking' },
      { id: 'f2', rank: 'major', weight: 'major' },
      { id: 'f3', rank: 'minor', weight: 'minor' },
      { id: 'f4', rank: 'note', weight: 'nit' },
    ]);
  });

  it('are the same on every read, unique, and the same for the legacy shape', () => {
    const first = idsAndRanks(codeReviewContract, CODE);
    expect(idsAndRanks(codeReviewContract, CODE)).toEqual(first);
    expect(idsAndRanks(codeReviewContract, CODE_LEGACY)).toEqual(first);
    expect(uniqueIds(first)).toBe(true);
  });

  it('still leave out a finding the refuter killed — the ledger reads them so', () => {
    expect(idsAndRanks(codeReviewContract, CODE, new Set(['f2'])).map((ask) => ask.id)).toEqual([
      'f1',
      'f3',
      'f4',
    ]);
  });
});

describe('cr_review@1 asks', () => {
  it('number issues sent without ids by position, ranked by their own severity', () => {
    expect(idsAndRanks(crReviewContract, CR_NO_IDS)).toEqual([
      { id: 'i1', rank: 'blocker', weight: 'blocker' },
      { id: 'i2', rank: 'major', weight: 'major' },
      { id: 'i3', rank: 'minor', weight: 'minor' },
      { id: 'i4', rank: 'note', weight: 'note' },
    ]);
  });

  it('give the same ids on a payload read without the stored filler', () => {
    const asks = crReviewContract.reviewAsks?.(crReviewContract.schema.parse(CR_NO_IDS), NONE);
    expect(asks?.map((ask) => ask.id)).toEqual(['i1', 'i2', 'i3', 'i4']);
  });

  it('keep an id that was sent, and number the rest around it', () => {
    const raw = {
      ...CR_NO_IDS,
      issues: [
        { ...CR_NO_IDS.issues[0], id: 'i2' },
        CR_NO_IDS.issues[1],
        { ...CR_NO_IDS.issues[2], id: 'migration' },
        CR_NO_IDS.issues[3],
      ],
    };
    const asks = idsAndRanks(crReviewContract, raw);
    expect(asks.map((ask) => ask.id)).toEqual(['i2', 'i3', 'migration', 'i4']);
    expect(uniqueIds(asks)).toBe(true);
  });

  it('renumber an empty or repeated id, keeping the first holder', () => {
    const raw = {
      ...CR_NO_IDS,
      issues: [
        { ...CR_NO_IDS.issues[0], id: 'x' },
        { ...CR_NO_IDS.issues[1], id: 'x' },
        { ...CR_NO_IDS.issues[2], id: '  ' },
        CR_NO_IDS.issues[3],
      ],
    };
    const asks = idsAndRanks(crReviewContract, raw);
    expect(asks.map((ask) => ask.id)).toEqual(['x', 'i2', 'i3', 'i4']);
  });

  it('read the same on every read, through the legacy shape too', () => {
    const legacy = {
      decision: 'rejected',
      comments: 'Merge blocked.',
      issues: CR_NO_IDS.issues.map((issue) => ({ ...issue, description: issue.description[0] })),
    };
    const first = idsAndRanks(crReviewContract, CR_NO_IDS);
    expect(idsAndRanks(crReviewContract, CR_NO_IDS)).toEqual(first);
    expect(idsAndRanks(crReviewContract, legacy)).toEqual(first);
  });
});

describe('cr_review@1 issue ids on the submit path', () => {
  it('normalise fills the ids the stored read would', () => {
    const normalised = crReviewContract.normalise?.(CR_NO_IDS, CR_CTX);
    const submitted = crReviewContract.schema.parse(normalised);
    const stored = crReviewContract.storedSchema?.parse(CR_NO_IDS);
    expect(submitted.issues.map((issue) => issue.id)).toEqual(['i1', 'i2', 'i3', 'i4']);
    expect(stored?.issues.map((issue) => issue.id)).toEqual(['i1', 'i2', 'i3', 'i4']);
  });

  it('normalise leaves what is not an issues list for the schema to refuse', () => {
    const odd = { decision: 'rejected', comments: ['x'], issues: 'a paragraph' };
    expect(crReviewContract.normalise?.(odd, CR_CTX)).toEqual(odd);
  });

  it('the advertised shape asks for no issue id', () => {
    const issue = advertisedCrReviewSchema.shape.issues.unwrap().element;
    expect(Object.keys(issue.shape)).not.toContain('id');
    expect(Object.keys(submitReviewGateSchema.shape.issues.unwrap().element.shape)).toContain('id');
  });

  it("a person's one-click rejection carries the id the filler would give it", () => {
    const built = crReviewContract.humanPayload?.({ outcome: 'rejected', comments: 'No.' });
    expect(built?.issues.map((issue) => issue.id)).toEqual(['i1']);
    expect(crReviewContract.storedSchema?.parse(built).issues[0]?.id).toBe('i1');
  });
});

describe('an ask read out of prose', () => {
  it('has no id and no rank', () => {
    expect(proseAsk('Fix the retry.')).toMatchObject({ id: null, rank: null });
  });
});

// ── where the mode is declared ──────────────────────────────────────────────

// A review runs one reviewer (obligation-list-review-and-scoped-revision 5.2): the four review
// contracts dropped their consolidate mode (`panel/review-mode.ts` and its member renderings went),
// and their `reviewAsks` stay for the gate ledger.
describe('no review contract declares a consolidate mode', () => {
  beforeAll(() => {
    resetStructuredContracts();
    registerActivityContracts();
  });

  afterAll(() => {
    resetStructuredContracts();
  });

  it('not the four reviews: only the two designs and the test determination', () => {
    expect(
      listStructuredContracts()
        .filter((contract) => contract.consolidate !== undefined)
        .map((contract) => contract.id)
        .toSorted((a, b) => a.localeCompare(b)),
    ).toEqual(['detailed_design@1', 'solution_design@1', 'test_determination@1']);
  });

  it('the four reviews still name their asks', () => {
    for (const contract of [designReviewContract, planReviewContract, codeReviewContract]) {
      expect(typeof contract.reviewAsks, contract.id).toBe('function');
    }
    expect(typeof crReviewContract.reviewAsks).toBe('function');
  });
});
