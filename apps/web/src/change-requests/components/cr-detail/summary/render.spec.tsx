// @vitest-environment jsdom
// Every piece of the summary module drawn at least once on a fixture (_plans/activity-view-rework/
// implementation-plan.md 1.3): each layout (layouts.tsx) for each moment, Layout A (minimal.tsx)
// per activity, every picture (pictures.tsx), the blocks (blocks.tsx) and a round tab (rounds.tsx).
// And the golden rule on an empty record: no line renders from an empty field.

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { StepRoundRecords } from '@/change-requests/lib/runTree';
import { record } from '@/shared/lib/__fixtures__/snapshot';
import { CODE_REVIEW, DESIGN_REVIEW, designGateRuns, PHASE } from '../__fixtures__/designGateRuns';
import { REVIEW, twoRounds } from '../__fixtures__/stepCardRounds';
import {
  CODE_GATE,
  codeFixSnapshot,
  fixingReview,
  CODE_REVIEW as PHASE_CODE_REVIEW,
  PHASE_ID,
} from '../review/__fixtures__/developerReviewAndFix';
import { contextOf, designCheckpoints, everyActivity } from './__fixtures__/everyActivity';
import { Document, KeyFacts } from './blocks';
import { digestOf, type Visual } from './digest';
import { agreedLayout, type LayoutId, type Live, renderLayout } from './layouts';
import { summaryFor } from './minimal';
import { type Moment, stepViewOf } from './model';
import { Picture } from './pictures';
import { RoundTab } from './rounds';

// Mermaid is loaded on demand in the browser; the picture's own frame is what is under test.
vi.mock('@/change-requests/components/high-level-design/MermaidView', () => ({
  MermaidView: ({ source }: { readonly source: string }) => <pre>{source}</pre>,
}));

afterEach(cleanup);

// What a summary returns is a node, not always an element: drawn inside a plain block.
const draw = (node: ReactNode) => render(<div>{node}</div>);

// A code review seat made a rejection, with the asks the api serves for it.
const rejected = (seat: StepRoundRecords['records'][number]) =>
  seat.record.activityType === 'code_review_l2'
    ? {
        ...seat,
        record: {
          ...seat.record,
          outputData: { decision: 'rejected', summary: '1 finding.' },
          reviewAsks: [
            {
              at: 'src/rollout.ts:64',
              anchor: 'src/rollout.ts',
              file: 'src/rollout.ts',
              weight: 'blocking',
              id: 'F1',
              rank: 'blocker' as const,
              facts: ['The fixed-reason diagnostic is absent.', 'It logs the raw error.'],
              evidence: [],
            },
          ],
        },
      }
    : seat;

const ACTIVITIES = [
  'design_triage',
  'solution_architect',
  'detailed_design',
  'test_determination',
  'release_planner',
  'phase_planner',
  'developer',
  'local_verification',
  'code_review_l2',
  'cr_reviewer',
  'remote_ci',
  'phase_committer',
  'phase_closer',
  'preview_deploy',
  'integration_review',
  'cr_closer',
  'something_else',
];
const MOMENTS: readonly Moment[] = ['before', 'during', 'after'];
const LAYOUTS: readonly Exclude<LayoutId, 'minimal'>[] = [
  'document',
  'briefing',
  'visual',
  'story',
  'live',
];

const LIVE: Live = {
  now: 'Reading the plan',
  duration: '2m 3s',
  rounds: 2,
  stages: [
    { label: 'Reading', count: 3 },
    { label: 'Changing', count: 1 },
  ],
  feed: ['Read plan.yaml', 'Edited api/export.ts'],
};
const QUIET: Live = { now: null, duration: null, rounds: 1, stages: [], feed: [] };

// The golden rule, as a reader sees it: no line, item, heading, answer or link with nothing in
// it, and nothing that reads as a missing value.
const LINES = 'p, li, dd, dt, h3, h4, a, figcaption, pre';
function expectNoEmptyLine(container: HTMLElement): void {
  for (const el of container.querySelectorAll(LINES)) {
    const text = el.textContent.trim();
    expect(text, `<${el.tagName.toLowerCase()}> renders nothing`).not.toBe('');
    expect(text, `<${el.tagName.toLowerCase()}> ends on an empty field`).not.toMatch(/[:—]$/);
  }
  expect(container.textContent).not.toMatch(/undefined|null|NaN|\[object Object\]/);
}

describe('the layouts, per activity and moment (layouts.tsx)', () => {
  const snap = everyActivity();
  it.each(ACTIVITIES)('%s: every layout draws at every moment', (t) => {
    const d = digestOf(contextOf(snap, t));
    for (const id of LAYOUTS) {
      for (const moment of MOMENTS) {
        const { container, unmount } = draw(renderLayout(id, d, moment, LIVE));
        expectNoEmptyLine(container);
        unmount();
      }
    }
  });

  it('after: the headline and what it made; before: what it works from', () => {
    const d = digestOf(contextOf(snap, 'developer'));
    draw(renderLayout('document', d, 'after', LIVE));
    expect(screen.getByText('Changed 2 files')).toBeTruthy();
    cleanup();
    draw(renderLayout('live', d, 'before', LIVE));
    expect(screen.getByText('Files expected to change')).toBeTruthy();
    cleanup();
    draw(renderLayout('live', d, 'during', LIVE));
    expect(screen.getByText('Edited api/export.ts')).toBeTruthy();
    expect(screen.getByText('Running for 2m 3s')).toBeTruthy();
  });

  it('agreedLayout: while running every step is G; reviews of every level share a row', () => {
    expect(agreedLayout('developer', 'during')).toBe('live');
    expect(agreedLayout('design_review_l2', 'after')).toBe(agreedLayout('design_review', 'after'));
    expect(agreedLayout('something_else', 'after')).toBe('minimal');
  });
});

describe('Layout A (minimal.tsx), per activity and moment', () => {
  const snap = everyActivity();
  it.each(ACTIVITIES)('%s draws, or says nothing', (t) => {
    for (const moment of MOMENTS) {
      const { container, unmount } = draw(summaryFor(moment, contextOf(snap, t)));
      expectNoEmptyLine(container);
      unmount();
    }
  });

  it('the test decision: what was decided, then the new, strengthened and untested cases', () => {
    draw(summaryFor('after', contextOf(snap, 'test_determination')));
    expect(
      screen.getByText('1 new test, 1 strengthened, 1 already covered, 1 shown without a test'),
    ).toBeTruthy();
    expect(screen.getByText('The export test already shows the rows.')).toBeTruthy();
    expect(screen.getByText('New tests')).toBeTruthy();
    expect(screen.getByText('api/export.spec.ts')).toBeTruthy();
    expect(screen.getByText('streams the rows: Asserts the UTF-8 byte order mark.')).toBeTruthy();
    expect(screen.getByText('Read the button file.')).toBeTruthy();
  });

  it('the test decision with nothing new says no new tests are needed', () => {
    const reuse = record({
      id: 'reuse-only',
      activityType: 'test_determination',
      outputData: {
        payload: {
          summary: ['Existing tests show it.'],
          cases: [{ id: 'T1', action: 'reuse', spec: 'a.spec.ts', title: 'works' }],
        },
      },
    });
    draw(summaryFor('after', contextOf(snap, 'test_determination', reuse)));
    expect(screen.getByText('No new tests needed: 1 already covered')).toBeTruthy();
  });

  it('a review’s forecast: what the round before asked to be fixed', () => {
    const ctx = contextOf(snap, 'code_review_l2', null);
    draw(summaryFor('before', ctx));
    expect(screen.getByText('Checks first that these were fixed')).toBeTruthy();
    expect(screen.getByText('Handle an empty table.')).toBeTruthy();
  });
});

describe('the golden rule on an empty record', () => {
  const bare = everyActivity({ crActivityRecords: [], phases: [] });
  it.each(ACTIVITIES)('%s: no layout, no Layout A, no line from an empty field', (t) => {
    const ctx = {
      ...contextOf(bare, t, null),
      record: record({ id: 'e', activityType: t, outputData: {} }),
    };
    const d = digestOf(ctx);
    for (const moment of MOMENTS) {
      for (const id of LAYOUTS) {
        const { container, unmount } = draw(renderLayout(id, d, moment, QUIET));
        expectNoEmptyLine(container);
        unmount();
      }
      const { container, unmount } = draw(summaryFor(moment, ctx));
      expectNoEmptyLine(container);
      // A record that said nothing has no Layout A after it ran: no outcome claimed from it.
      if (moment === 'after') expect(container.textContent).toBe('');
      unmount();
    }
  });
});

// No line stands in for what is not there (plan 4.5): no "comes later" box, no "known once it
// runs" answer, no "the steps before it" — a field with nothing in it is left out.
describe('the golden rule: nothing shown to fill space', () => {
  const snap = everyActivity();
  const FILLER = /What it makes appears here|Known once it runs|The steps before it|Started from/;

  it('a review with nothing it started from tells no "Started from" beat', () => {
    expect(agreedLayout('cr_reviewer', 'after')).toBe('story');
    const d = { ...digestOf(contextOf(snap, 'cr_reviewer')), expected: [] };
    expect(d.headline).not.toBeNull();
    const { container } = draw(renderLayout('story', d, 'after', QUIET));
    expect(container.textContent).not.toMatch(FILLER);
    expect(screen.getByText('Did')).toBeTruthy();
    expect(screen.getByText('Made')).toBeTruthy();
    expectNoEmptyLine(container);
  });

  it('a story with what it started from still lists it', () => {
    const d = {
      ...digestOf(contextOf(snap, 'cr_reviewer')),
      expected: [{ key: null, text: 'The export streams.' }],
    };
    draw(renderLayout('story', d, 'after', QUIET));
    expect(screen.getByText('Started from')).toBeTruthy();
    expect(screen.getByText('The export streams.')).toBeTruthy();
  });

  it('B before it runs, with nothing known in advance, draws nothing', () => {
    expect(agreedLayout('detailed_design', 'before')).toBe('document');
    const made = digestOf(contextOf(snap, 'detailed_design'));
    // What it will make is on the digest, but nothing it works from is known yet.
    expect(made.docs.length + made.actual.length).toBeGreaterThan(0);
    const { container } = draw(
      renderLayout('document', { ...made, expected: [] }, 'before', QUIET),
    );
    expect(container.textContent).toBe('');
  });

  it('B before it runs shows what it works from, and no box for the rest', () => {
    const d = {
      ...digestOf(contextOf(snap, 'detailed_design')),
      expected: [{ key: null, text: 'The approved design.' }],
    };
    const { container } = draw(renderLayout('document', d, 'before', QUIET));
    expect(screen.getByText('The approved design.')).toBeTruthy();
    expect(container.textContent).not.toMatch(FILLER);
  });

  it('D before it runs leaves out every question nothing is known about yet', () => {
    expect(agreedLayout('solution_architect', 'before')).toBe('briefing');
    const d = {
      ...digestOf(contextOf(snap, 'solution_architect')),
      questions: [
        { q: 'What will it change?', a: 'The exporter.', before: 'The export path.' },
        { q: 'Is it risky?', a: 'No.', before: null },
        { q: 'Who reviews it?', a: 'The design review.' },
      ],
    };
    const { container } = draw(renderLayout('briefing', d, 'before', QUIET));
    expect(screen.getByText('What will it change?')).toBeTruthy();
    expect(screen.getByText('The export path.')).toBeTruthy();
    expect(screen.queryByText('Is it risky?')).toBeNull();
    expect(screen.queryByText('Who reviews it?')).toBeNull();
    expect(container.textContent).not.toMatch(FILLER);
    expectNoEmptyLine(container);
  });

  it('D before it runs with no question answered in advance draws nothing', () => {
    const d = {
      ...digestOf(contextOf(snap, 'solution_architect')),
      questions: [{ q: 'Is it risky?', a: 'No.', before: null }],
    };
    const { container } = draw(renderLayout('briefing', d, 'before', QUIET));
    expect(container.textContent).toBe('');
  });

  it('no layout at any moment, on any activity, fills space', () => {
    for (const t of ACTIVITIES) {
      const full = digestOf(contextOf(snap, t));
      const d = {
        ...full,
        expected: [],
        questions: full.questions.map((q) => ({ ...q, before: null })),
      };
      for (const id of LAYOUTS) {
        for (const moment of MOMENTS) {
          const { container, unmount } = draw(renderLayout(id, d, moment, QUIET));
          expect(container.textContent, `${t} · ${id} · ${moment}`).not.toMatch(FILLER);
          unmount();
        }
      }
    }
  });
});

describe('the pictures (pictures.tsx)', () => {
  const snap = everyActivity();
  const visuals: Visual[] = ACTIVITIES.flatMap((t) => {
    const d = digestOf(contextOf(snap, t));
    return [d.visual, d.expectedVisual ?? null].filter((v): v is Visual => v !== null);
  });

  it('every kind of picture is on the fixture', () => {
    expect(new Set(visuals.map((v) => v.kind))).toEqual(
      new Set(['scale', 'design', 'areas', 'track', 'files', 'checks', 'dots', 'link']),
    );
  });

  it.each(['drawn', 'ghost'])('each draws, %s', (how) => {
    for (const v of visuals) {
      const { container, unmount } = render(<Picture v={v} ghost={how === 'ghost'} />);
      expect(container.textContent.trim()).not.toBe('');
      expectNoEmptyLine(container);
      unmount();
    }
  });

  it('the design: its views by kind, its parts named, its diagram', () => {
    const d = digestOf(contextOf(snap, 'solution_architect'));
    if (d.visual === null) throw new Error('no design picture');
    render(<Picture v={d.visual} />);
    expect(screen.getAllByText('Exporter').length).toBeGreaterThan(0);
    expect(screen.getByText('graph TD; A-->B')).toBeTruthy();
  });
});

describe('the blocks (blocks.tsx) not drawn by a layout above', () => {
  it('a document and a handful of facts', () => {
    render(
      <>
        <Document source={'# The design\n\nStream the rows.'} />
        <KeyFacts items={[{ label: 'Took', value: '2m' }]} />
        <KeyFacts items={[]} />
      </>,
    );
    expect(screen.getByText('Stream the rows.')).toBeTruthy();
    expect(screen.getByText('Took')).toBeTruthy();
  });
});

describe('a round tab (rounds.tsx)', () => {
  it('a review round: why, its verdict, then fixed / still open / new', () => {
    const snap = twoRounds();
    const view = stepViewOf(snap, { step: DESIGN_REVIEW, activityType: REVIEW, phaseId: null });
    const { container } = render(
      <RoundTab
        rounds={view.rounds}
        activityType={REVIEW}
        phaseId={null}
        gateExhaustions={[]}
        index={1}
      />,
    );
    expect(screen.getByText('Why this round')).toBeTruthy();
    expect(screen.getByText('Round 2 of 2: Done')).toBeTruthy();
    expect(screen.getByText('No longer raised · 0')).toBeTruthy();
    expectNoEmptyLine(container);
  });

  it('the first round shows no comparison; a later one lists what ran since the round before', () => {
    const snap = designGateRuns();
    const view = stepViewOf(snap, {
      step: CODE_REVIEW,
      activityType: 'code_review_l2',
      phaseId: PHASE,
    });
    const props = {
      rounds: view.rounds,
      activityType: 'code_review_l2',
      phaseId: PHASE,
      gateExhaustions: [],
    };
    render(<RoundTab {...props} index={0} />);
    expect(screen.queryByText(/Fixed ·/)).toBeNull();
    cleanup();
    render(<RoundTab {...props} index={1} />);
    expect(screen.getByText('Since round 1')).toBeTruthy();
    expect(screen.getByText('Fixed · 0')).toBeTruthy();
  });

  it('a first round that sent the work back lists what it sent it back for', () => {
    const view = stepViewOf(designGateRuns(), {
      step: CODE_REVIEW,
      activityType: 'code_review_l2',
      phaseId: PHASE,
    });
    const rounds = view.rounds.map((round, i) =>
      i === 0 ? { ...round, records: round.records.map((seat) => rejected(seat)) } : round,
    );
    const props = { rounds, activityType: 'code_review_l2', phaseId: PHASE, gateExhaustions: [] };
    const { container } = render(<RoundTab {...props} index={0} />);
    expect(screen.getByText('Round 1 of 2: Sent back')).toBeTruthy();
    expect(screen.getByText('Sent back for · 1')).toBeTruthy();
    expect(screen.getByText('The fixed-reason diagnostic is absent.')).toBeTruthy();
    expect(screen.getByText('It logs the raw error.')).toBeTruthy();
    expect(screen.getByText('src/rollout.ts:64')).toBeTruthy();
    expectNoEmptyLine(container);
    cleanup();
    // Round 2 raised nothing: round 1's finding reads as fixed.
    render(<RoundTab {...props} index={1} />);
    expect(screen.getByText('Fixed · 1')).toBeTruthy();
    expect(screen.getByText('The fixed-reason diagnostic is absent.')).toBeTruthy();
  });

  it('a round with no record of the type shown draws nothing', () => {
    const view = stepViewOf(twoRounds(), {
      step: DESIGN_REVIEW,
      activityType: REVIEW,
      phaseId: null,
    });
    const { container } = render(
      <RoundTab
        rounds={view.rounds}
        activityType="developer"
        phaseId={null}
        gateExhaustions={[]}
        index={0}
      />,
    );
    expect(container.textContent).toBe('');
  });
});

// The design review's two rounds as a round tab is given them.
function reviewProps() {
  const view = stepViewOf(twoRounds(), {
    step: DESIGN_REVIEW,
    activityType: REVIEW,
    phaseId: null,
  });
  return { rounds: view.rounds, activityType: REVIEW, phaseId: null, gateExhaustions: [] };
}

describe('a round tab as a checkpoint (rounds.tsx, CheckpointView.tsx — 5.9)', () => {
  it('a later round: its checkpoint, the diff folded away, and the concerns by key', () => {
    const gate = designCheckpoints(['arch-1', 'arch-2'], [['dr-1'], ['dr-2']]);
    const { container } = render(
      <RoundTab {...reviewProps()} gateCheckpoints={[gate]} index={1} />,
    );
    const checkpoint = screen.getByTestId('checkpoint');
    expect(checkpoint.dataset['round']).toBe('2');
    expect(checkpoint.textContent).toContain('Checkpoint 2');
    // The diff is closed until asked for; each part's values are folded inside it again.
    const diff = screen.getByTestId<HTMLDetailsElement>('checkpoint-diff');
    expect(diff.open).toBe(false);
    expect(diff.textContent).toContain(
      'Since checkpoint 1: 1 changed · 1 added · 1 removed · 1 unchanged',
    );
    expect(screen.getAllByTestId('checkpoint-part').map((li) => li.dataset['change'])).toEqual([
      'changed',
      'added',
      'removed',
    ]);
    expect(
      screen.getAllByTestId('checkpoint-part-values').every((d) => !(d as HTMLDetailsElement).open),
    ).toBe(true);
    expect(screen.getAllByTestId('checkpoint-part').at(0)?.textContent).toContain(
      'The retry writes once, under the request id.',
    );
    // Closed by the reviewer's own row; still open, derived; and the new one.
    const closed = screen.getByTestId('concerns-closed');
    expect(closed.textContent).toContain('Closed · 1');
    expect(closed.textContent).toContain('The risks part misses risk#1.');
    expect(closed.textContent).toContain('The request id is the key.');
    expect(within(closed).getByTestId('concern-status').dataset['source']).toBe('reviewer');
    const open = screen.getByTestId('concerns-open');
    expect(open.textContent).toContain('Still open · 1');
    expect(within(open).getByTestId('concern-status').dataset['source']).toBe('derived');
    expect(open.textContent).toContain('derived');
    expect(screen.getByTestId('concerns-new').textContent).toContain('New · 1');
    // The words-based comparison is not drawn beside it.
    expect(screen.queryByText(/No longer raised|Fixed ·/)).toBeNull();
    expectNoEmptyLine(container);
  });

  it('opening the diff shows each part’s before and after', () => {
    const gate = designCheckpoints(['arch-1', 'arch-2'], [['dr-1'], ['dr-2']]);
    render(<RoundTab {...reviewProps()} gateCheckpoints={[gate]} index={1} />);
    const values = screen.getAllByTestId('checkpoint-part-values').at(0);
    if (values === undefined) throw new Error('no part values');
    fireEvent.click(within(values).getByText('Before and after'));
    expect(values.textContent).toContain('The retry may write twice.');
    expect(values.textContent).toContain('The retry writes once, under the request id.');
  });

  it('a first round that sent the work back: the first delivery, and the concerns it raised', () => {
    const gate = designCheckpoints(['arch-1', 'arch-2'], [['dr-1'], ['dr-2']]);
    const base = reviewProps();
    const rounds = base.rounds.map((round, i) =>
      i === 0
        ? {
            ...round,
            records: round.records.map((seat) => ({
              ...seat,
              record: { ...seat.record, outputData: { decision: 'rejected' } },
            })),
          }
        : round,
    );
    const { container } = render(
      <RoundTab {...base} rounds={rounds} gateCheckpoints={[gate]} index={0} />,
    );
    expect(screen.getByTestId('checkpoint').textContent).toContain(
      'The first delivery: every part is reviewed.',
    );
    expect(screen.queryByTestId('checkpoint-diff')).toBeNull();
    expect(screen.getByTestId('concerns-raised').textContent).toContain('Sent back for · 2');
    expectNoEmptyLine(container);
  });

  it('a round not reviewed yet keeps the round before’s concerns open, awaiting review', () => {
    const gate = designCheckpoints(['arch-1', 'dr-2'], [['dr-1'], []]);
    render(<RoundTab {...reviewProps()} gateCheckpoints={[gate]} index={1} />);
    expect(screen.getByTestId('concerns-closed').textContent).toContain('Not reviewed yet.');
    expect(
      within(screen.getByTestId('concerns-open'))
        .getAllByTestId('concern-status')
        .map((pill) => pill.dataset['status']),
    ).toEqual(['pending', 'pending']);
  });

  it('a snapshot with no checkpoints reads as before', () => {
    render(<RoundTab {...reviewProps()} index={1} />);
    expect(screen.queryByTestId('checkpoint')).toBeNull();
    expect(screen.getByText('No longer raised · 0')).toBeTruthy();
  });
});

describe('a review that fixed the code (Layout A)', () => {
  const fixed = codeFixSnapshot({ second: null });
  const ctxOf = (shown: ReturnType<typeof fixingReview> | null) => ({
    snapshot: fixed,
    step: stepViewOf(fixed, {
      step: CODE_GATE,
      activityType: PHASE_CODE_REVIEW,
      phaseId: PHASE_ID,
    }),
    record: shown,
  });

  it('after it: corrected, what it fixed, and who reviews next', () => {
    draw(summaryFor('after', ctxOf(fixingReview())));
    const outcome = screen.getByTestId('summary-outcome');
    expect(outcome.textContent).toContain('Corrected by the reviewer');
    expect(outcome.textContent).toContain('A different reviewer checks the revision next.');
    expect(screen.getByText('What the reviewer fixed')).toBeTruthy();
    expect(screen.getByText('A spec covers the third try.')).toBeTruthy();
  });

  it('before the next one: it checks first what the reviewer fixed', () => {
    draw(summaryFor('before', ctxOf(null)));
    expect(screen.getByText('Checks first that these were fixed')).toBeTruthy();
    expect(screen.getByText('The retry gave up after one failure.')).toBeTruthy();
  });
});
