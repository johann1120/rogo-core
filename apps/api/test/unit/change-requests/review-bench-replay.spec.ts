// The replay bench's pure half (verified-review-cycle 5.10, `scripts/review-bench/replay.ts`), on
// CR-14's recorded detailed-design gate: the pairs it replays, the gate's history it rebuilds and
// the checkpoint brief the reviewer of N+1 is shown from it, where the next recorded round's
// findings land, and how a replayed review is scored against that round.

/* eslint-disable security/detect-non-literal-fs-filename -- the corpus fixture's own files */

import { readFileSync } from 'node:fs';
import path from 'node:path';

import { beforeAll, describe, expect, it } from 'vitest';
import type { CorpusDesign, CorpusFinding } from '../../../scripts/review-bench/corpus.js';
import {
  flipsOf,
  type ReplayPair,
  readReplayedReview,
  recordedFindingsOf,
  replayBriefOf,
  replayDeliveriesOf,
  replayFailedListOf,
  replayPairsOf,
  scoreReplayRun,
  storedDetailOf,
  storedReviewOf,
} from '../../../scripts/review-bench/replay.js';
import { DEFAULT_CORPUS, parseBenchArgs } from '../../../scripts/review-bench.js';
import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import { owedClosedRowsOf } from '../../../src/change-requests/core/review-protocol/closed-rows.js';

const CORPUS = JSON.parse(readFileSync(path.join(DEFAULT_CORPUS, 'corpus.json'), 'utf8')) as {
  designs: CorpusDesign[];
  findings: CorpusFinding[];
};

function delivered(id: string): { payload: unknown; markdown: string } {
  const design = CORPUS.designs.find((candidate) => candidate.id === id);
  if (design === undefined) throw new Error(`no corpus design ${id}`);
  const raw = JSON.parse(readFileSync(path.join(DEFAULT_CORPUS, design.files.result), 'utf8'));
  return {
    payload: storedDetailOf(raw as Record<string, unknown>),
    markdown: readFileSync(path.join(DEFAULT_CORPUS, design.files.design), 'utf8'),
  };
}

// CR-14's recorded round-1 L3 review (`behaviour-baseline/cr-14`).
const REVIEW_1 = JSON.parse(
  readFileSync(
    path.join(
      DEFAULT_CORPUS,
      '..',
      'behaviour-baseline',
      'cr-14',
      'detailed_design_review_l3.cycle-1.result.json',
    ),
    'utf8',
  ),
) as Record<string, unknown>;

beforeAll(() => {
  registerActivityContracts();
});

function cr14(): {
  pair: ReplayPair;
  deliveries: ReturnType<typeof replayDeliveriesOf>;
  next: { payload: unknown; markdown: string };
} {
  const [pair] = replayPairsOf(CORPUS, ['CR-14']);
  if (pair === undefined) throw new Error('no CR-14 pair');
  const base = delivered(pair.base.id);
  const next = delivered(pair.next.id);
  const review = storedReviewOf(REVIEW_1);
  const failedList = replayFailedListOf(review, { payload: base.payload, recordId: 'dd1' });
  const deliveries = replayDeliveriesOf({
    base: { recordId: 'dd1', payload: base.payload },
    review: { recordId: 'r1', payload: review, failedList },
    next: { recordId: 'dd2', payload: next.payload },
  });
  return { pair, deliveries, next };
}

describe('the replay pairs (5.10)', () => {
  it('pairs each revise with the delivery it revised: CR-14 1→2, CR-15 1→2 and 2→3', () => {
    const pairs = replayPairsOf(CORPUS, ['CR-14', 'CR-15']);
    expect(pairs.map((pair) => `${pair.base.id}→${pair.next.id}`)).toEqual([
      'cr15-dd1→cr15-dd2',
      'cr15-dd2→cr15-dd3',
      'cr14-dd1→cr14-dd2',
    ]);
    // CR-15's cycle 5 is a redo's opening delivery, not a revise of cycle 4.
    expect(pairs.some((pair) => pair.next.id === 'cr15-dd5')).toBe(false);
    const cr14Pair = pairs.at(2);
    expect(cr14Pair?.recorded.map((finding) => finding.id)).toEqual(['cr14-r2-c1', 'cr14-r2-c2']);
  });

  it('parses --replay without --check', () => {
    expect(parseBenchArgs(['--', '--replay', '--runs', '2'])).toMatchObject({
      replay: true,
      runs: 2,
    });
    expect(() => parseBenchArgs([])).toThrow(/--check|--replay/);
  });
});

describe("CR-14's round 2, rebuilt", () => {
  it('stamps the round-1 failed list and briefs the reviewer of N+1 with its rows and the diff', () => {
    const { deliveries } = cr14();
    const rows = owedClosedRowsOf(
      deliveries,
      { activityType: 'detailed_design_review_l3', memberKey: null },
      2,
    );
    // The four disputes of the recorded round-1 send-back, each a row to answer.
    expect(rows?.map((row) => row.obligationId)).toEqual([
      'check.harness-change#10',
      'check.side-effects#3',
      'check.side-effects#4',
      'check.side-effects#6',
    ]);
    const briefs = replayBriefOf(deliveries);
    const brief = briefs.checkpoint;
    expect(brief?.text).toContain('## Checkpoint review (round 2)');
    // The reviewer's run is given it beside its cycle brief, as the gatherer gives it.
    expect(briefs.context?.checkpoint).toBe(brief?.text);
    expect(brief?.rows).toHaveLength(4);
    expect(brief?.open.length).toBeGreaterThan(0);
    expect(brief?.open.every((part) => part.reason !== 'cited_code_changed')).toBe(true);
  });

  it('locates the next round’s findings on N+1 by their evidence line', () => {
    const { pair, deliveries, next } = cr14();
    const brief = replayBriefOf(deliveries).checkpoint;
    const open = (brief?.open ?? []).map((part) => part.part);
    const recorded = recordedFindingsOf({
      pair,
      next: { recordId: 'dd2', ...next },
      anchors: new Map(),
      open,
    });
    // cr14-r2-c1: rewritten for round 1 (dd2:226) — a fix-introduced finding in a changed part.
    const fix = recorded.find((finding) => finding.id === 'cr14-r2-c1');
    expect(fix).toMatchObject({ origin: 'new_from_fix', where: 'evidence' });
    expect(fix?.parts.length).toBeGreaterThan(0);
    expect(fix?.inOpenPart).toBe(true);
  });
});

describe('scoring a replayed review', () => {
  it('counts a fix-introduced finding caught, a row against the next round, and a false flag', () => {
    const { pair, deliveries, next } = cr14();
    const brief = replayBriefOf(deliveries).checkpoint;
    const open = (brief?.open ?? []).map((part) => part.part);
    const rows = brief?.rows ?? [];
    const recorded = recordedFindingsOf({
      pair,
      next: { recordId: 'dd2', ...next },
      anchors: new Map(),
      open,
    });
    const fix = recorded.find((finding) => finding.id === 'cr14-r2-c1');
    const unchanged = 'summary';
    const answer = {
      verdict: 'revise',
      closedRows: rows.map((row) => ({
        id: row.id,
        status: row.obligationId === 'check.side-effects#4' ? 'not_closed' : 'closed',
        evidence: ['detailed-design.md:1'],
      })),
      comments: [
        {
          id: 'c1',
          kind: 'must_fix',
          obligationId: 'check.side-effects#4',
          target: fix?.parts[0],
          sectionId: 'detailed-design#narrative',
        },
        {
          id: 'c2',
          kind: 'must_fix',
          obligationId: 'check.x#1',
          target: unchanged,
          sectionId: 'detailed-design#summary',
        },
        { id: 'c3', kind: 'suggestion', sectionId: 'detailed-design#summary' },
      ],
    };
    const review = readReplayedReview(answer, { recordId: 'dd2', payload: next.payload }, open);
    const score = scoreReplayRun({ rows, recorded, review });
    expect(score.fixIntroduced).toEqual([
      { id: 'cr14-r2-c1', inOpenPart: true, caught: true, by: 'c1' },
    ]);
    // side-effects#4 and harness-change#10 were raised again in round 2: those rows stay open.
    const byObligation = new Map(score.rows.map((row) => [row.obligationId, row]));
    expect(byObligation.get('check.side-effects#4')).toMatchObject({
      expected: 'not_closed',
      agrees: true,
    });
    expect(byObligation.get('check.harness-change#10')).toMatchObject({
      expected: 'not_closed',
      agrees: false,
    });
    expect(byObligation.get('check.side-effects#3')).toMatchObject({
      expected: 'closed',
      agrees: true,
    });
    // The summary did not change between the checkpoints: a finding there is a false flag.
    expect(open).not.toContain('summary');
    expect(score.falseFlags.map((finding) => finding.id)).toEqual(['c2']);
    // An unparsed reply scores nothing caught, every row missing.
    const none = scoreReplayRun({ rows, recorded, review: null });
    expect(none.parsed).toBe(false);
    expect(none.rows.every((row) => row.answered === 'missing')).toBe(true);
    expect(flipsOf([score, none], [review, null]).rows).toHaveLength(rows.length);
  });
});
