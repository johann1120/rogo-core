// The pieces of 7.3 on their own (_plans/jev/jev-pilots-implementation.md 7.3, 7.4): the "Still
// open from earlier rounds" block — nothing with no item, at most 20 items each cut at 400
// characters, the section unchanged without it — and `decide:report --side no`, which fits a
// Noul's threshold on P(no) (the ledger's "still open"): its numbers are the yes side's of the same
// answers with P(yes) and the labels flipped, a Choice reads as without it, and without `--side`
// nothing changes.

import { describe, expect, it } from 'vitest';

import { parseDecideReportArgs } from '../../../../scripts/decide-report.js';
import type { DecisionReportRow } from '../../../../src/change-requests/core/decide/ports/DecisionLog.port.js';
import { buildReport, formatReport } from '../../../../src/change-requests/core/decide/report.js';
import type {
  Answer,
  DecisionQuestion,
} from '../../../../src/change-requests/core/decide/types.js';
import { gatePositionOf } from '../../../../src/change-requests/core/gate-history/gate.js';
import { renderGateHistory } from '../../../../src/change-requests/core/gate-history/render.js';
import {
  renderStillOpen,
  STILL_OPEN_ITEM_CHARS,
  STILL_OPEN_MAX_ITEMS,
  type StillOpenItem,
} from '../../../../src/change-requests/core/gate-history/still-open.js';
import { buildGateTrail } from '../../../../src/change-requests/core/gate-history/trail.js';
import {
  DESIGN_GATE,
  DESIGN_OPENING,
  DOCS,
  design,
  designReview,
  file,
  foldersOf,
  resultJson,
} from '../../../_helpers/gate-trail.js';

const item = (n: number, over: Partial<StillOpenItem> = {}): StillOpenItem => ({
  text: `Ask number ${String(n)}.`,
  at: `design#s${String(n)}`,
  weight: 'must_fix',
  reviewer: 'design_review_l2',
  raisedIn: [1],
  pOpen: 0.93,
  ...over,
});

describe('the still-open block', () => {
  it('is nothing with no item', () => {
    expect(renderStillOpen([])).toBeNull();
  });

  it('lists each item with where, who, when and its probability', () => {
    expect(
      renderStillOpen([
        item(1),
        item(2, { weight: null, at: null, raisedIn: [1, 2], reviewer: 'design_review_security' }),
      ]),
    ).toBe(
      [
        '### Still open from earlier rounds',
        'A decision model judged each item below, asked for in an earlier round, as not addressed by the delivery you are reviewing, with the probability it gave. It is a pointer, not a verdict: confirm each one in the delivery. An item not listed here was not judged still open, which is not the same as judged addressed — check every earlier item as usual.',
        '- [must_fix] design#s1 — Ask number 1. (raised by design_review_l2 in cycle 1; judged still open, 0.93)',
        '- Ask number 2. (raised by design_review_security in cycles 1, 2; judged still open, 0.93)',
      ].join('\n'),
    );
  });

  it('lists at most 20 items, each cut at 400 characters', () => {
    const long = 'x'.repeat(STILL_OPEN_ITEM_CHARS + 50);
    const text = renderStillOpen(
      Array.from({ length: STILL_OPEN_MAX_ITEMS + 3 }, (_, i) =>
        item(i + 1, i === 0 ? { text: long } : {}),
      ),
    );
    const lines = (text ?? '').split('\n').filter((l) => l.startsWith('- '));
    expect(lines).toHaveLength(STILL_OPEN_MAX_ITEMS);
    // The block's last line is `andMore`'s (_plans/one-citation-reader-and-shared-helpers.md 5.1).
    expect((text ?? '').split('\n').at(-1)).toBe('… and 3 more');
    expect(lines[0]).toContain(`${'x'.repeat(STILL_OPEN_ITEM_CHARS - 1)}…`);
    expect(lines[0]).not.toContain('x'.repeat(STILL_OPEN_ITEM_CHARS));
  });

  it('leaves the section as it is when absent or empty, and closes it when present', () => {
    const position = gatePositionOf(`${DESIGN_GATE}--design_review_l2/cycle-2`, 'design_review_l2');
    if (position === null) throw new Error('no position');
    const trail = buildGateTrail(
      position,
      foldersOf([
        file(DESIGN_OPENING, 1, 'result.json', resultJson(design(['Retry.'], 'Sender')), 100),
        file(
          `${DESIGN_GATE}--design_review_l2`,
          1,
          'result.json',
          resultJson(
            designReview('revise', [
              { id: 'c1', sectionId: 'design#a', comment: ['No bound.'], kind: 'must_fix' },
            ]),
          ),
          110,
        ),
      ]),
    );
    const base = {
      position,
      maxCycles: 3,
      trail,
      crDocsDirRel: DOCS,
      reviewCommentsCarryNewest: false,
      now: null,
    };
    const today = renderGateHistory(base);
    expect(renderGateHistory({ ...base, stillOpen: [] })).toBe(today);
    expect(renderGateHistory({ ...base, stillOpen: null })).toBe(today);
    const block = renderStillOpen([item(1)]) ?? '';
    expect(renderGateHistory({ ...base, stillOpen: [item(1)] })).toBe(`${today ?? ''}\n\n${block}`);
  });
});

// Ten answers to the ledger's `addressed`, oldest first: P(yes) and whether the label said yes.
const ADDRESSED: DecisionQuestion = { id: 'addressed', kind: 'noul', instructions: 'Addressed?' };
const CASES: readonly [number, boolean][] = [
  [0.05, false],
  [0.1, false],
  [0.08, false],
  [0.3, true],
  [0.9, true],
  [0.12, false],
  [0.95, true],
  [0.07, false],
  [0.6, true],
  [0.2, false],
  [0.04, false],
  [0.85, true],
];

function rows(flip: boolean): DecisionReportRow[] {
  return CASES.map(([pYes, label], i) => {
    const answer: Answer = { kind: 'noul', pYes: flip ? 1 - pYes : pYes };
    const createdAt = new Date(Date.UTC(2026, 9, 9, 10, i));
    return {
      row: {
        id: `d${String(i)}`,
        purpose: 'gate_comment_addressed',
        questionVersion: 1,
        mode: 'shadow',
        subject: { kind: 'ledger', key: `k${String(i)}` },
        clientId: null,
        customerId: null,
        repositoryId: null,
        changeRequestId: null,
        correlationId: null,
        questions: [ADDRESSED],
        stateSummary: '',
        state: null,
        createdAt,
        outcome: 'ok',
        model: 'typesafe/jev-1.13.0',
        provider: 'typesafe',
        modelEntryId: 'e-jev',
        modelVersion: 'jev-1.13.0',
        attempts: [],
        answers: { addressed: answer },
        tokensInput: 0,
        durationMs: 1,
        costUsd: 0,
        completedAt: createdAt,
      },
      labels: [
        {
          decisionId: `d${String(i)}`,
          questionId: 'addressed',
          source: 'outcome',
          value: flip ? !label : label,
          labelledBy: 'outcome:gate-passed',
          labelledAt: createdAt,
        },
      ],
    };
  });
}

describe('decide:report --side no', () => {
  it('is the yes side of the same answers flipped, its statistic P(no)', () => {
    const no = buildReport('gate_comment_addressed', rows(false), { target: 0.5, side: 'no' });
    const flipped = buildReport('gate_comment_addressed', rows(true), { target: 0.5 });
    const [q] = no.questions;
    const [f] = flipped.questions;
    expect(q?.statistic).toBe('p_no');
    expect(f?.statistic).toBe('p_yes');
    expect(q?.sources).toEqual(f?.sources);
    const outcome = q?.sources.find((s) => s.source === 'outcome');
    expect(outcome?.threshold.kind).toBe('fitted');
    // Every "not addressed" scores above every "addressed" on P(no).
    expect(outcome?.auroc).toBe(1);
    expect(formatReport(no)).toContain('  addressed (noul, p_no) — n 12');
  });

  it('without it, or on the yes side, nothing changes', () => {
    const plain = buildReport('gate_comment_addressed', rows(false), { target: 0.5 });
    expect(
      buildReport('gate_comment_addressed', rows(false), { target: 0.5, side: 'yes' }),
    ).toEqual(plain);
    expect(plain.questions[0]?.statistic).toBe('p_yes');
  });

  it('takes --side yes or no, and nothing else', () => {
    expect(parseDecideReportArgs(['gate_comment_addressed', '--side', 'no'])).toEqual({
      purpose: 'gate_comment_addressed',
      since: null,
      target: 0.95,
      side: 'no',
    });
    expect(parseDecideReportArgs(['gate_comment_addressed'])).not.toHaveProperty('side');
    expect(() => parseDecideReportArgs(['gate_comment_addressed', '--side', 'maybe'])).toThrow(
      /--side is yes or no/,
    );
  });
});
