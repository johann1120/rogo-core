// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  STUB_API_URL,
  STUB_TOKEN,
  type StubApi,
  stubApi,
} from '../../../../../test/test-kit/stub-api';
import type {
  ActivityRecordRow,
  CrSnapshot,
  ReviewEvidenceState,
  ReviewTurnEvidence,
} from '../../../lib/snapshotTypes';
import { ReviewPanel } from '../ReviewPanel';
import {
  AGENTS,
  checkSession,
  classicSnapshot,
  evidence,
  reviewAndFixSnapshot,
  reviewOne,
  reviewTwo,
} from './__fixtures__/reviewAndFix';
import type { ReviewFlowContext } from './reviewFlowModel';

const ROUTE = 'GET /api/change-requests/:id/attempts/:recordId/review-evidence';
const LONG = `${'x'.repeat(400)}\n`.repeat(120);

const BODY = {
  deliveryId: 'draft',
  state: 'observed',
  source: null,
  summary: 'Ran the retry spec.',
  agentSessionId: 'session-check',
  calls: [
    {
      callId: 'call-1',
      input: {
        specPath: 'src/retry.spec.ts',
        edits: [
          { path: 'src/retry.spec.ts', content: "it('<b>retries</b> twice', () => {});" },
          { path: 'src/retry.ts', old: 'once', new: 'twice' },
        ],
      },
      result: { exitCode: 1, output: LONG, truncated: true, timedOut: false, changes: [] },
    },
    {
      callId: 'call-2',
      input: { script: 'test:unit' },
      result: { exitCode: 0, output: '[link](javascript:alert(1))', timedOut: false },
    },
  ],
};

function first(list: readonly HTMLElement[]): HTMLElement {
  const found = list.at(0);
  if (found === undefined) throw new Error('nothing found');
  return found;
}

let api: StubApi;

beforeEach(() => {
  api = stubApi().install();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function names(record: ActivityRecordRow): string {
  return AGENTS.find((a) => a.id === record.agentId)?.name ?? 'unknown agent';
}

function panel(
  record: ActivityRecordRow,
  snap: CrSnapshot,
  openRecord: ReviewFlowContext['openRecord'] = () => null,
) {
  const flow: ReviewFlowContext = {
    records: snap.crActivityRecords,
    agentNameOf: names,
    openRecord,
  };
  return render(
    <ReviewPanel
      record={record}
      snapshot={snap}
      crId="cr-1"
      apiUrl={STUB_API_URL}
      accessToken={STUB_TOKEN}
      reviewFlow={flow}
    />,
  );
}

function withEvidence(value: ReviewTurnEvidence | null): ActivityRecordRow {
  const base = reviewOne();
  if (base.reviewTurn === undefined) throw new Error('no review turn');
  return { ...base, reviewTurn: { ...base.reviewTurn, evidence: value } };
}

describe('a review that corrected the design', () => {
  it('says who revised it, links both designs and compares them', () => {
    const opened: string[] = [];
    panel(reviewOne(), reviewAndFixSnapshot(), (id) => () => {
      opened.push(id);
    });
    expect(screen.getByTestId('verdict').textContent).toContain('Corrected the design');
    const block = screen.getByTestId('review-and-fix');
    expect(block.dataset['outcome']).toBe('revised');
    expect(block.textContent).toContain('Review and fix · turn 1');
    expect(block.textContent).toContain("the designer's draft by Designer");
    expect(block.textContent).toContain('Revised byFirst reviewer, in this review.');
    expect(block.textContent).toContain('Second reviewer, turn 2: approved it unchanged');
    expect(screen.getByTestId('flow-verdict').textContent).toBe(
      'Approved by an independent reviewer',
    );
    expect(block.textContent).not.toContain('doer-review-and-do');

    const changes = screen.getByTestId('design-changes');
    expect(changes.textContent).toContain('What this review changed');
    expect(changes.textContent).toContain('A design has no code diff.');
    const groups = within(changes).getAllByTestId('design-change-group');
    expect(groups.map((g) => g.firstElementChild?.textContent)).toEqual([
      'Design sections (2)',
      'File plans (2)',
      'Verification (1)',
    ]);
    expect(changes.textContent).toContain('src/backoff.tsnew');
    expect(changes.textContent).toContain('Retries once after a failure.');
    expect(changes.textContent).toContain('Retries three times with a backoff.');

    const drafts = within(block).getAllByRole('button', { name: "the designer's draft" });
    expect(drafts).toHaveLength(3);
    fireEvent.click(first(drafts));
    fireEvent.click(within(block).getByRole('button', { name: 'Open the reviewer revision' }));
    expect(opened).toEqual(['draft', 'publish-1']);
  });

  it('keeps the independent check apart from the reviewer’s own experiments', () => {
    panel(reviewOne(), reviewAndFixSnapshot());
    const check = screen.getByTestId('independent-check');
    expect(check.dataset['state']).toBe('observed');
    expect(screen.getByTestId('check-state').textContent).toBe('observed');
    expect(screen.getByTestId('check-summary').textContent).toContain(
      'second failure is not retried',
    );
    expect(check.textContent).toContain('a1b2c3d4e5 · tree f0e1d2c3b4');
    expect(check.textContent).toContain('Experiments returned2');
    expect(screen.queryByTestId('check-not-evidence')).toBeNull();
    const usage = screen.getByTestId('check-usage');
    expect(usage.textContent).toContain('Independent check usage');
    expect(usage.textContent).toContain('model gpt-check');
    expect(usage.textContent).toContain('effort medium');
    expect(usage.textContent).toContain('1m35s');
    expect(screen.getByTestId('check-usage-amount').textContent).toBe(
      '~$0.40 · 12.9k tokens (900 out)',
    );
    expect(screen.getByTestId('check-usage-basis').textContent).toBe(
      'API-equivalent estimate at list price, not a charge',
    );
    expect(usage.textContent).toContain("already counted in this step's cost");
    const own = screen.getByTestId('own-experiments');
    expect(own.dataset['count']).toBe('2');
    expect(own.textContent).toContain('2 experiments itself');
    expect(check.contains(own)).toBe(false);
  });

  it('reads the experiments only when the fold is opened, as text', async () => {
    api.on(ROUTE, BODY);
    panel(reviewOne(), reviewAndFixSnapshot());
    expect(api.callsTo(ROUTE)).toHaveLength(0);
    const fold = screen.getByTestId<HTMLDetailsElement>('check-experiments-fold');
    fold.open = true;
    fireEvent(fold, new Event('toggle'));
    const list = await screen.findByTestId('check-experiments');
    expect(api.callsTo(ROUTE)).toHaveLength(1);
    expect(api.last(ROUTE)?.params).toEqual({ id: 'cr-1', recordId: 'review-1' });
    expect(api.last(ROUTE)?.headers.get('Authorization')).toBe(`Bearer ${STUB_TOKEN}`);
    const experiments = within(list).getAllByTestId('check-experiment');
    expect(experiments).toHaveLength(2);
    expect(experiments[0]?.textContent).toContain('spec src/retry.spec.ts');
    expect(experiments[0]?.textContent).toContain('exit 1');
    expect(experiments[0]?.textContent).toContain('output cut');
    expect(experiments[0]?.textContent).toContain('Simulated inputs and test edits (2)');
    expect(experiments[0]?.textContent).toContain("it('<b>retries</b> twice', () => {});");
    expect(list.querySelector('b')).toBeNull();
    expect(list.querySelector('a')).toBeNull();
    expect(experiments[1]?.textContent).toContain('[link](javascript:alert(1))');
    const output = within(list).getAllByTestId('check-experiment-output')[0];
    expect(output?.tagName).toBe('PRE');
    expect(output?.className).toContain('max-h-64');
    expect(output?.className).toContain('overflow-auto');
    expect(output?.textContent).toHaveLength(LONG.length);
  });

  it('says so when the attempt holds no stored experiments (404)', async () => {
    panel(reviewOne(), reviewAndFixSnapshot());
    const fold = screen.getByTestId<HTMLDetailsElement>('check-experiments-fold');
    fold.open = true;
    fireEvent(fold, new Event('toggle'));
    expect((await screen.findByTestId('check-experiments-missing')).textContent).toBe(
      'No experiments are stored for this check.',
    );
    expect(api.unanswered).toHaveLength(1);
  });

  it('says when the experiments could not be read', async () => {
    api.refuse(ROUTE, 403, 'FORBIDDEN', 'Not allowed to read this change request');
    panel(reviewOne(), reviewAndFixSnapshot());
    const fold = screen.getByTestId<HTMLDetailsElement>('check-experiments-fold');
    fold.open = true;
    fireEvent(fold, new Event('toggle'));
    expect((await screen.findByTestId('check-experiments-failed')).textContent).toContain(
      'Not allowed to read this change request',
    );
  });
});

describe('each state of the independent check', () => {
  it.each<[ReviewEvidenceState, string, string]>([
    ['unavailable', 'unavailable', 'could not run'],
    ['interrupted', 'interrupted', 'was interrupted before it finished'],
    ['stale', 'stale', 'no longer matches the source'],
    ['timeout', 'timed out', 'ran out of time'],
  ])('%s is said plainly and is no pass', (state, label, words) => {
    panel(
      withEvidence(
        evidence(state, {
          evidenceId: null,
          experiments: 0,
          summary: 'The sandbox did not start.',
        }),
      ),
      reviewAndFixSnapshot(),
    );
    expect(screen.getByTestId('independent-check').dataset['state']).toBe(state);
    expect(screen.getByTestId('check-state').textContent).toBe(label);
    expect(screen.getByTestId('check-state').className).toContain('text-warning');
    expect(screen.getByTestId('check-not-evidence').textContent).toContain(words);
    expect(screen.getByTestId('check-summary').textContent).toBe('The sandbox did not start.');
    expect(screen.queryByTestId('check-experiments-fold')).toBeNull();
  });

  it('a review with no check says none ran', () => {
    panel(withEvidence(null), reviewAndFixSnapshot());
    expect(screen.getByTestId('independent-check').dataset['state']).toBe('none');
    expect(screen.getByTestId('check-state').textContent).toBe('did not run');
    expect(screen.getByTestId('check-state').className).not.toContain('text-success');
    expect(screen.getByTestId('check-none').textContent).toContain('No independent check ran');
    expect(screen.queryByTestId('check-usage')).toBeNull();
  });

  it('a check with no recorded session says its cost is not known', () => {
    panel(withEvidence(evidence('observed', { session: null })), reviewAndFixSnapshot());
    expect(screen.getByTestId('check-usage-none').textContent).toContain('are not known');
  });

  it.each([
    ['charged', 'charged'],
    ['unpriced', 'not priced: the cost is unknown'],
    [undefined, 'cost basis not recorded'],
  ] as const)('labels a %s cost', (provenance, words) => {
    const session = checkSession({ apiCostUsd: provenance === 'unpriced' ? null : 0.4 });
    delete session.usage;
    if (provenance === undefined) delete session.provenance;
    else session.provenance = provenance;
    panel(withEvidence(evidence('observed', { session })), reviewAndFixSnapshot());
    expect(screen.getByTestId('check-usage-basis').textContent).toBe(words);
    expect(screen.getByTestId('check-usage-amount').textContent).toBe(
      provenance === 'unpriced'
        ? 'not priced · tokens not recorded'
        : '$0.40 · tokens not recorded',
    );
  });
});

describe('the independent approval of a reviewer revision', () => {
  it('says who approved, that it was another agent, and what the revision changed', () => {
    panel(reviewTwo(), reviewAndFixSnapshot());
    expect(screen.getByTestId('verdict').textContent).toBe('Approved');
    const block = screen.getByTestId('review-and-fix');
    expect(block.dataset['outcome']).toBe('approved');
    expect(screen.getByTestId('approved-by').textContent).toBe('Second reviewer');
    expect(block.textContent).toContain(
      'a different agent from First reviewer, who revised it in turn 1',
    );
    expect(block.textContent).toContain(
      'the reviewer revision from turn 1 by First reviewer, published with no separate designer session',
    );
    expect(block.textContent).toContain('1 reviewer revision · 0 designer send-backs');
    expect(screen.queryByTestId('not-independent')).toBeNull();
    expect(screen.getByTestId('design-changes').textContent).toContain(
      'What the revision under review changed (turn 1)',
    );
    expect(screen.getByTestId('independent-check').dataset['state']).toBe('none');
  });

  it('warns when the agent that revised the design also approved it', () => {
    panel(reviewTwo({ agentId: 'agent-reviewer' }), reviewAndFixSnapshot());
    expect(screen.getByTestId('not-independent').textContent).toContain('not independent');
  });

  it('a running review shows its check before any verdict', () => {
    const base = reviewOne();
    if (base.reviewTurn === undefined) throw new Error('no review turn');
    const running = {
      ...base,
      status: 'in_progress',
      outputData: null,
      reviewTurn: { ...base.reviewTurn, outcome: null },
    };
    panel(running, reviewAndFixSnapshot({ first: running }));
    expect(screen.getByText(/No verdict yet/)).toBeTruthy();
    expect(screen.getByTestId('review-and-fix').dataset['outcome']).toBe('none');
    expect(screen.getByTestId('flow-verdict').textContent).toBe('In review');
    expect(screen.getByTestId('independent-check').dataset['state']).toBe('observed');
  });
});

describe('classic and old records', () => {
  it('a review no flow placed renders as before, with no review-and-fix block', async () => {
    const snap = classicSnapshot();
    const rejected = snap.crActivityRecords.find((r) => r.id === 'classic-review-1') ?? null;
    render(
      <ReviewPanel
        record={rejected}
        snapshot={snap}
        crId="cr-1"
        apiUrl={STUB_API_URL}
        accessToken={STUB_TOKEN}
      />,
    );
    expect(screen.getByTestId('verdict').textContent).toBe('Needs revision: 1 comment');
    expect(screen.queryByTestId('review-and-fix')).toBeNull();
    expect(screen.queryByTestId('independent-check')).toBeNull();
    expect(screen.queryByTestId('own-experiments')).toBeNull();
    await waitFor(() => {
      expect(api.callsTo(ROUTE)).toHaveLength(0);
    });
  });

  it('an old record with no verdict says so and nothing more', () => {
    const { container } = render(<ReviewPanel record={null} />);
    expect(container.textContent).toBe("No verdict yet — this review hasn't produced one.");
  });

  it('reads the flow from the snapshot when the card hands none in', () => {
    render(<ReviewPanel record={reviewTwo()} snapshot={reviewAndFixSnapshot()} />);
    expect(screen.getByTestId('approved-by').textContent).toBe('agent agent-se');
    expect(screen.getByTestId('flow-verdict').textContent).toBe(
      'Approved by an independent reviewer',
    );
    expect(screen.queryByTestId('record-link')).toBeNull();
  });
});
