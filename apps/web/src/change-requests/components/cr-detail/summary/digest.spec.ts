// The digest per activity (_plans/activity-view-rework/implementation-plan.md 1.3): what each
// step's Summary says, read from its own record and from upstream as of that record — and nothing
// from an empty one (the golden rule: no line renders from an empty field).

import { describe, expect, it } from 'vitest';

import { record } from '@/shared/lib/__fixtures__/snapshot';
import type { ActivityRecordRow, CrSnapshot } from '../../../lib/snapshotTypes';
import {
  CODE_GATE,
  CODE_REVIEW,
  codeFixSnapshot,
  FIX_SUMMARY,
  fixingReview,
  handoffReview,
  handoffSnapshot,
  independentApproval,
  PHASE_ID,
  unplaced,
} from '../review/__fixtures__/developerReviewAndFix';
import {
  DESIGN_GATE,
  REVIEW,
  reviewAndFixSnapshot,
  reviewOne,
} from '../review/__fixtures__/reviewAndFix';
import { contextOf, everyActivity } from './__fixtures__/everyActivity';
import { type Digest, digestOf } from './digest';
import { stepViewOf } from './model';

const snap = everyActivity();
const digest = (activityType: string): Digest => digestOf(contextOf(snap, activityType));
const texts = (items: readonly { text: string }[]) => items.map((i) => i.text);

describe('digestOf — per activity', () => {
  it('design_triage: the depth, why, the request in its words and its questions', () => {
    const d = digest('design_triage');
    expect(d.headline).toBe('Needs a standard design');
    expect(d.sub).toBe('Touches two areas.');
    expect(texts(d.expected)).toEqual(['Add a CSV export.']);
    expect(d.warnings).toEqual(['Question for you: CSV or JSON?']);
    expect(d.visual).toEqual({
      kind: 'scale',
      steps: ['minimal', 'light', 'standard', 'full', 'deep'],
      at: 2,
    });
  });

  it('solution_architect: its headline, what it works from upstream, its parts and its design', () => {
    const d = digest('solution_architect');
    expect(d.headline).toBe('People can export their data');
    expect(texts(d.expected)).toEqual([
      'Add a CSV export.',
      'A standard design, as the triage set',
      'Must settle: The encoding.',
    ]);
    expect(texts(d.actual)).toEqual(['Exporter', 'Export button']);
    expect(d.warnings).toEqual(['Not covered: PDF export']);
    expect(d.docs.map((x) => x.title)).toEqual(['Read the full design']);
    if (d.visual?.kind !== 'design') throw new Error('expected the design picture');
    expect(d.visual.views.map((v) => v.kind)).toEqual(['flow', 'wireframe', 'before_after']);
    const flow = d.visual.views[0];
    // The design names its parts P1, P2; a reader knows them by name.
    expect(flow?.kind === 'flow' && flow.actors).toEqual(['Export button', 'Exporter']);
    expect(d.visual.diagrams).toEqual([{ title: 'Flow', mermaid: 'graph TD; A-->B' }]);
  });

  it('detailed_design: its files, set against the parts of the design', () => {
    const d = digest('detailed_design');
    expect(d.headline).toBe('2 files to change');
    expect(texts(d.expected)).toEqual(['Exporter', 'Export button']);
    expect(texts(d.actual)).toEqual(['api/export.ts', 'web/button.tsx']);
    expect(d.visual?.kind).toBe('areas');
  });

  it('release_planner: its phases, set against the detailed design’s files', () => {
    const d = digest('release_planner');
    expect(d.headline).toBe('2 phases');
    expect(texts(d.expected)).toEqual(['api/export.ts', 'web/button.tsx']);
    expect(texts(d.actual)).toEqual(['1. Back end', '2. Button']);
    expect(d.visual).toEqual({
      kind: 'track',
      stops: [
        { title: 'Back end', sub: '1 step' },
        { title: 'Button', sub: '0 steps' },
      ],
    });
  });

  it('phase_planner: its phase of the release plan and the order of work', () => {
    const d = digest('phase_planner');
    expect(d.headline).toBe('Phase 1 of 2: Back end');
    expect(texts(d.actual)).toEqual(['1. Write the exporter']);
  });

  it('developer: the files it changed against the plan, and what it left out', () => {
    const d = digest('developer');
    expect(d.headline).toBe('Changed 2 files');
    expect(texts(d.expected)).toEqual(['api/export.ts']);
    expect(d.warnings).toEqual(['No tests were written', 'Not in the plan: web/stray.ts']);
    expect(d.visual?.kind).toBe('files');
  });

  it('local_verification: how many checks failed', () => {
    const d = digest('local_verification');
    expect(d.headline).toBe('1 of 2 checks failed');
    expect(d.tone).toBe('bad');
    expect(d.visual).toEqual({
      kind: 'checks',
      checks: [
        { name: 'lint', ok: true },
        { name: 'test', ok: false },
      ],
    });
  });

  it('a review: what must change, against the points its producer committed to', () => {
    const d = digest('code_review_l2');
    expect(d.headline).toBe('Sent back: 1 thing must change');
    expect(texts(d.expected)).toEqual(['Streams rows', 'UTF-8 always']);
    expect(texts(d.actual)).toEqual(['Handle an empty table.']);
    expect(d.visual).toEqual({ kind: 'dots', total: 2, bad: 1, label: 'points that failed' });
  });

  it('cr_reviewer: approved for merge', () => {
    expect(digest('cr_reviewer').headline).toBe('Approved for merge');
  });

  it('remote_ci, phase_committer, phase_closer: one line each', () => {
    expect(digest('remote_ci').headline).toBe('CI passed');
    expect(digest('phase_committer').headline).toBe('Work saved');
    const closed = digest('phase_closer');
    expect(closed.headline).toBe('Phase 1 of 2 done');
    expect(closed.visual).toEqual({
      kind: 'track',
      stops: [
        { title: 'Phase 1', sub: 'done' },
        { title: 'Phase 2', sub: null },
      ],
    });
  });

  it('preview_deploy, integration_review, cr_closer: the link, the verdict, the PR', () => {
    const preview = digest('preview_deploy');
    expect(preview.headline).toBe('Ready to try');
    expect(preview.visual).toEqual({
      kind: 'link',
      href: 'https://preview.test/',
      label: 'https://preview.test/',
    });
    const integration = digest('integration_review');
    expect(integration.headline).toBe('Approved');
    expect(integration.sub).toBe('Works on my phone.');
    const closer = digest('cr_closer');
    expect(closer.headline).toBe('Merged');
    expect(closer.visual).toEqual({
      kind: 'link',
      href: 'https://github.com/o/r/pull/7',
      label: 'Open the pull request',
    });
  });

  it('an activity it has no reading for: the first sentence of its summary', () => {
    expect(digest('something_else').headline).toBe('It did a thing.');
  });

  it('remote_ci skipped, phase_committer with nothing to save', () => {
    const ctx = contextOf(snap, 'remote_ci');
    const skipped = record({
      id: 'ci-x',
      activityType: 'remote_ci',
      outputData: { shape: 'auto_approved' },
    });
    expect(digestOf({ ...ctx, record: skipped }).headline).toBe('Skipped: no CI is set up');
    const failed = record({
      id: 'ci-y',
      activityType: 'remote_ci',
      outputData: { decision: 'rejected' },
    });
    expect(digestOf({ ...ctx, record: failed }).headline).toBe('CI failed');
    const nothing = record({
      id: 'commit-x',
      activityType: 'phase_committer',
      outputData: { committed: false },
    });
    expect(digestOf({ ...contextOf(snap, 'phase_committer'), record: nothing }).headline).toBe(
      'Nothing to save',
    );
  });
});

const EVERY = [
  'design_triage',
  'solution_architect',
  'detailed_design',
  'release_planner',
  'phase_planner',
  'developer',
  'local_verification',
  'code_review_l2',
  'design_review',
  'plan_review',
  'cr_reviewer',
  'remote_ci',
  'phase_committer',
  'phase_closer',
  'preview_deploy',
  'integration_review',
  'cr_closer',
  'something_else',
];

describe('digestOf — the golden rule: nothing from an empty field', () => {
  // A record that ran and said nothing; upstream said nothing either.
  const bare = everyActivity({ crActivityRecords: [], phases: [] });

  it.each(EVERY)('%s, on an empty record: no headline that claims anything, no blank line', (t) => {
    const empty = record({ id: `empty-${t}`, activityType: t, outputData: {} });
    const d = digestOf({ ...contextOf(bare, t, null), record: empty });
    // Only the steps whose headline is a fact about the step itself may speak.
    if (t !== 'phase_closer') expect(d.headline).toBeNull();
    for (const item of [...d.expected, ...d.actual, ...(d.brief ?? []).flatMap((b) => b.items)]) {
      expect(item.text.trim()).not.toBe('');
    }
    for (const w of d.warnings) expect(w).not.toMatch(/:\s*$/);
    if (t !== 'phase_closer') expect(d.visual).toBeNull();
    // The record answered nothing; before it ran, only the request's own title is known.
    for (const q of d.questions) {
      expect(['', 'A request']).toContain(q.a.trim());
      expect([null, 'A request']).toContain(q.before);
    }
  });
});

const codeReview = (of: CrSnapshot, shown: ActivityRecordRow | null) =>
  digestOf({
    snapshot: of,
    step: stepViewOf(of, { step: CODE_GATE, activityType: CODE_REVIEW, phaseId: PHASE_ID }),
    record: shown,
  });

describe('digestOf — a review and its fix', () => {
  it('a fix: what it changed and who reviews next', () => {
    const d = codeReview(codeFixSnapshot({ second: null }), fixingReview());
    expect(d.headline).toBe('Corrected by the reviewer');
    expect(d.tone).toBe('neutral');
    expect(d.sub).toBe('It approved nothing. A different reviewer checks the revision next.');
    expect(d.actualTitle).toBe('What the reviewer fixed');
    expect(texts(d.actual)).toEqual(FIX_SUMMARY);
  });

  it('the next review checks first what the reviewer fixed, until it has its own verdict', () => {
    const running = unplaced(
      independentApproval({ status: 'in_progress', outputData: null, completedAt: null }),
    );
    const d = codeReview(codeFixSnapshot({ second: running }), running);
    expect(d.expectedTitle).toBe('Checks first that these were fixed');
    expect(texts(d.expected)).toEqual(FIX_SUMMARY);
    const done = codeReview(codeFixSnapshot(), independentApproval());
    expect(done.headline).toBe('Approved');
    expect(done.expectedTitle).toBe('Will check the code against');
  });

  it('a handoff reads as before', () => {
    const d = codeReview(handoffSnapshot(), handoffReview());
    expect(d.headline).toBe('Sent back: 0 things must change');
    expect(d.expectedTitle).toBe('Will check the code against');
  });

  it('a corrected design names the parts that changed', () => {
    const of = reviewAndFixSnapshot();
    const d = digestOf({
      snapshot: of,
      step: stepViewOf(of, { step: DESIGN_GATE, activityType: REVIEW, phaseId: null }),
      record: reviewOne(),
    });
    expect(d.headline).toBe('Corrected by the reviewer');
    expect(d.sub).toMatch(/^It approved nothing\. .+ reviews the revision in turn 2\.$/);
    expect(texts(d.actual)).toContain('src/backoff.ts added');
  });
});
