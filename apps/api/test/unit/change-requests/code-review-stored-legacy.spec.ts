// A code review stored with `split_required` and `changedLoc` — the review window's verdict and
// the reviewer's line count (cr-throughput-review-and-verification, Phase 0.2). The submit schema
// loses both in Phase 1; records of CRs already run still carry them, and their history must keep
// reading. Every assertion here goes through a STORED-record path — `storedCodeReviewSchema`, the
// committed `result.json`'s deliverable spec, the gate history, the review protocol's lookup —
// never the submit schema, so this spec stays green, unchanged, across Phase 1.

import { storedCodeReviewSchema } from '@rogo/api-schemas';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import { getDeliverableSpec } from '../../../src/change-requests/core/deliverables/index.js';
import {
  buildGateTrail,
  gatePositionOf,
  renderGateHistory,
  type StepFolder,
} from '../../../src/change-requests/core/gate-history/index.js';
import { resetStructuredContracts } from '../../../src/change-requests/core/structured-contract/index.js';
import { protocolContractLookup } from '../../../src/change-requests/core/structured-contract/protocol-lookup.js';
import { doerReviewerCodeReviewsOf } from '../../fixtures/behaviour-baseline/doer-reviewer/pins.js';
import { capturedCrs } from '../../fixtures/behaviour-baseline/doer-reviewer/records.js';
import { pinnedJson } from '../../fixtures/behaviour-baseline/pinned.js';

beforeAll(() => {
  resetStructuredContracts();
  registerActivityContracts();
});

afterAll(() => {
  resetStructuredContracts();
});

const PHASE_GATE = 'phase-1--default-phase-2';
const OPENING_DEV = 'phase-1--default-phase-1--developer';
const DOCS = '_rogo/change-requests/CR-4-scroll';

const FINDING = {
  id: 'f1',
  file: 'apps/web/src/page.tsx',
  line: 12,
  quote: 'const height = measure(container);',
  finding: ['The height is read before the container mounts.'],
  category: 'correctness',
  severity: 'major',
  verification: 'static_confirmed',
};

// As prod CR-4's phase-1 reviews stored it: past the window, so `split_required`, with the
// reviewer's own line count.
const STORED = {
  verdict: 'split_required',
  changedLoc: 1900,
  findings: [FINDING],
  suppressedNitCount: 0,
  summary: ['1900 changed lines is past the review window.', 'Split the phase.'],
};

// The same record from before `summary`, `finding` and `evidence` became lists.
const STORED_STRINGS = {
  verdict: 'split_required',
  changedLoc: 1900,
  findings: [{ ...FINDING, finding: 'The height is read before the container mounts.' }],
  summary: '1900 changed lines is past the review window.',
};

function json(stepId: string, cycle: number, at: number, payload: unknown): StepFolder {
  return {
    stepId,
    cycle,
    files: [{ name: 'result.json', content: JSON.stringify(payload), committedAt: at }],
  };
}

function trail(review: unknown): StepFolder[] {
  return [
    json(OPENING_DEV, 1, 100, {
      summary: ['Fixed the scroll height.'],
      fileChanges: [
        { filePath: 'apps/web/src/page.tsx', operation: 'modify', isTest: false, summary: ['x'] },
      ],
    }),
    json(`${PHASE_GATE}--code_review_l2`, 1, 110, review),
  ];
}

function history(review: unknown, stepKey: string, activityType: string): string | null {
  const position = gatePositionOf(stepKey, activityType);
  if (position === null) throw new Error(`no gate position for ${stepKey}`);
  return renderGateHistory({
    position,
    maxCycles: 3,
    trail: buildGateTrail(position, trail(review)),
    crDocsDirRel: DOCS,
    reviewCommentsCarryNewest: activityType === 'developer',
    now: null,
  });
}

describe('a code review stored with split_required and changedLoc', () => {
  it('parses through the stored schema, keeping the split verdict and its finding', () => {
    const parsed = storedCodeReviewSchema.safeParse(STORED);
    expect(parsed.success).toBe(true);
    expect(parsed.data?.verdict).toBe('split_required');
    expect(parsed.data?.summary).toEqual(STORED.summary);
    expect(parsed.data?.findings.map((f) => f.id)).toEqual(['f1']);
  });

  it('parses the pre-list shape too, each string as one fact', () => {
    const parsed = storedCodeReviewSchema.safeParse(STORED_STRINGS);
    expect(parsed.success).toBe(true);
    expect(parsed.data?.verdict).toBe('split_required');
    expect(parsed.data?.summary).toEqual(['1900 changed lines is past the review window.']);
    expect(parsed.data?.findings[0]?.finding).toEqual([
      'The height is read before the container mounts.',
    ]);
  });

  it('a committed result.json reads as a valid delivery and a rejection', () => {
    const spec = getDeliverableSpec('code_review_l2');
    for (const payload of [STORED, STORED_STRINGS]) {
      const validation = spec.validate(JSON.stringify(payload));
      expect(validation.ok).toBe(true);
      if (!validation.ok) continue;
      expect(validation.result.outcome).toBe('rejected');
      expect(validation.result.payload?.['verdict']).toBe('split_required');
    }
  });

  // The finding line is the contract's own digest: a payload its stored schema refused would
  // fall back to the generic digest, which has the verdict word and no findings.
  it('renders in the developer’s gate history with the split label and its finding', () => {
    const text = history(STORED, `${PHASE_GATE}--developer/cycle-2`, 'developer');
    expect(text).toContain('code_review_l2: SPLIT_REQUIRED\n');
    expect(text).toContain(
      '- [major] apps/web/src/page.tsx:12 — The height is read before the container mounts.',
    );
  });

  it('renders in the next reviewer’s gate history in full', () => {
    for (const payload of [STORED, STORED_STRINGS]) {
      const text = history(payload, `${PHASE_GATE}--code_review_l2/cycle-2`, 'code_review_l2');
      expect(text).toContain('code_review_l2: SPLIT_REQUIRED\n');
      expect(text).toContain(
        '- [major] apps/web/src/page.tsx:12 (correctness, static_confirmed)\n' +
          '    The height is read before the container mounts.',
      );
    }
  });

  it('is read by the review protocol’s history lookup, not dropped', () => {
    const lookup = protocolContractLookup('code_review@1');
    expect(lookup).not.toBeNull();
    const read = lookup?.readPayload(STORED) as { verdict?: unknown } | null | undefined;
    expect(read?.verdict).toBe('split_required');
  });
});

// Real code reviews of every level (plan-review-on-the-shared-doer-reviewer-base 0.4), captured
// from the copy of prod (`behaviour-baseline/doer-reviewer/`): each through the same stored-record
// paths — the stored schema, the committed `result.json`'s deliverable spec, the protocol's lookup
// — and the gate history the next developer and the next reviewer would be shown over the gate's
// captured trail, under the CR's own workflow definition. Pinned under
// `doer-reviewer/pinned/code-review/`; a moved file is listed in the phase that moves it.
describe('real code reviews of every level, as stored', () => {
  for (const cr of capturedCrs()) {
    if (!cr.records.some((record) => record.activityType.startsWith('code_review_l'))) continue;
    it(`cr-${String(cr.crNumber)}`, () => {
      pinnedJson(
        `doer-reviewer/pinned/code-review/cr-${String(cr.crNumber)}.json`,
        doerReviewerCodeReviewsOf(cr),
      );
    });
  }

  it('every level reads through the stored schema and as a valid delivery', () => {
    const levels = capturedCrs().flatMap((cr) =>
      Object.entries(doerReviewerCodeReviewsOf(cr)).map(([name, read]) => {
        const { storedSchema, deliverable } = read as {
          storedSchema: { verdict?: string };
          deliverable: { outcome?: string };
        };
        return [name.split('.')[0], storedSchema.verdict ?? null, deliverable.outcome ?? null];
      }),
    );
    expect(levels.map(([level]) => level)).toEqual(
      expect.arrayContaining(['code_review_l1', 'code_review_l2', 'code_review_l3']),
    );
    expect(levels.filter(([, verdict, outcome]) => verdict === null || outcome === null)).toEqual(
      [],
    );
  });
});
