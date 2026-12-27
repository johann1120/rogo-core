// @vitest-environment jsdom
// The obligation ledger (design-review-convergence 7.8): one list between a doer and every
// reviewer of it, on the doer's card and inside each review. A blocking finding means
// "obligation X fails, here is the evidence" — so the page has to show, per obligation, what the
// doer answered and what each reviewer said, disputes first.

import { readFileSync } from 'node:fs';
import path from 'node:path';

import { type ObligationLedger as Ledger, obligationLedgerSchema } from '@rogo/api-schemas';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  definition,
  gateStep,
  panelConsolidator,
  panelMember,
  phase,
  record,
  snapshot,
} from '../../../shared/lib/__fixtures__/snapshot';
import { supersededRecordIds } from '../../lib/provisionalVerdict';
import type { ActivityRecordRow } from '../../lib/snapshotTypes';
import {
  CHECKS_DIGEST,
  checkedDoerRecord,
  DELIVERED_VALIDATION,
  REPLY,
  UNSUPPORTED_SENTENCE,
  VALIDATION_RECORD,
} from './__fixtures__/doerChecks';
import type { ReviewerFailedEntry } from './gateCycleModel';
import {
  DoerObligationLedger,
  DoerObligationsTab,
  type FileAccess,
  ObligationLedger,
  ReviewObligationLedgers,
} from './ObligationLedger';
import {
  doerOf,
  doerRecordsByType,
  producerRecordFor,
  reviewerOf,
  reviewersFor,
} from './obligationLedgerModel';

const DIGEST = 'a1b2c3d4e5f60718';

const LEDGER: Ledger = {
  digest: DIGEST,
  obligations: [
    {
      id: 'check.harness-change#1',
      documentId: 'check.harness-change',
      n: 1,
      text: 'The launch profile names every per-run file.',
      level: 'must',
      evidence: 'quote_line',
      digest: '11111111',
    },
    {
      id: 'check.harness-change#2',
      documentId: 'check.harness-change',
      n: 2,
      text: 'A harness state lives under $DATA_DIR/harness/<id>/.',
      level: 'must',
      evidence: 'quote_line',
      digest: '22222222',
    },
    {
      id: 'std.naming#1',
      documentId: 'std.naming',
      n: 1,
      text: 'Files are kebab-case.',
      level: 'explain',
      evidence: 'cite_file',
      digest: '33333333',
    },
    {
      id: 'arch.layering#1',
      documentId: 'arch.layering',
      n: 1,
      text: 'Layers talk through core ports.',
      level: 'guideline',
      evidence: 'none',
      digest: '44444444',
    },
  ],
};

const ANSWERS = [
  {
    documentId: 'check.harness-change',
    status: 'holds',
    items: [
      {
        n: 1,
        status: 'holds',
        locator: 'harnesses/dsh/launch-profile.ts:12 — files: [settingsFile]',
      },
      { n: 2, status: 'holds', locator: 'harnesses/dsh/launch-profile.ts:30 — stateDir()' },
    ],
  },
  { documentId: 'std.naming', status: 'waived', decisionId: 'DEC-7', reason: 'Legacy folder.' },
];

const ATTESTATIONS = [
  {
    obligationId: 'check.harness-change#1',
    documentId: 'check.harness-change',
    activityType: 'solution_architect',
    assessment: 'confirmed',
  },
  {
    obligationId: 'check.harness-change#2',
    documentId: 'check.harness-change',
    activityType: 'solution_architect',
    assessment: 'disputed',
    reason: 'stateDir() resolves under the worktree, not $DATA_DIR.',
  },
  {
    obligationId: 'std.naming#1',
    documentId: 'std.naming',
    activityType: 'solution_architect',
    assessment: 'confirmed',
  },
];

function doerRecord(over: Partial<ActivityRecordRow> = {}): ActivityRecordRow {
  return record({
    id: 'rec-design',
    activityType: 'solution_architect',
    inputData: { parameters: { cycle: 1 } },
    outputData: {
      shape: 'structured',
      contractId: 'solution_design@1',
      payload: { documentConformance: ANSWERS },
      documentConformance: ANSWERS,
      obligationLedger: LEDGER,
    },
    ...over,
  });
}

function reviewRecord(over: Partial<ActivityRecordRow> = {}): ActivityRecordRow {
  return record({
    id: 'rec-review-ops',
    activityType: 'design_review_ops',
    inputData: { parameters: { cycle: 1, assuranceLevel: 2 } },
    outputData: {
      shape: 'structured',
      contractId: 'design_review@1',
      payload: {
        verdict: 'revise',
        comments: [
          {
            id: 'c2',
            kind: 'must_fix',
            comment: ['State escapes $DATA_DIR on a worktree reset.'],
            obligationId: 'check.harness-change#2',
          },
          { id: 'c3', kind: 'suggestion', comment: ['Name the file.'] },
        ],
        upstreamConformance: ATTESTATIONS,
      },
      upstreamConformance: ATTESTATIONS,
      attestedLedgers: { solution_architect: DIGEST },
    },
    ...over,
  });
}

function designSnapshot(records: ActivityRecordRow[]) {
  return snapshot({
    activities: [
      { activityType: 'solution_architect', displayName: 'Solution Architect' },
      { activityType: 'design_review_ops', displayName: 'Design Review (ops)' },
      { activityType: 'plan_review_l1', displayName: 'Plan Review L1' },
    ],
    workflowDefinition: definition([
      gateStep({
        config: {
          producerActivityType: 'solution_architect',
          validatorActivityTypes: ['design_review_l1'],
          validatorsByLevel: { '2': ['design_review_l2', 'design_review_ops'] },
          maxCycles: 3,
          approvalPolicy: 'all',
          onBlock: 'notify_human',
        },
      }),
    ]),
    crActivityRecords: records,
  });
}

function rowIds(): (string | null)[] {
  return screen.getAllByTestId('obligation-row').map((row) => row.dataset['obligationId'] ?? null);
}

function rowFor(id: string): HTMLElement {
  const row = screen.getAllByTestId('obligation-row').find((r) => r.dataset['obligationId'] === id);
  if (row === undefined) throw new Error(`no row ${id}`);
  return row;
}

// A row's detail is hidden until its chevron opens it (obligation-readability 2.1) — a lookup by
// role sees only what is shown.
function openRow(id: string): HTMLElement {
  const row = rowFor(id);
  fireEvent.click(within(row).getByRole('button', { name: `Show ${id}` }));
  return row;
}

function showFilter(name: RegExp): void {
  fireEvent.click(
    within(screen.getByTestId('obligation-ledger-filter')).getByRole('radio', { name }),
  );
}

afterEach(cleanup);

describe('ObligationLedger', () => {
  function renderLedger(extra: Partial<Parameters<typeof ObligationLedger>[0]> = {}) {
    const doer = doerOf(doerRecord());
    if (doer === null) throw new Error('fixture is a doer');
    const reviewer = reviewerOf(reviewRecord(), 'solution_architect', 'Design Review (ops)');
    return render(<ObligationLedger doer={doer} reviewers={[reviewer]} {...extra} />);
  }

  it('renders one row per obligation with its id, level and text', () => {
    renderLedger();
    expect(screen.getAllByTestId('obligation-row')).toHaveLength(4);
    const row = rowFor('check.harness-change#1');
    expect(row.textContent).toContain('check.harness-change#1');
    expect(within(row).getByTestId('obligation-level').textContent).toBe('must');
    expect(row.textContent).toContain('The launch profile names every per-run file.');
    expect(within(rowFor('std.naming#1')).getByTestId('obligation-level').textContent).toBe(
      'explain',
    );
  });

  it('puts the disputed obligations first, the rest in list order', () => {
    renderLedger();
    expect(rowIds()).toEqual([
      'check.harness-change#2',
      'check.harness-change#1',
      'std.naming#1',
      'arch.layering#1',
    ]);
    expect(rowFor('check.harness-change#2').dataset['disputed']).toBe('true');
  });

  it('counts items, confirmed and disputed in the header, names the digest, and opens on a dispute', () => {
    renderLedger();
    const proof = within(screen.getByLabelText('Obligation coverage'));
    expect(proof.getByText('Citations').nextElementSibling?.textContent).toBe('2/2');
    expect(proof.getByText('Answers').nextElementSibling?.textContent).toBe('3/3');
    expect(proof.getByText('Assessed').nextElementSibling?.textContent).toBe('3/3');
    // Both confirms gave no reason (in-session-doer-validation 11.5): counted, in warning.
    expect(screen.getByTestId('obligation-ledger-counts').textContent).toBe(
      '4 items · 2 confirmed · 1 disputed · 2 confirms with no reason',
    );
    expect(screen.getByTestId('obligation-ledger-no-reason').className).toContain('text-warning');
    expect(screen.getByTestId('obligation-ledger-digest').textContent).toBe(`ledger ${DIGEST}`);
    expect(screen.getByTestId('obligation-ledger').hasAttribute('open')).toBe(true);
  });

  it("shows the doer's answer: evidence, an inherited waiver, and nothing owed on a guideline", () => {
    renderLedger();
    const quoted = within(rowFor('check.harness-change#1')).getByTestId('obligation-locator');
    expect(quoted.textContent).toBe('harnesses/dsh/launch-profile.ts:12 — files: [settingsFile]');
    const waived = rowFor('std.naming#1').textContent;
    expect(waived).toContain('waived');
    expect(waived).toContain('for the whole document');
    expect(waived).toContain('Legacy folder.');
    expect(waived).toContain('decision DEC-7');
    expect(rowFor('arch.layering#1').textContent).toContain('not owed');
  });

  it('links a quoted locator to the cited file at its line when the page can open files', () => {
    renderLedger({ fileAccess: { crId: 'cr-1', apiUrl: 'https://api.example', accessToken: 't' } });
    const link = within(openRow('check.harness-change#1')).getByRole('button', {
      name: 'harnesses/dsh/launch-profile.ts:12',
    });
    expect(link).toBeTruthy();
  });

  it('gives each reviewer a column: its verdict, its reason and the findings that name the obligation', () => {
    renderLedger();
    expect(screen.getAllByTestId('obligation-reviewer').map((th) => th.textContent)).toEqual([
      'Design Review (ops)',
    ]);
    const disputedRow = within(rowFor('check.harness-change#2'));
    expect(disputedRow.getByTestId('obligation-verdict').textContent).toContain('disputed');
    // Its reason and findings are the row's detail, beneath it.
    const disputed = disputedRow.getByTestId('obligation-verdict-detail');
    expect(disputed.textContent).toContain('stateDir() resolves under the worktree');
    const finding = within(disputed).getByTestId('obligation-findings').textContent;
    expect(finding).toContain('c2');
    expect(finding).toContain('must fix');
    expect(finding).toContain('State escapes $DATA_DIR on a worktree reset.');
    // A finding naming no obligation is a question or suggestion — on no row.
    expect(screen.queryByText(/Name the file/)).toBeNull();
    // A confirm with no reason is flagged on its cell (11.5).
    const confirmed = within(rowFor('check.harness-change#1')).getByTestId('obligation-verdict');
    expect(confirmed.textContent).toBe('confirmedno reason');
    expect(within(confirmed).getByTestId('obligation-no-reason').className).toContain('warning');
    expect(within(rowFor('arch.layering#1')).getByTestId('obligation-verdict').textContent).toBe(
      '—',
    );
  });

  it('says a must obligation with no answer is unanswered', () => {
    const doer = doerOf(
      doerRecord({
        outputData: { documentConformance: [ANSWERS[1]], obligationLedger: LEDGER },
      }),
    );
    if (doer === null) throw new Error('fixture is a doer');
    render(<ObligationLedger doer={doer} reviewers={[]} />);
    expect(screen.getByTestId('obligation-ledger-counts').textContent).toBe(
      '4 items · 2 unanswered',
    );
    expect(rowFor('check.harness-change#1').textContent).toContain('no answer');
  });

  // 7.7: a `cite_file` answer may name one section of a document (`path#Heading`) — the file
  // opens as a file, the heading is said beside it, never folded into the path.
  it('reads a `path#Heading` locator as the file and its section', () => {
    const answers = [
      {
        documentId: 'check.harness-change',
        status: 'holds',
        items: [
          { n: 1, status: 'holds', locator: 'design/design.md#Harness impact' },
          { n: 2, status: 'holds', locator: 'plan.yaml#P2.S3' },
        ],
      },
    ];
    const doer = doerOf(
      doerRecord({
        outputData: { documentConformance: answers, obligationLedger: LEDGER },
      }),
    );
    if (doer === null) throw new Error('fixture is a doer');
    render(
      <ObligationLedger
        doer={doer}
        reviewers={[]}
        fileAccess={{ crId: 'cr-1', apiUrl: 'http://api.test', accessToken: 't' }}
      />,
    );
    const first = within(openRow('check.harness-change#1'));
    expect(first.getByRole('button', { name: /design\/design\.md/ })).toBeTruthy();
    expect(first.getByTestId('obligation-locator-section').textContent).toBe(' § Harness impact');
    const second = within(openRow('check.harness-change#2'));
    expect(second.getByRole('button', { name: /^plan\.yaml/ }).textContent).not.toContain('#');
    expect(second.getByTestId('obligation-locator-section').textContent).toBe(' § P2.S3');
  });

  it('flags a reviewer that attested a different list', () => {
    const doer = doerOf(doerRecord());
    if (doer === null) throw new Error('fixture is a doer');
    const stale = reviewRecord({
      outputData: {
        upstreamConformance: ATTESTATIONS,
        attestedLedgers: { solution_architect: 'ffffffffffffffff' },
      },
    });
    render(
      <ObligationLedger
        doer={doer}
        reviewers={[reviewerOf(stale, 'solution_architect', 'Design Review (ops)')]}
      />,
    );
    expect(screen.getByTestId('obligation-reviewer').textContent).toContain(
      'attested ledger ffffffffffffffff',
    );
  });

  it('falls back to the per-document rows for a record stored before the ledger', () => {
    const doer = doerOf(
      record({
        activityType: 'release_planner',
        outputData: {
          payload: {
            documentConformance: [
              { documentId: 'rule.logger-only', status: 'holds', locator: 'src/log.ts' },
              { documentId: 'arch.layering', status: 'not_applicable', reason: 'No boundary.' },
            ],
          },
        },
      }),
    );
    if (doer === null) throw new Error('fixture is a doer');
    const reviewer = reviewerOf(
      record({
        id: 'rec-plan-review',
        activityType: 'plan_review_l1',
        outputData: {
          upstreamConformance: [
            {
              documentId: 'rule.logger-only',
              activityType: 'release_planner',
              assessment: 'disputed',
              reason: 'src/log.ts does not exist.',
            },
          ],
        },
      }),
      'release_planner',
      'Plan Review L1',
    );
    render(<ObligationLedger doer={doer} reviewers={[reviewer]} />);
    // `arch.layering` is not applicable: listed under Not applicable and All, not by default.
    expect(rowIds()).toEqual(['rule.logger-only']);
    showFilter(/^All/);
    expect(rowIds()).toEqual(['rule.logger-only', 'arch.layering']);
    expect(screen.getByTestId('obligation-ledger-counts').textContent).toBe(
      '2 documents · 0 confirmed · 1 disputed',
    );
    expect(screen.queryByTestId('obligation-ledger-digest')).toBeNull();
    expect(screen.queryAllByTestId('obligation-level')).toHaveLength(0);
    expect(rowFor('rule.logger-only').textContent).toContain('src/log.ts does not exist.');
    expect(rowFor('arch.layering').textContent).toContain('No boundary.');
  });
});

describe('DoerObligationLedger', () => {
  // The architect's first run is the plain step before the gate loop: the workflow stamps no
  // cycle on it, and cycle 1's reviewers judged it (in-session-doer-validation 11.7).
  it("finds its gate's reviewers of the same cycle, and a later reviewer of the same list", () => {
    const doer = doerRecord({ inputData: null });
    const sameCycle = reviewRecord();
    const otherCycle = reviewRecord({
      id: 'rec-review-ops-2',
      inputData: { parameters: { cycle: 2, assuranceLevel: 2 } },
    });
    const planReview = record({
      id: 'rec-plan-review',
      activityType: 'plan_review_l1',
      inputData: { parameters: { cycle: 1 } },
      outputData: {
        upstreamConformance: ATTESTATIONS.map((a) => ({ ...a, assessment: 'confirmed' })),
        attestedLedgers: { solution_architect: DIGEST, release_planner: '0000000000000000' },
      },
    });
    const elsewhere = record({
      id: 'rec-other',
      activityType: 'plan_review_l1',
      phaseId: null,
      outputData: { attestedLedgers: { solution_architect: 'ffffffffffffffff' } },
    });
    render(
      <DoerObligationLedger
        record={doer}
        snapshot={designSnapshot([doer, sameCycle, otherCycle, elsewhere, planReview])}
      />,
    );
    expect(screen.getAllByTestId('obligation-reviewer').map((th) => th.textContent)).toEqual([
      'Design Review (ops)',
      'Plan Review L1',
    ]);
  });

  it("gives a revise turn its own round's reviewers, and the first run cycle 1's", () => {
    const first = doerRecord({ id: 'rec-design-1', inputData: null });
    const reviewOne = reviewRecord({ id: 'rec-review-ops-1' });
    const revised = doerRecord({ id: 'rec-design-2', inputData: { parameters: { cycle: 2 } } });
    const reviewTwo = reviewRecord({
      id: 'rec-review-ops-2',
      inputData: { parameters: { cycle: 2, assuranceLevel: 2 } },
    });
    const snap = designSnapshot([first, reviewOne, revised, reviewTwo]);
    const reviewers = (doer: ActivityRecordRow) =>
      reviewersFor(doer, snap, (type) => type).map((r) => r.key);
    expect(reviewers(first)).toEqual(['rec-review-ops-1']);
    expect(reviewers(revised)).toEqual(['rec-review-ops-2']);
  });

  it("does not hand an unstamped first run a later gate run's cycle 1", () => {
    // The design step ran again (a redo before the gate): each first run is judged by the cycle 1
    // recorded after it, never by the other's.
    const firstA = doerRecord({ id: 'rec-design-a', inputData: null });
    const reviewA = reviewRecord({ id: 'rec-review-ops-a' });
    const firstB = doerRecord({ id: 'rec-design-b', inputData: null });
    const reviewB = reviewRecord({ id: 'rec-review-ops-b' });
    const snap = designSnapshot([firstA, reviewA, firstB, reviewB]);
    expect(reviewersFor(firstA, snap, (type) => type).map((r) => r.key)).toEqual([
      'rec-review-ops-a',
    ]);
    expect(reviewersFor(firstB, snap, (type) => type).map((r) => r.key)).toEqual([
      'rec-review-ops-b',
    ]);
  });

  // 8.4: a reviewer that asked the doer questions gave a provisional verdict; its re-run with the
  // answers supersedes it. The column says which verdict it shows.
  it('labels a provisional reviewer, and shows the re-run once it supersedes it', () => {
    const doer = doerRecord();
    const asking = reviewRecord({
      outputData: {
        ...reviewRecord().outputData,
        questions: [{ id: 'q1', text: 'Is the key stable?' }],
      },
    });
    const { unmount } = render(
      <DoerObligationLedger record={doer} snapshot={designSnapshot([doer, asking])} />,
    );
    expect(screen.getByTestId('obligation-reviewer-standing').textContent).toBe('provisional');
    unmount();

    const rerun = reviewRecord({
      id: 'rec-review-ops-rerun',
      inputData: {
        parameters: { cycle: 1, assuranceLevel: 2, supersedesRecordId: 'rec-review-ops' },
      },
    });
    render(<DoerObligationLedger record={doer} snapshot={designSnapshot([doer, asking, rerun])} />);
    expect(screen.getAllByTestId('obligation-reviewer')).toHaveLength(1);
    expect(screen.queryByTestId('obligation-reviewer-standing')).toBeNull();
  });

  it('labels a superseded verdict shown inside its own review', () => {
    const asking = reviewRecord();
    const rerun = reviewRecord({
      id: 'rec-review-ops-rerun',
      inputData: {
        parameters: { cycle: 1, assuranceLevel: 2, supersedesRecordId: 'rec-review-ops' },
      },
    });
    const reviewer = reviewerOf(
      asking,
      'solution_architect',
      'Design Review (ops)',
      supersededRecordIds([asking, rerun]),
    );
    expect(reviewer.standing).toBe('superseded');
    const doer = doerOf(doerRecord());
    if (doer === null) throw new Error('fixture is a doer');
    render(<ObligationLedger doer={doer} reviewers={[reviewer]} />);
    expect(screen.getByTestId('obligation-reviewer-standing').textContent).toBe('superseded');
  });

  it('reads the reviewers of a phase doer from its own phase', () => {
    const developer = doerRecord({
      id: 'rec-dev',
      activityType: 'developer',
      phaseId: 'phase-1',
      outputData: { documentConformance: ANSWERS, obligationLedger: LEDGER },
    });
    const codeReview = reviewRecord({
      id: 'rec-code-review',
      activityType: 'code_review_l1',
      phaseId: 'phase-1',
      outputData: {
        upstreamConformance: ATTESTATIONS.map((a) => ({ ...a, activityType: 'developer' })),
        attestedLedgers: { developer: DIGEST },
      },
    });
    const snap = snapshot({
      phaseWorkflowDefinition: definition([
        gateStep({
          config: {
            producerActivityType: 'developer',
            validatorActivityTypes: ['code_review_l1', 'local_verification'],
            maxCycles: 3,
            approvalPolicy: 'all',
            onBlock: 'notify_human',
          },
        }),
      ]),
      phases: [{ phase: phase(), activityRecords: [developer, codeReview] }],
    });
    render(<DoerObligationLedger record={developer} snapshot={snap} />);
    expect(screen.getAllByTestId('obligation-reviewer')).toHaveLength(1);
    expect(screen.getByTestId('obligation-ledger-counts').textContent).toBe(
      '4 items · 2 confirmed · 1 disputed · 2 confirms with no reason',
    );
  });

  it('renders nothing for a record that answered no list', () => {
    const { container } = render(
      <DoerObligationLedger
        record={record({ outputData: { payload: {} } })}
        snapshot={designSnapshot([])}
      />,
    );
    expect(container.textContent).toBe('');
  });
});

// A design whose `#2` answer names its revision.
function designRun(id: string, cycle: number | null, locator: string): ActivityRecordRow {
  const answers = [
    {
      ...ANSWERS[0],
      items: [{ n: 2, status: 'holds', locator }],
    },
  ];
  return doerRecord({
    id,
    inputData: cycle === null ? null : { parameters: { cycle } },
    outputData: {
      shape: 'structured',
      payload: { documentConformance: answers },
      documentConformance: answers,
      obligationLedger: LEDGER,
    },
  });
}

describe('ReviewObligationLedgers', () => {
  it('shows the producer list the review attested, with its own column only', () => {
    const doer = doerRecord();
    const review = reviewRecord();
    const other = reviewRecord({ id: 'rec-review-l2', activityType: 'design_review_l2' });
    render(
      <ReviewObligationLedgers record={review} snapshot={designSnapshot([doer, review, other])} />,
    );
    expect(screen.getByText(/Obligations attested — Solution Architect/)).toBeTruthy();
    expect(screen.getAllByTestId('obligation-reviewer').map((th) => th.textContent)).toEqual([
      'Design Review (ops)',
    ]);
    expect(rowIds()[0]).toBe('check.harness-change#2');
  });

  // in-session-doer-validation 11.7. Every revision of the design owes the same list, so its
  // digest names no revision; a lens's cycle-1 card showed the latest design's answers.
  describe("a review's cycle shows the design it reviewed", () => {
    const first = designRun('rec-design-1', null, 'first-revision.ts:1');
    const reviewOne = reviewRecord({ id: 'rec-review-ops-1' });
    const second = designRun('rec-design-2', 2, 'second-revision.ts:2');
    const reviewTwo = reviewRecord({
      id: 'rec-review-ops-2',
      inputData: { parameters: { cycle: 2, assuranceLevel: 2 } },
    });
    const snap = designSnapshot([first, reviewOne, second, reviewTwo]);

    it("pairs cycle 1 with the unstamped first run, and a revise turn's cycle with it", () => {
      expect(producerRecordFor(reviewOne, 'solution_architect', snap)?.id).toBe('rec-design-1');
      expect(producerRecordFor(reviewTwo, 'solution_architect', snap)?.id).toBe('rec-design-2');
    });

    it("a lens's cycle-1 card shows the first design's answers", () => {
      render(<ReviewObligationLedgers record={reviewOne} snapshot={snap} />);
      const row = rowFor('check.harness-change#2');
      expect(row.textContent).toContain('first-revision.ts:1');
      expect(row.textContent).not.toContain('second-revision.ts:2');
    });

    it("a lens's cycle-2 card shows the revised design's answers", () => {
      render(<ReviewObligationLedgers record={reviewTwo} snapshot={snap} />);
      expect(rowFor('check.harness-change#2').textContent).toContain('second-revision.ts:2');
    });

    it('never pairs a review with a design recorded after it', () => {
      // A redo of the design before the gate: the first gate run's cycle 1 reviewed design A.
      const a = designRun('rec-design-a', null, 'design-a.ts:1');
      const reviewA = reviewRecord({ id: 'rec-review-ops-a' });
      const b = designRun('rec-design-b', null, 'design-b.ts:1');
      const redone = designSnapshot([a, reviewA, b]);
      expect(producerRecordFor(reviewA, 'solution_architect', redone)?.id).toBe('rec-design-a');
    });

    it('falls back to the digest when the run before it attested another list', () => {
      const other = designRun('rec-design-other', null, 'other.ts:1');
      const changed = {
        ...other,
        outputData: { ...other.outputData, obligationLedger: { ...LEDGER, digest: 'ffffffff' } },
      };
      const review = reviewRecord({ id: 'rec-review-ops-x' });
      const later = designSnapshot([first, changed, review]);
      expect(producerRecordFor(review, 'solution_architect', later)?.id).toBe('rec-design-1');
    });
  });

  it('shows nothing for a review that attested no list and filed no rows', () => {
    const { container } = render(
      <ReviewObligationLedgers
        record={record({ outputData: { payload: { verdict: 'approve' } } })}
        snapshot={designSnapshot([])}
      />,
    );
    expect(container.textContent).toBe('');
  });
});

// A developer record that answered the list, in one phase.
function devRecord(id: string, phaseId: string): ActivityRecordRow {
  return doerRecord({
    id,
    activityType: 'developer',
    phaseId,
    outputData: { documentConformance: ANSWERS, obligationLedger: LEDGER },
  });
}

describe('DoerObligationsTab — the bottom panel', () => {
  it('groups the doers by type, leaving every reviewer out', () => {
    const doer = doerRecord();
    const review = reviewRecord();
    const groups = doerRecordsByType(designSnapshot([doer, review]));
    expect([...groups.keys()]).toEqual(['solution_architect']);
    expect(groups.get('solution_architect')?.map((r) => r.id)).toEqual(['rec-design']);
  });

  it('one doer: its list open, the doer answer beside the reviewer word', () => {
    const doer = doerRecord();
    const snap = designSnapshot([doer, reviewRecord()]);
    render(<DoerObligationsTab records={[doer]} snapshot={snap} />);
    const ledger = screen.getByTestId('obligation-ledger');
    expect(ledger.hasAttribute('open')).toBe(true);
    expect(screen.getAllByTestId('obligation-reviewer')).toHaveLength(1);
    expect(ledger.textContent).toContain('harnesses/dsh/launch-profile.ts:30');
    expect(ledger.textContent).toContain('stateDir() resolves under the worktree');
  });

  it('a phased doer: one list per phase, titled by its phase', () => {
    const first = devRecord('rec-dev-1', 'ph-1');
    const second = devRecord('rec-dev-2', 'ph-2');
    const snap = snapshot({
      phases: [
        { phase: phase({ id: 'ph-1', phaseNumber: 1 }), activityRecords: [first] },
        { phase: phase({ id: 'ph-2', phaseNumber: 2 }), activityRecords: [second] },
      ],
    });
    expect(
      doerRecordsByType(snap)
        .get('developer')
        ?.map((r) => r.id),
    ).toEqual(['rec-dev-1', 'rec-dev-2']);
    render(<DoerObligationsTab records={[first, second]} snapshot={snap} />);
    const titles = screen
      .getAllByTestId('obligation-ledger')
      .map((el) => el.querySelector('summary')?.textContent ?? '');
    expect(titles[0]).toMatch(/^Obligations — phase 1/u);
    expect(titles[1]).toMatch(/^Obligations — phase 2/u);
  });
});

// Per obligation the whole chain in one row (in-session-doer-validation 11.5): what code checked
// of the answer, the judge's call with the doer's reply, the members beside their consolidator.
function attestation(id: string, assessment: 'confirmed' | 'disputed', reason?: string) {
  return {
    obligationId: id,
    documentId: id.split('#')[0] ?? id,
    activityType: 'solution_architect',
    assessment,
    ...(reason !== undefined && { reason }),
  };
}

function chainSnapshot(records: ActivityRecordRow[]) {
  return snapshot({
    activities: [
      { activityType: 'solution_architect', displayName: 'Solution Architect' },
      { activityType: 'design_review_l3', displayName: 'Design Review L3' },
      { activityType: 'design_review_ops', displayName: 'Design Review (ops)' },
    ],
    workflowDefinition: definition([
      gateStep({
        config: {
          producerActivityType: 'solution_architect',
          validatorActivityTypes: ['design_review_l1'],
          validatorsByLevel: { '3': ['design_review_l3', 'design_review_ops'] },
          maxCycles: 3,
          approvalPolicy: 'all',
          onBlock: 'notify_human',
        },
      }),
    ]),
    crActivityRecords: records,
  });
}

function attestingOutput(rows: ReturnType<typeof attestation>[]) {
  return {
    upstreamConformance: rows,
    attestedLedgers: { solution_architect: CHECKS_DIGEST },
  };
}

// The answer and locator stay; only the section's words changed, so the digest is the same.
function sameDigest<T extends { obligationId: string; workDigest?: string }>(entry: T): T {
  return entry.obligationId === 'check.harness-change#1'
    ? { ...entry, workDigest: 'digest-1a' }
    : entry;
}

describe('the chain per obligation (11.5)', () => {
  it('shows what code checked: checked, not checked, and refused at a submit', () => {
    const doer = doerOf(checkedDoerRecord());
    if (doer === null) throw new Error('fixture is a doer');
    render(<ObligationLedger doer={doer} reviewers={[]} />);
    expect(screen.getByTestId('obligation-code-check-header').textContent).toBe('Code check');
    const refused = within(rowFor('check.harness-change#1')).getByTestId('obligation-code-check');
    expect(refused.textContent).toBe('refusedchecked');
    expect(within(refused).getByTestId('obligation-code-check-refused').title).toBe(
      'Refused at submit 1',
    );
    expect(
      within(rowFor('check.harness-change#2')).getByTestId('obligation-code-check').textContent,
    ).toBe('not checked');
    expect(within(rowFor('std.naming#1')).getByTestId('obligation-code-check').textContent).toBe(
      'checked',
    );
  });

  it("shows the judge's call on the delivered answer, the doer's reply, and a call it fixed", () => {
    const doer = doerOf(checkedDoerRecord());
    if (doer === null) throw new Error('fixture is a doer');
    render(<ObligationLedger doer={doer} reviewers={[]} />);
    expect(screen.getByTestId('obligation-judge-header').textContent).toBe('Judge');
    const fixed = within(rowFor('check.harness-change#1'));
    expect(fixed.getByTestId('obligation-judge-call').textContent).toBe('supports');
    expect(fixed.getByTestId('obligation-judge-earlier').textContent).toBe(
      'round 1: contradicts on an earlier answer',
    );
    const replied = within(rowFor('check.harness-change#2'));
    expect(replied.getByTestId('obligation-judge-call').textContent).toBe('unsupported');
    expect(replied.getByTestId('obligation-judge-detail').textContent).toContain(
      UNSUPPORTED_SENTENCE,
    );
    expect(replied.getByTestId('obligation-judge-reply').textContent).toBe(
      `Doer replied: ${REPLY}`,
    );
    // An explain obligation is never judged.
    expect(within(rowFor('std.naming#1')).getByTestId('obligation-judge').textContent).toBe('—');
  });

  it('keeps the earlier call when the doer fixed the cited text under the same locator', () => {
    const doer = doerOf(
      checkedDoerRecord({
        outputData: {
          ...checkedDoerRecord().outputData,
          validationRecord: {
            ...VALIDATION_RECORD,
            judge: {
              ...VALIDATION_RECORD.judge,
              results: VALIDATION_RECORD.judge.results.map((entry) => sameDigest(entry)),
            },
          },
          validation: {
            ...DELIVERED_VALIDATION,
            judge: {
              ...DELIVERED_VALIDATION.judge,
              answers: DELIVERED_VALIDATION.judge.answers.map((entry) => sameDigest(entry)),
            },
          },
        },
      }),
    );
    if (doer === null) throw new Error('fixture is a doer');
    render(<ObligationLedger doer={doer} reviewers={[]} />);
    const fixed = within(rowFor('check.harness-change#1'));
    expect(fixed.getByTestId('obligation-judge-call').textContent).toBe('supports');
    expect(fixed.getByTestId('obligation-judge-earlier').textContent).toBe(
      'round 1: contradicts on an earlier answer',
    );
  });

  it('adds no chain column for a record stored before them', () => {
    const doer = doerOf(doerRecord());
    if (doer === null) throw new Error('fixture is a doer');
    render(<ObligationLedger doer={doer} reviewers={[]} />);
    expect(screen.queryByTestId('obligation-code-check-header')).toBeNull();
    expect(screen.queryByTestId('obligation-judge-header')).toBeNull();
    expect(screen.queryAllByTestId('obligation-code-check')).toHaveLength(0);
  });

  it('puts the panel members beside their consolidator, its word alone counted', () => {
    const doer = checkedDoerRecord();
    const m1 = panelMember('m1', 1, {
      activityType: 'design_review_l3',
      outputData: attestingOutput([
        attestation('check.harness-change#1', 'disputed', 'The quote is stale.'),
        attestation('check.harness-change#2', 'confirmed', 'Line 30 shows it.'),
      ]),
    });
    const m2 = panelMember('m2', 1, {
      activityType: 'design_review_l3',
      outputData: attestingOutput([attestation('check.harness-change#1', 'confirmed')]),
    });
    const consolidator = panelConsolidator([m1, m2], 1, {
      activityType: 'design_review_l3',
      outputData: attestingOutput([
        attestation('check.harness-change#1', 'confirmed', 'Line 12 lists the settings file.'),
        attestation('check.harness-change#2', 'confirmed', 'Line 30 shows it.'),
        attestation('std.naming#1', 'confirmed'),
      ]),
    });
    const ops = record({
      id: 'rec-ops',
      activityType: 'design_review_ops',
      inputData: { parameters: { cycle: 1 } },
      outputData: attestingOutput([attestation('check.harness-change#1', 'confirmed', 'Fine.')]),
    });
    render(
      <DoerObligationLedger
        record={doer}
        snapshot={chainSnapshot([doer, m1, m2, consolidator, ops])}
      />,
    );
    expect(screen.getAllByTestId('obligation-reviewer').map((th) => th.textContent)).toEqual([
      'Design Review L3',
      'Design Review (ops)',
    ]);
    expect(screen.getAllByTestId('obligation-reviewer')[0]?.getAttribute('colspan')).toBe('3');
    expect(screen.getAllByTestId('obligation-member').map((th) => th.textContent)).toEqual([
      'm1',
      'm2',
    ]);
    const row = rowFor('check.harness-change#1');
    expect(
      within(row)
        .getAllByTestId('obligation-member-verdict')
        .map((td) => td.textContent),
    ).toEqual(['disputed', 'confirmedno reason']);
    // A member's dispute is shown, never counted: the consolidator confirmed it.
    expect(row.dataset['disputed']).toBe('false');
    expect(within(row).getAllByTestId('obligation-verdict-detail')[0]?.textContent).toContain(
      'Line 12 lists the settings file.',
    );
    // m2 filed no word on #2.
    expect(
      within(rowFor('check.harness-change#2'))
        .getAllByTestId('obligation-member-verdict')
        .map((td) => td.textContent),
    ).toEqual(['confirmed', '—']);
    expect(screen.getByTestId('obligation-ledger-counts').textContent).toBe(
      '3 items · 3 confirmed · 0 disputed · 1 confirm with no reason',
    );
  });
});

// ── A list of titles (obligation-readability Phase 2) ───────────────────────────────────────

// Four documents: one answered not applicable as a whole (three items), one waived (two), one
// answered item by item (one holds, one not applicable on its own), one rule no one answered.
// Some obligations carry the title the extractor stamps; the rest are records from before it.
const READABLE: Ledger = {
  digest: 'feedfacecafebeef',
  obligations: [
    ...[1, 2, 3].map((n) => ({
      id: `arch.queue#${String(n)}`,
      documentId: 'arch.queue',
      n,
      text: `**Queue rule ${String(n)}.** A job on \`queue_${String(n)}\` is _acked_ once.`,
      level: 'must' as const,
      evidence: 'cite_file' as const,
      digest: `aaaaaaa${String(n)}`,
    })),
    ...[1, 2].map((n) => ({
      id: `std.style#${String(n)}`,
      documentId: 'std.style',
      n,
      text: `Style rule ${String(n)} keeps imports sorted.`,
      title: `Style rule ${String(n)} keeps imports sorted`,
      level: 'explain' as const,
      evidence: 'cite_file' as const,
      digest: `bbbbbbb${String(n)}`,
    })),
    {
      id: 'check.release#1',
      documentId: 'check.release',
      n: 1,
      text: '**Tag every release.** Run `pnpm release` and **never** push by hand.\n  - one tag per SHA',
      level: 'must',
      evidence: 'quote_line',
      digest: 'ccccccc1',
    },
    {
      id: 'check.release#2',
      documentId: 'check.release',
      n: 2,
      text: 'The changelog names each `WORKFLOW_VERSION` bump.',
      level: 'must',
      evidence: 'quote_line',
      digest: 'ccccccc2',
    },
    {
      id: 'rule.logger#1',
      documentId: 'rule.logger',
      n: 1,
      text: '**Never** call `console` directly.',
      title: 'Logger only',
      level: 'must',
      evidence: 'cite_file',
      digest: 'ddddddd1',
    },
  ],
};

const READABLE_ANSWERS = [
  { documentId: 'arch.queue', status: 'not_applicable', reason: 'No **queue** is touched.' },
  { documentId: 'std.style', status: 'waived', decisionId: 'DEC-2', reason: 'Legacy folder.' },
  {
    documentId: 'check.release',
    status: 'holds',
    items: [
      { n: 1, status: 'holds', locator: 'scripts/release.sh:3 — git tag' },
      { n: 2, status: 'not_applicable', reason: 'No version bump.' },
    ],
  },
];

function readableDoer(answers: readonly unknown[] = READABLE_ANSWERS, ledger: Ledger = READABLE) {
  const doer = doerOf(
    doerRecord({ outputData: { documentConformance: answers, obligationLedger: ledger } }),
  );
  if (doer === null) throw new Error('fixture is a doer');
  return doer;
}

function readableReviewer(rows: ReturnType<typeof attestation>[]) {
  return reviewerOf(
    record({
      id: 'rec-review-ops',
      activityType: 'design_review_ops',
      outputData: { upstreamConformance: rows, attestedLedgers: { solution_architect: 'x' } },
    }),
    'solution_architect',
    'Design Review (ops)',
  );
}

function failedOn(obligationId: string): ReviewerFailedEntry {
  return {
    source: 'reviewer',
    reviewer: 'design_review_l2',
    producer: 'solution_architect',
    obligationId,
    ledgerDigest: null,
    deliveryRecordId: null,
    reason: 'The changelog skipped v12.',
    toHold: null,
    anchor: null,
    findingId: null,
  };
}

function filterLabels(): string[] {
  return within(screen.getByTestId('obligation-ledger-filter'))
    .getAllByRole('radio')
    .map((radio) => radio.textContent);
}

function foldFor(documentId: string): HTMLElement {
  const fold = screen
    .queryAllByTestId('obligation-fold')
    .find((el) => el.dataset['documentId'] === documentId);
  if (fold === undefined) throw new Error(`no fold ${documentId}`);
  return fold;
}

const MARKUP = /\*\*|`/u;

describe('a list of titles (obligation-readability 2.1–2.5)', () => {
  it('reads each row by its plain title, the rule’s text rendered behind its chevron', () => {
    render(<ObligationLedger doer={readableDoer()} reviewers={[]} />);
    showFilter(/^All/);
    const row = rowFor('check.release#1');
    expect(within(row).getByTestId('obligation-title').textContent).toBe('Tag every release');
    // The body is Markdown: a code span and a nested bullet, never their markers.
    const body = within(row).getByTestId('obligation-body');
    expect(body.hidden).toBe(true);
    expect(body.querySelector('code')?.textContent).toBe('pnpm release');
    expect(body.querySelector('li')?.textContent).toBe('one tag per SHA');
    expect(row.textContent).not.toMatch(MARKUP);
    // A record from before titles is split as the extractor splits it.
    expect(within(rowFor('check.release#2')).getByTestId('obligation-title').textContent).toBe(
      'The changelog names each WORKFLOW_VERSION bump',
    );
    // A rule is titled by its document; its whole text is the body.
    const rule = rowFor('rule.logger#1');
    expect(within(rule).getByTestId('obligation-title').textContent).toBe('Logger only');
    expect(within(rule).getByTestId('obligation-body').textContent).toBe(
      'Never call console directly.',
    );
    for (const title of screen.getAllByTestId('obligation-title')) {
      expect(title.textContent).not.toMatch(MARKUP);
    }
  });

  it('keeps the detail in the row, hidden, until the chevron opens it — the pills stay shown', () => {
    render(<ObligationLedger doer={readableDoer()} reviewers={[]} />);
    const row = rowFor('check.release#1');
    expect(row.dataset['open']).toBe('false');
    expect(within(row).getByTestId('obligation-locator').closest('[hidden]')).not.toBeNull();
    expect(within(row).getByText('holds').closest('[hidden]')).toBeNull();
    const toggle = within(row).getByRole('button', { name: 'Show check.release#1' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(toggle);
    expect(row.dataset['open']).toBe('true');
    expect(within(row).getByTestId('obligation-locator').closest('[hidden]')).toBeNull();
    expect(
      within(row)
        .getByRole('button', { name: 'Hide check.release#1' })
        .getAttribute('aria-expanded'),
    ).toBe('true');
  });

  it('opens the rows needing a person: disputed, on the failed list, unanswered', () => {
    const reviewer = readableReviewer([
      attestation('check.release#1', 'disputed', 'The tag is **not** pushed.'),
      attestation('std.style#1', 'confirmed', 'Sorted.'),
    ]);
    render(
      <ObligationLedger
        doer={readableDoer()}
        reviewers={[reviewer]}
        failed={[failedOn('check.release#2')]}
      />,
    );
    const open = (id: string) => rowFor(id).dataset['open'];
    expect(open('check.release#1')).toBe('true');
    expect(open('check.release#2')).toBe('true');
    expect(open('rule.logger#1')).toBe('true');
    expect(open('std.style#1')).toBe('false');
    expect(open('std.style#2')).toBe('false');
    // A reviewer's reason is Markdown too.
    const verdict = within(rowFor('check.release#1')).getByTestId('obligation-verdict-detail');
    expect(verdict.querySelector('strong')?.textContent).toBe('not');
    expect(verdict.textContent).not.toMatch(MARKUP);
  });

  it('shows a defect no obligation describes as its own failure, on no row', () => {
    const defect: ReviewerFailedEntry = {
      ...failedOn('check.release#2'),
      obligationId: null,
      reason: 'An empty id reaches normalize.',
      toHold: 'The handler refuses an empty id.',
      findingId: 'd1',
      basis: 'regression',
    };
    render(<ObligationLedger doer={readableDoer()} reviewers={[]} failed={[defect]} />);
    expect(screen.getByTestId('failed-defect').textContent).toBe(
      'defect in this change (regression)',
    );
    expect(screen.getByTestId('failed-obligation').textContent).not.toContain('null');
    expect(rowFor('std.style#1').dataset['open']).toBe('false');
  });

  it('filters applicable (the default), not applicable and all — counted over the whole list', () => {
    render(<ObligationLedger doer={readableDoer()} reviewers={[]} />);
    expect(filterLabels()).toEqual(['Applicable 4', 'Not applicable 4', 'All 8']);
    // Waived, unanswered and a guideline-free explain are applicable.
    expect(rowIds()).toEqual(['std.style#1', 'std.style#2', 'check.release#1', 'rule.logger#1']);
    expect(screen.queryAllByTestId('obligation-fold')).toHaveLength(0);
    const header = screen.getByTestId('obligation-ledger-counts').textContent;
    expect(header).toBe('8 items · 1 unanswered');

    showFilter(/^Not applicable/);
    expect(rowIds()).toEqual(['check.release#2']);
    expect(foldFor('arch.queue')).toBeTruthy();
    // Neither the header nor the filter's counts follow the view.
    expect(screen.getByTestId('obligation-ledger-counts').textContent).toBe(header);
    expect(filterLabels()).toEqual(['Applicable 4', 'Not applicable 4', 'All 8']);

    showFilter(/^All/);
    expect(rowIds()).toEqual([
      'std.style#1',
      'std.style#2',
      'check.release#1',
      'check.release#2',
      'rule.logger#1',
    ]);
    expect(screen.getAllByTestId('obligation-fold')).toHaveLength(1);
  });

  it('shows a disputed or failed row under every filter', () => {
    const reviewer = readableReviewer([
      attestation('arch.queue#2', 'disputed', 'A queue is touched.'),
    ]);
    render(
      <ObligationLedger
        doer={readableDoer()}
        reviewers={[reviewer]}
        failed={[failedOn('check.release#2')]}
      />,
    );
    // Both not applicable, both shown by default.
    expect(rowIds()).toEqual([
      'arch.queue#2',
      'std.style#1',
      'std.style#2',
      'check.release#1',
      'check.release#2',
      'rule.logger#1',
    ]);
    expect(rowFor('check.release#2').dataset['failed']).toBe('true');
    showFilter(/^Not applicable/);
    expect(rowIds()).toEqual(['arch.queue#2', 'check.release#2']);
    showFilter(/^All/);
    expect(rowIds()).toContain('arch.queue#2');
    expect(rowIds()).toContain('check.release#2');
    // The failed list was placed on the whole list, and the header counted it all.
    expect(screen.getByTestId('obligation-ledger-counts').textContent).toBe(
      '8 items · 0 confirmed · 1 disputed · 1 unanswered · 1 on the failed list',
    );
  });

  it('folds a document answered not applicable as a whole to one line, its reason once', () => {
    render(<ObligationLedger doer={readableDoer()} reviewers={[]} />);
    showFilter(/^Not applicable/);
    const fold = foldFor('arch.queue');
    expect(within(fold).getByTestId('obligation-fold-count').textContent).toBe(
      '3 items · not applicable',
    );
    // A record stored before obligations carried their document's title folds under the id.
    expect(within(fold).queryByTestId('obligation-fold-title')).toBeNull();
    expect(fold.textContent.match(/No queue is touched\./gu)).toHaveLength(1);
    expect(fold.textContent).not.toMatch(MARKUP);
    const items = within(fold).getByTestId('obligation-fold-items');
    expect(items.hidden).toBe(true);
    fireEvent.click(within(fold).getByRole('button', { name: 'Show the items of arch.queue' }));
    expect(items.hidden).toBe(false);
    expect(
      within(items)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual([
      'arch.queue#1 Queue rule 1',
      'arch.queue#2 Queue rule 2',
      'arch.queue#3 Queue rule 3',
    ]);
    // A waived document is applicable and never folded; an item's own not applicable is a row.
    showFilter(/^All/);
    expect(screen.queryAllByTestId('obligation-fold').map((f) => f.dataset['documentId'])).toEqual([
      'arch.queue',
    ]);
    expect(rowIds()).toContain('std.style#1');
    expect(rowIds()).toContain('check.release#2');
  });

  it('keeps a disputed item of a folded document a row of its own', () => {
    const reviewer = readableReviewer([attestation('arch.queue#2', 'disputed', 'Touched.')]);
    render(<ObligationLedger doer={readableDoer()} reviewers={[reviewer]} />);
    showFilter(/^Not applicable/);
    expect(rowIds()).toEqual(['arch.queue#2', 'check.release#2']);
    expect(within(foldFor('arch.queue')).getByTestId('obligation-fold-count').textContent).toBe(
      '2 items · not applicable',
    );
  });

  it('never folds a document of one obligation answered by its row', () => {
    const ledger: Ledger = {
      ...READABLE,
      obligations: READABLE.obligations.filter(
        (o) => o.id !== 'arch.queue#2' && o.id !== 'arch.queue#3',
      ),
    };
    render(<ObligationLedger doer={readableDoer(READABLE_ANSWERS, ledger)} reviewers={[]} />);
    showFilter(/^Not applicable/);
    expect(screen.queryAllByTestId('obligation-fold')).toHaveLength(0);
    expect(rowIds()).toEqual(['arch.queue#1', 'check.release#2']);
  });

  it('says so when a filter shows nothing', () => {
    const answers = [{ documentId: 'arch.queue', status: 'holds', items: [] }];
    const ledger: Ledger = {
      ...READABLE,
      obligations: READABLE.obligations.filter((o) => o.documentId === 'check.release'),
    };
    render(
      <ObligationLedger
        doer={readableDoer(
          [
            ...answers,
            {
              documentId: 'check.release',
              status: 'holds',
              items: [
                { n: 1, status: 'holds', locator: 'scripts/release.sh:3' },
                { n: 2, status: 'holds', locator: 'CHANGELOG.md:1' },
              ],
            },
          ],
          ledger,
        )}
        reviewers={[]}
      />,
    );
    showFilter(/^Not applicable/);
    expect(screen.getByTestId('obligation-ledger-empty').textContent).toBe(
      'No item is answered not applicable.',
    );
  });

  it('an exceptions-only list starts on All, its filter counting the exceptions it keeps', () => {
    const doer = doerOf(
      record({
        activityType: 'release_planner',
        outputData: {
          payload: {
            documentConformance: [
              { documentId: 'rule.logger-only', status: 'holds', locator: 'src/log.ts' },
              { documentId: 'arch.layering', status: 'not_applicable', reason: 'No boundary.' },
              { documentId: 'std.naming', status: 'waived', decisionId: 'DEC-1' },
            ],
          },
        },
      }),
    );
    if (doer === null) throw new Error('fixture is a doer');
    render(
      <ObligationLedger doer={doer} reviewers={[]} title="Documents not held to" exceptionsOnly />,
    );
    expect(rowIds()).toEqual(['arch.layering', 'std.naming']);
    expect(filterLabels()).toEqual(['Applicable 1', 'Not applicable 1', 'All 2']);
    expect(
      within(screen.getByTestId('obligation-ledger-filter'))
        .getByRole('radio', { name: /^All/ })
        .getAttribute('aria-checked'),
    ).toBe('true');
    // The header counts the whole list, the held document too.
    expect(screen.getByTestId('obligation-ledger-counts').textContent).toBe('3 documents');
    showFilter(/^Applicable/);
    expect(rowIds()).toEqual(['std.naming']);
    showFilter(/^Not applicable/);
    expect(rowIds()).toEqual(['arch.layering']);
  });
});

// A real document (the plan's Phase 2 and Phase 4 verification):
// `_rogo/architecture/work-chains-and-dispatcher.md` as the baseline fixture holds it — rewritten
// to the readable shape since step 4.7 — its ledger built by the api's compiler and saved beside the fixture — the
// api's `obligation-ledger.spec.ts` keeps the saved JSON equal to what the fixture compiles to.
const WORK_CHAINS = obligationLedgerSchema.parse(
  JSON.parse(
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- repo-constant fixture path
    readFileSync(
      path.resolve(
        import.meta.dirname,
        '../../../../../api/test/fixtures/obligation-baseline/work-chains-ledger.json',
      ),
      'utf8',
    ),
  ),
);

describe('the ledger of a real document: arch.work-chains-and-dispatcher', () => {
  const documentId = 'arch.work-chains-and-dispatcher';
  const count = WORK_CHAINS.obligations.length;

  it('reads as one plain title per obligation', () => {
    const answers = [
      {
        documentId,
        status: 'holds',
        items: WORK_CHAINS.obligations.map((o) => ({
          n: o.n,
          status: 'holds',
          locator: `apps/api/src/dispatch/start.ts:${String(o.n)}`,
        })),
      },
    ];
    render(<ObligationLedger doer={readableDoer(answers, WORK_CHAINS)} reviewers={[]} />);
    expect(screen.getAllByTestId('obligation-row')).toHaveLength(count);
    const titles = screen.getAllByTestId('obligation-title').map((t) => t.textContent);
    expect(titles).toHaveLength(count);
    expect(titles[1]).toBe('Readiness is decided once');
    expect(titles[4]).toBe('A start writes down what it carries');
    for (const title of titles) {
      expect(title).not.toMatch(MARKUP);
      expect(title.length).toBeGreaterThan(0);
    }
    // The rule's text behind the title: no Markdown markers left anywhere in a row.
    for (const row of screen.getAllByTestId('obligation-row')) {
      expect(row.textContent).not.toMatch(MARKUP);
    }
    expect(filterLabels()).toEqual([
      `Applicable ${String(count)}`,
      'Not applicable 0',
      `All ${String(count)}`,
    ]);
  });

  it('opens a row to its title, a sentence or two and a short bullet list', () => {
    const answers = [
      {
        documentId,
        status: 'holds',
        items: WORK_CHAINS.obligations.map((o) => ({ n: o.n, status: 'holds', locator: 'a.ts:1' })),
      },
    ];
    render(<ObligationLedger doer={readableDoer(answers, WORK_CHAINS)} reviewers={[]} />);
    const row = openRow(`${documentId}#2`);
    expect(within(row).getByTestId('obligation-title').textContent).toBe(
      'Readiness is decided once',
    );
    const body = within(row).getByTestId('obligation-body');
    expect(body.hidden).toBe(false);
    const lead = body.querySelector('p')?.textContent ?? '';
    expect(lead.split(/(?<=[.!?])\s+/u).filter((s) => s !== '').length).toBeLessThanOrEqual(2);
    const bullets = within(body).getAllByRole('listitem');
    expect(bullets.length).toBeGreaterThan(0);
    expect(bullets.length).toBeLessThanOrEqual(6);
    expect(body.textContent).not.toMatch(MARKUP);
  });

  it('hides the document answered not applicable as a whole, and folds it under Not applicable', () => {
    const answers = [{ documentId, status: 'not_applicable', reason: 'No start path changes.' }];
    render(<ObligationLedger doer={readableDoer(answers, WORK_CHAINS)} reviewers={[]} />);
    expect(screen.queryAllByTestId('obligation-row')).toHaveLength(0);
    expect(screen.getByTestId('obligation-ledger-empty').textContent).toBe(
      'Every item is answered not applicable.',
    );
    showFilter(/^Not applicable/);
    const fold = foldFor(documentId);
    expect(within(fold).getByTestId('obligation-fold-title').textContent).toBe(
      'Work chains and the Dispatcher — the order of work, what it was written against, and who starts it',
    );
    expect(within(fold).getByTestId('obligation-fold-count').textContent).toBe(
      `${String(count)} items · not applicable`,
    );
    const items = within(within(fold).getByTestId('obligation-fold-items')).getAllByRole(
      'listitem',
      { hidden: true },
    );
    expect(items).toHaveLength(count);
    expect(fold.textContent).not.toMatch(MARKUP);
    expect(screen.getByTestId('obligation-ledger-counts').textContent).toBe(
      `${String(count)} items`,
    );
  });
});

// An obligation names its document's file (conversation-windows-and-detail-level 5.4): under the
// id, a chip that opens the whole file; the id names it on hover. A record stored before the
// field carries no path and reads as it did.
const HARNESS_PATH = '_rogo/checklists/harness-change.md';
const QUEUE_PATH = '_rogo/architecture/queue.md';
const HARNESS_TEXT = '1. **Every per-run file is named.** The launch profile lists it.';
const FILE_ACCESS: FileAccess = { crId: 'cr-1', apiUrl: 'http://api.test', accessToken: 't' };

// Only the harness checklist's obligations carry their file: the other two are older records.
const WITH_PATHS: Ledger = {
  ...LEDGER,
  obligations: LEDGER.obligations.map((o) =>
    o.documentId === 'check.harness-change' ? { ...o, documentPath: HARNESS_PATH } : o,
  ),
};

// The queue architecture, answered not applicable as a whole, carrying its file.
const QUEUE_WITH_PATH: Ledger = {
  ...READABLE,
  obligations: READABLE.obligations.map((o) =>
    o.documentId === 'arch.queue' ? { ...o, documentPath: QUEUE_PATH } : o,
  ),
};

function renderLedgerOf(ledger: Ledger, fileAccess?: FileAccess) {
  const doer = doerOf(
    doerRecord({ outputData: { documentConformance: ANSWERS, obligationLedger: ledger } }),
  );
  if (doer === null) throw new Error('fixture is a doer');
  return render(<ObligationLedger doer={doer} reviewers={[]} fileAccess={fileAccess} />);
}

// Every `GET /:id/file` the page makes, answered with `content`.
function stubFile(content: string): string[] {
  const urls: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string) => {
      urls.push(url);
      return Promise.resolve(Response.json({ data: { content } }, { status: 200 }));
    }),
  );
  return urls;
}

function fileUrl(path: string): string {
  return `http://api.test/api/change-requests/cr-1/file?path=${encodeURIComponent(path)}`;
}

function idOf(row: HTMLElement, id: string): HTMLElement {
  return within(row).getByText(id, { selector: 'code' });
}

describe("an obligation's document file", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('shows the path under the id as a chip, and the id names it on hover', () => {
    renderLedgerOf(WITH_PATHS, FILE_ACCESS);
    const row = rowFor('check.harness-change#1');
    const path = within(row).getByTestId('obligation-document-path');
    // No line: the chip names the file alone.
    expect(within(path).getByRole('button').textContent).toBe(HARNESS_PATH);
    expect(idOf(row, 'check.harness-change#1').title).toBe(HARNESS_PATH);
  });

  it('opens the whole file in the file dialog on one click', async () => {
    const urls = stubFile(`# Harness change\n\n${HARNESS_TEXT}`);
    renderLedgerOf(WITH_PATHS, FILE_ACCESS);
    fireEvent.click(
      within(rowFor('check.harness-change#2')).getByRole('button', { name: HARNESS_PATH }),
    );
    expect(await screen.findByText(HARNESS_TEXT)).toBeTruthy();
    expect(urls).toEqual([fileUrl(HARNESS_PATH)]);
    const dialog = screen.getByRole('dialog');
    expect(dialog.textContent).toContain(HARNESS_PATH);
    expect(dialog.textContent).toContain('# Harness change');
  });

  it('is plain text when the page cannot open files', () => {
    renderLedgerOf(WITH_PATHS);
    const path = within(rowFor('check.harness-change#1')).getByTestId('obligation-document-path');
    expect(path.textContent).toBe(HARNESS_PATH);
    expect(within(path).queryByRole('button')).toBeNull();
  });

  it('shows no chip on an older record, its id naming the document on hover', () => {
    renderLedgerOf(WITH_PATHS, FILE_ACCESS);
    const older = rowFor('std.naming#1');
    expect(within(older).queryByTestId('obligation-document-path')).toBeNull();
    expect(idOf(older, 'std.naming#1').title).toBe('std.naming');
  });

  it('shows no chip anywhere on a ledger stored before the path', () => {
    renderLedgerOf(LEDGER, FILE_ACCESS);
    expect(screen.queryAllByTestId('obligation-document-path')).toHaveLength(0);
    expect(idOf(rowFor('check.harness-change#1'), 'check.harness-change#1').title).toBe(
      'check.harness-change',
    );
  });

  it('names the file of a document folded as not applicable, under its id', async () => {
    const urls = stubFile('## Constraints');
    render(
      <ObligationLedger
        doer={readableDoer(READABLE_ANSWERS, QUEUE_WITH_PATH)}
        reviewers={[]}
        fileAccess={FILE_ACCESS}
      />,
    );
    showFilter(/^Not applicable/);
    fireEvent.click(within(foldFor('arch.queue')).getByRole('button', { name: QUEUE_PATH }));
    expect(await screen.findByText('## Constraints')).toBeTruthy();
    expect(urls).toEqual([fileUrl(QUEUE_PATH)]);
  });

  it('names no file on a fold of records stored before the path', () => {
    render(<ObligationLedger doer={readableDoer()} reviewers={[]} fileAccess={FILE_ACCESS} />);
    showFilter(/^Not applicable/);
    expect(within(foldFor('arch.queue')).queryByTestId('obligation-document-path')).toBeNull();
  });
});
