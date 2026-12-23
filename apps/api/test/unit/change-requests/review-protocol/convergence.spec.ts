// The convergence rule's counting and its stable concern id (verified-review-cycle 8.1, 8.2).

import { describe, expect, it } from 'vitest';
import {
  concernIdOfEntry,
  concernKeyOfEntry,
  normaliseToHold,
} from '../../../../src/change-requests/core/review-protocol/concern-key.js';
import {
  type ConvergenceFix,
  convergenceDecisionOf,
  fixesOfDelivery,
  renderConvergenceQuestion,
  roundProgressOf,
} from '../../../../src/change-requests/core/review-protocol/convergence.js';
import type { FailedEntry } from '../../../../src/change-requests/core/review-protocol/failed-list.js';
import { failedEntryId } from '../../../../src/change-requests/core/review-protocol/failed-list.js';
import { findingOrigin } from '../../../../src/change-requests/core/review-protocol/finding-projection.js';

type ReviewerEntry = Extract<FailedEntry, { source: 'reviewer' }>;

function finding(
  obligationId: string,
  target: string | undefined,
  toHold: string | null,
  extra: Partial<ReviewerEntry> = {},
): ReviewerEntry {
  return {
    source: 'reviewer',
    reviewer: 'detailed_design_review_l2',
    producer: 'detailed_design',
    obligationId,
    ledgerDigest: null,
    deliveryRecordId: null,
    reason: `${obligationId} does not hold`,
    toHold,
    anchor: null,
    findingId: null,
    ...(target === undefined ? {} : { target }),
    ...extra,
  };
}

const REVIEWER = 'detailed_design_review_l2';

function verdict(rows: { id: string; status: 'closed' | 'not_closed' }[] = []) {
  return {
    validator: REVIEWER,
    outputData: {
      decision: 'rejected',
      payload: { closedRows: rows.map((row) => ({ ...row, evidence: ['P1'] })) },
    },
  };
}

function fixing(entries: readonly ReviewerEntry[], indexes: readonly number[]): ConvergenceFix[] {
  return indexes.flatMap((index) => {
    const entry = entries.at(index);
    if (entry === undefined) return [];
    return [
      {
        part: entry.target ?? 'payload',
        entries: [failedEntryId(entry, index)],
        reason: 'fixed it',
      },
    ];
  });
}

describe('normaliseToHold — the toHold component of a concern id', () => {
  it('ignores whitespace, letter case and markdown', () => {
    const plain = normaliseToHold('the retry names its backoff and its cap');
    expect(normaliseToHold('  The **retry**   names its `backoff`\n and its _cap_.  ')).toBe(plain);
    expect(normaliseToHold('- The retry names its [backoff](#backoff) and its cap')).toBe(plain);
    expect(normaliseToHold('## The retry names its *backoff* and its ~~cap~~')).toBe(plain);
    expect(normaliseToHold('> The retry names its <b>backoff</b> and its cap;')).toBe(plain);
    expect(normaliseToHold('```\nThe retry names its backoff and its cap\n```')).toBe(plain);
    expect(normaliseToHold('The retry names its backoff and its cap…')).toBe(
      normaliseToHold('the retry names its backoff and its cap...'),
    );
  });

  it('keeps what a toHold asks for: words, identifiers, snake_case', () => {
    expect(normaliseToHold('`failed_list` is read once')).toBe('failed_list is read once');
    expect(normaliseToHold('the cap is 3')).not.toBe(normaliseToHold('the cap is 4'));
    expect(normaliseToHold('foo_bar holds')).not.toBe(normaliseToHold('foobar holds'));
  });

  it('is stable: normalising a normalised text returns it unchanged', () => {
    const samples = [
      '*- nested* list marker under emphasis',
      '# 1. A heading that was a list',
      '“Quoted” — dashed — and `coded`',
      '  __edge__ underscores and snake_case_name.  ',
      '> > deeply quoted',
      '',
    ];
    for (const sample of samples) {
      const once = normaliseToHold(sample);
      expect(normaliseToHold(once), sample).toBe(once);
    }
    expect(normaliseToHold(null)).toBe('');
  });
});

describe('concernIdOfEntry — the stable concern id', () => {
  it('is obligation + target + normalised toHold', () => {
    const a = finding('dd#3', 'P2', 'The retry is **bounded**.');
    const same = finding('dd#3', 'P2', 'the retry is bounded', {
      reviewer: 'detailed_design_review_l3',
      reason: 'other words',
    });
    expect(concernIdOfEntry(a)).toBe(concernIdOfEntry(same));
    expect(concernIdOfEntry(a)).toBe(`${concernKeyOfEntry(a) ?? ''}~the%20retry%20is%20bounded`);
  });

  it('tells two defects under one obligation apart, by target or by toHold', () => {
    const a = finding('dd#3', 'P2', 'the retry is bounded');
    expect(concernIdOfEntry(finding('dd#3', 'P3', 'the retry is bounded'))).not.toBe(
      concernIdOfEntry(a),
    );
    expect(concernIdOfEntry(finding('dd#3', 'P2', 'the cache is invalidated'))).not.toBe(
      concernIdOfEntry(a),
    );
    // The failed entry id does not: both share it (fixes rows and Null revises keep it).
    expect(failedEntryId(finding('dd#3', 'P3', 'x'), 0)).toBe(failedEntryId(a, 0));
  });

  it('keys on obligation + target alone when no toHold is stated', () => {
    const bare = finding('dd#3', 'P2', null);
    expect(concernIdOfEntry(bare)).toBe(concernKeyOfEntry(bare));
    expect(concernIdOfEntry(finding('dd#3', 'P2', '  **.**  '))).toBe(concernKeyOfEntry(bare));
  });

  it('is null for an entry that names no obligation', () => {
    expect(
      concernIdOfEntry({
        source: 'verifier',
        reviewer: 'local_verification',
        recordId: null,
        output: 'x',
        files: [],
      }),
    ).toBeNull();
  });
});

describe('roundProgressOf / convergenceDecisionOf — fixed vs new, and repeats', () => {
  it('tracks a successor as the same unresolved repair, not a closed sibling or a new blocker', () => {
    const first = findingOrigin('review-1', 'local');
    const next = { ...findingOrigin('review-2', 'local'), predecessor: first.id };
    const handed = [finding('dd#1', 'P1', 'Hold A', { origin: first, findingId: 'local' })];
    const raised = [finding('dd#1', 'P1', 'Reworded A', { origin: next, findingId: 'local' })];
    const progress = roundProgressOf({
      round: 2,
      handed,
      raised,
      fixes: fixing(handed, [0]),
      verdicts: [verdict([{ id: first.id, status: 'not_closed' }])],
    });
    expect(progress.fixed).toEqual([]);
    expect(progress.new).toEqual([]);
    expect(progress.open.map((row) => row.id)).toEqual([next.id]);
    expect(progress.repeated.map((row) => row.id)).toEqual([first.id]);
  });

  it('closes only the exact origin with proof; an omitted or unproved sibling remains open', () => {
    const origins = ['one', 'two', 'three'].map((id) => findingOrigin('review', id));
    const handed = origins.map((origin) =>
      finding('dd#1', 'P1', 'Same remedy', { origin, findingId: origin.findingId }),
    );
    const firstId = origins.at(0)?.id;
    const progress = roundProgressOf({
      round: 2,
      handed,
      raised: [],
      fixes: null,
      verdicts: [
        {
          validator: REVIEWER,
          outputData: {
            payload: {
              closedRows: [
                { id: firstId, status: 'closed', evidence: ['P1'] },
                { id: origins.at(1)?.id, status: 'closed', evidence: [] },
              ],
            },
          },
        },
      ],
    });
    expect(progress.fixed.map((row) => row.id)).toEqual([firstId]);
    expect(progress.open.map((row) => row.id)).toEqual(origins.slice(1).map((origin) => origin.id));
    expect(progress.repeated).toEqual([]);
  });

  const a = finding('dd#1', 'P1', 'A holds');
  const b = finding('dd#2', 'P2', 'B holds');
  const c = finding('dd#3', 'P3', 'C holds');
  const handed = [a, b, c];

  it('a first rejection (nothing handed, so 0 fixed) revises as today', () => {
    const progress = roundProgressOf({
      round: 1,
      handed: [],
      fixes: null,
      raised: [a, b],
      verdicts: [verdict()],
    });
    expect(progress).toMatchObject({ handed: 0, fixed: [] });
    expect(progress.new).toHaveLength(2);
    expect(convergenceDecisionOf(progress)).toEqual({ kind: 'revise', because: 'first_rejection' });
  });

  it('new ≥ fixed asks', () => {
    const d = finding('dd#4', 'P4', 'D holds');
    const e = finding('dd#5', 'P5', 'E holds');
    const progress = roundProgressOf({
      round: 2,
      handed,
      fixes: fixing(handed, [0, 1, 2]),
      // a, b closed by their rows; c not raised again, no row: fixed. Two new… and one more.
      raised: [d, e, finding('dd#6', 'P6', 'F holds')],
      verdicts: [
        verdict([
          { id: concernKeyOfEntry(a) ?? '', status: 'closed' },
          { id: concernKeyOfEntry(b) ?? '', status: 'closed' },
        ]),
      ],
    });
    expect(progress.fixed.map((concern) => concern.obligationId)).toEqual(['dd#1', 'dd#2', 'dd#3']);
    expect(progress.new).toHaveLength(3);
    expect(convergenceDecisionOf(progress)).toEqual({ kind: 'ask', because: ['no_progress'] });
  });

  it('more fixed than new revises', () => {
    const progress = roundProgressOf({
      round: 2,
      handed,
      fixes: fixing(handed, [0, 1, 2]),
      raised: [finding('dd#4', 'P4', 'D holds')],
      verdicts: [verdict()],
    });
    expect(progress.fixed).toHaveLength(3);
    expect(progress.new).toHaveLength(1);
    expect(convergenceDecisionOf(progress)).toEqual({ kind: 'revise', because: 'progress' });
  });

  it('an unresolved repeat — raised again after the revise claimed to fix it — asks', () => {
    const progress = roundProgressOf({
      round: 2,
      handed,
      fixes: fixing(handed, [0, 1, 2]),
      // b and c fixed, a raised again in other words: still the same concern.
      raised: [finding('dd#1', 'P1', '**a** holds.', { reason: 'still broken' })],
      verdicts: [verdict([{ id: concernKeyOfEntry(a) ?? '', status: 'not_closed' }])],
    });
    expect(progress.fixed).toHaveLength(2);
    expect(progress.new).toHaveLength(0);
    expect(progress.repeated.map((concern) => concern.obligationId)).toEqual(['dd#1']);
    expect(convergenceDecisionOf(progress)).toEqual({ kind: 'ask', because: ['repeat'] });
  });

  it('a concern raised again that the revise did not claim is open, not a repeat', () => {
    const progress = roundProgressOf({
      round: 2,
      handed,
      fixes: fixing(handed, [1, 2]),
      raised: [a],
      verdicts: [verdict()],
    });
    expect(progress.stillOpen.map((concern) => concern.obligationId)).toEqual(['dd#1']);
    expect(progress.repeated).toEqual([]);
    expect(convergenceDecisionOf(progress)).toEqual({ kind: 'revise', because: 'progress' });
  });

  it('a revise with no fixes rows (a whole resubmit) claimed every entry', () => {
    const progress = roundProgressOf({
      round: 2,
      handed,
      fixes: null,
      raised: [c],
      verdicts: [verdict()],
    });
    expect(progress.repeated.map((concern) => concern.obligationId)).toEqual(['dd#3']);
  });

  it('a different defect on the same obligation (another target or toHold) is not a repeat', () => {
    const otherTarget = finding('dd#1', 'P9', 'A holds');
    const otherToHold = finding('dd#2', 'P2', 'B is logged too');
    const progress = roundProgressOf({
      round: 2,
      handed,
      fixes: fixing(handed, [0, 1, 2]),
      raised: [otherTarget, otherToHold],
      verdicts: [verdict()],
    });
    expect(progress.repeated).toEqual([]);
    expect(progress.fixed).toHaveLength(3);
    expect(progress.new.map((concern) => concern.target)).toEqual(['P9', 'P2']);
    expect(convergenceDecisionOf(progress)).toEqual({ kind: 'revise', because: 'progress' });
  });

  it('a not_closed row keeps a concern open even when nobody raised it again', () => {
    const progress = roundProgressOf({
      round: 2,
      handed: [a],
      fixes: fixing([a], [0]),
      raised: [finding('dd#4', 'P4', 'D')],
      verdicts: [
        verdict([{ id: decodeURIComponent(concernKeyOfEntry(a) ?? ''), status: 'not_closed' }]),
      ],
    });
    expect(progress.fixed).toEqual([]);
    expect(progress.stillOpen).toHaveLength(1);
    expect(convergenceDecisionOf(progress)).toEqual({ kind: 'ask', because: ['no_progress'] });
  });

  it('a row of another reviewer does not answer a concern', () => {
    const progress = roundProgressOf({
      round: 2,
      handed: [a],
      fixes: fixing([a], [0]),
      raised: [],
      verdicts: [
        {
          validator: 'detailed_design_review_l3',
          outputData: {
            payload: {
              closedRows: [{ id: concernKeyOfEntry(a), status: 'not_closed', evidence: [] }],
            },
          },
        },
      ],
    });
    expect(progress.fixed).toHaveLength(1);
  });

  it('a round that closes everything (0 new, 0 open) has nothing to ask', () => {
    const progress = roundProgressOf({
      round: 2,
      handed,
      fixes: fixing(handed, [0, 1, 2]),
      raised: [],
      verdicts: [verdict()],
    });
    expect(progress).toMatchObject({ new: [], open: [] });
    expect(progress.fixed).toHaveLength(3);
    expect(convergenceDecisionOf(progress)).toEqual({ kind: 'closed' });
  });

  it('counts verifier and person entries nowhere', () => {
    const progress = roundProgressOf({
      round: 2,
      handed: [a],
      fixes: null,
      raised: [
        {
          source: 'verifier',
          reviewer: 'local_verification',
          recordId: null,
          output: 'tests failed',
          files: [],
        },
      ],
      verdicts: [],
    });
    expect(progress).toMatchObject({ handed: 1, new: [], open: [] });
    expect(progress.fixed).toHaveLength(1);
    expect(convergenceDecisionOf(progress)).toEqual({ kind: 'closed' });
  });
});

describe('fixesOfDelivery and the question', () => {
  it('reads a revise delivery’s fixes rows off its payload; null for none', () => {
    expect(
      fixesOfDelivery({
        payload: { fixes: [{ part: ' P1 ', entries: ['reviewer:dd:dd#1', 3], reason: 'r' }, 'x'] },
      }),
    ).toEqual([{ part: 'P1', entries: ['reviewer:dd:dd#1'], reason: 'r' }]);
    expect(fixesOfDelivery({ payload: {} })).toBeNull();
    expect(fixesOfDelivery(null)).toBeNull();
  });

  it('names the findings, what was tried and both checkpoints, bounded', () => {
    const a = finding('dd#1', 'P1', 'A holds');
    const fixes = fixing([a], [0]);
    const progress = roundProgressOf({
      round: 2,
      handed: [a],
      fixes,
      raised: [a, finding('dd#2', 'P2', 'B holds')],
      verdicts: [verdict()],
    });
    const decision = convergenceDecisionOf(progress);
    if (decision.kind !== 'ask') throw new Error('expected an ask');
    const text = renderConvergenceQuestion({
      producer: 'detailed_design',
      progress,
      decision,
      fixes,
      checkpoints: { text: 'Checkpoint 1 → checkpoint 2: `P1` changed' },
    });
    expect(text).toContain(
      'The detailed_design review is not converging: round 2 fixed 0 of the 1',
    );
    expect(text).toContain('## Raised again after a revise that claimed to fix it');
    expect(text).toContain('## New this round');
    expect(text).toContain('## What the revise tried');
    expect(text).toContain('Checkpoint 1 → checkpoint 2');
    // The problem only, never an action (_plans/next-actions.md 4.4): the park's offers say that.
    expect(text).not.toMatch(/Resume|override to|or redo/);
    const long = renderConvergenceQuestion({
      producer: 'detailed_design',
      progress,
      decision,
      fixes,
      checkpoints: { text: 'x'.repeat(100_000) },
    });
    expect(long.length).toBeLessThanOrEqual(24_000);
  });
});
