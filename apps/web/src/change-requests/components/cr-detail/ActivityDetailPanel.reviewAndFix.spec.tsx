// @vitest-environment jsdom

import type { PersonAskView } from '@rogo/api-schemas';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CrProvider } from '@/change-requests/components/CrContext';

import {
  STUB_API_URL,
  STUB_TOKEN,
  type StubApi,
  stubApi,
} from '../../../../test/test-kit/stub-api';
import type { CrSnapshot } from '../../lib/snapshotTypes';
import { ActivityDetailPanel } from './ActivityDetailPanel';
import {
  AGENTS,
  classicSnapshot,
  DESIGN,
  REVIEW,
  reviewAndFixSnapshot,
} from './review/__fixtures__/reviewAndFix';

const ASKS = 'GET /api/change-requests/:id/asks';
const EVIDENCE = 'GET /api/change-requests/:id/attempts/:recordId/review-evidence';

const ASK: PersonAskView = {
  id: '00000000-0000-4000-8000-000000000001',
  changeRequestId: '00000000-0000-4000-8000-000000000002',
  activityType: REVIEW,
  stepKey: 's4',
  activityRecordId: 'review-2',
  state: 'asked',
  ticketId: null,
  ticketStatus: 'resolved',
  items: [
    {
      mark: 'ask',
      item: {
        kind: 'question',
        id: 'q1',
        question: 'Should the retry give up after three tries or keep going?',
        why: 'The request does not say.',
        affects: ['retry'],
        options: [
          { id: 'three', label: 'Give up after three', detail: 'Bounded.', recommended: true },
          { id: 'forever', label: 'Keep going', detail: 'Unbounded.' },
        ],
      },
    },
  ],
  judge: { status: 'judged', tries: 1, verdicts: [] },
  answers: [{ itemId: 'q1', answer: { optionId: 'three' } }],
  answeredBy: 'jana',
  answeredAt: '2026-01-01T00:08:00Z',
  createdAt: '2026-01-01T00:07:00Z',
  chat: { available: false, reason: 'no_session' },
};

function first(list: readonly HTMLElement[]): HTMLElement {
  const found = list.at(0);
  if (found === undefined) throw new Error('nothing found');
  return found;
}

let api: StubApi;

beforeEach(() => {
  api = stubApi().install();
  api.on('GET /api/change-requests/:id/deliverables', { dir: 'x', files: [] });
  api.on(ASKS, []);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function card(
  snap: CrSnapshot,
  activityType: string,
  nodeId: string,
  onSelect?: (nodeId: string, activityType: string) => void,
) {
  return (
    <CrProvider crId="cr-1" apiUrl={STUB_API_URL} accessToken={STUB_TOKEN}>
      <ActivityDetailPanel
        snapshot={snap}
        activityType={activityType}
        phaseId={null}
        nodeId={nodeId}
        apiUrl={STUB_API_URL}
        accessToken={STUB_TOKEN}
        agents={AGENTS}
        onSelect={onSelect}
      />
    </CrProvider>
  );
}

function open(tab: string): void {
  fireEvent.click(screen.getByTestId(`step-tab-${tab}`));
}

describe('the review card of a review-and-fix gate', () => {
  it('shows the path from the draft to the independent approval on its summary and round tabs', () => {
    render(card(reviewAndFixSnapshot(), REVIEW, 's4'));
    const flow = within(screen.getByTestId('step-summary')).getByTestId('review-flow');
    expect(flow.dataset['verdict']).toBe('approved');
    expect(flow.textContent).toContain('Review and fix');
    expect(flow.textContent).not.toContain('doer-review-and-do');
    expect(within(flow).getByTestId('review-flow-draft').textContent).toBe('Designer');
    expect(within(flow).getByTestId('review-flow-revisions').textContent).toBe('1');
    expect(within(flow).getByTestId('review-flow-send-backs').textContent).toBe('0');
    expect(within(flow).getByTestId('review-flow-verdict').textContent).toBe(
      'Approved by an independent reviewer',
    );

    open('round-1');
    const first = screen.getByTestId('round-tab');
    expect(within(first).getByTestId('summary-outcome').textContent).toContain(
      'Round 1 of 2: Corrected by the reviewer',
    );
    const turns = within(first)
      .getAllByTestId('review-flow-turn')
      .map((t) => t.textContent);
    expect(turns).toEqual([
      'Turn 1: First reviewer reviewed the draft and corrected it. Published as a reviewer revision, with no separate designer session.',
      'Turn 2: Second reviewer reviewed the reviewer revision and approved it unchanged.',
    ]);
    expect(within(first).getByTestId('review-flow-draft').textContent).toBe('Designer');
    expect(within(first).getByTestId('review-flow-approval').textContent).toBe(
      'Independently approved by Second reviewer in turn 2.',
    );
    open('round-2');
    expect(screen.getByTestId('summary-outcome').textContent).toContain('Round 2 of 2: Approved');
  });

  it('keeps the approval visible beside an issue knowingly left open', async () => {
    api.on(ASKS, [ASK]);
    render(card(reviewAndFixSnapshot(), REVIEW, 's4', vi.fn()));
    open('detail');
    const notes = screen.getByTestId('review-turn-notes');
    expect(within(notes).getByTestId('notes-verdict').textContent).toBe('approved');
    expect(within(notes).getByTestId('notes-check').textContent).toBe(
      'independent check did not run',
    );
    expect(within(notes).getByTestId('notes-deferred-count').textContent).toBe('1 issue left open');
    expect(within(notes).getByTestId('approved-with-open').textContent).toBe(
      'Approved, with 1 issue knowingly left open.',
    );
    expect(within(notes).getByTestId('notes-changed').textContent).toBe(
      'Nothing: it approved the design as it was reviewed.',
    );
    const deferred = within(notes).getByTestId('deferred-issues');
    expect(deferred.textContent).toContain('Issues knowingly left open (1)');
    expect(deferred.textContent).toContain('The backoff ceiling is not set. Left for planning.');
    expect(within(deferred).getByTestId('record-link').dataset['record']).toBe('publish-1');
    const plain = within(notes).getByTestId('reviewer-notes');
    expect(plain.textContent).toContain('This will be deferred to a later stage');
    expect(within(plain).queryByText('left open')).toBeNull();
    expect(screen.getByTestId('verdict').textContent).toBe('Approved');

    const questions = await within(notes).findByTestId('review-questions');
    expect(questions.textContent).toContain(
      'Should the retry give up after three tries or keep going?',
    );
    expect(questions.textContent).toContain('jana answered: Give up after three');
    expect(api.last(ASKS)?.params).toEqual({ id: 'cr-1' });
  });

  it('says what a correcting review changed and that its check was observed', async () => {
    render(card(reviewAndFixSnapshot(), REVIEW, 's4'));
    open('detail');
    fireEvent.click(screen.getByRole('button', { name: /cycle 1/ }));
    const notes = screen.getByTestId('review-turn-notes');
    expect(within(notes).getByTestId('notes-verdict').textContent).toBe('corrected it');
    expect(within(notes).getByTestId('notes-check').textContent).toBe('independent check observed');
    expect(within(notes).getByTestId('notes-changed').textContent).toBe(
      'It corrected 2 design sections, 2 file plans and 1 verification entry. The comparison is below.',
    );
    expect(within(notes).queryByTestId('deferred-issues')).toBeNull();
    expect(within(notes).getByTestId('reviewer-notes').textContent).toContain('Reviewer notes (1)');
    expect((await within(notes).findByTestId('review-questions-none')).textContent).toBe(
      'This review asked a person nothing.',
    );
    expect(api.callsTo(EVIDENCE)).toHaveLength(0);
  });

  it('opens the delivery a review names: another round here, another step through the rail', () => {
    const onSelect = vi.fn();
    render(card(reviewAndFixSnapshot(), REVIEW, 's4', onSelect));
    open('detail');
    const block = screen.getByTestId('review-and-fix');
    fireEvent.click(within(block).getByRole('button', { name: 'turn 1' }));
    expect(onSelect).not.toHaveBeenCalled();
    expect(screen.getByTestId('review-and-fix').dataset['outcome']).toBe('revised');
    expect(screen.getByTestId('past-cycle-note')).toBeTruthy();

    fireEvent.click(
      within(screen.getByTestId('review-and-fix')).getByRole('button', {
        name: 'Open the reviewer revision',
      }),
    );
    expect(onSelect).toHaveBeenCalledWith('s4', DESIGN);

    fireEvent.click(
      within(screen.getByTestId('review-and-fix')).getByRole('button', { name: 'turn 1' }),
    );
    fireEvent.click(
      first(
        within(screen.getByTestId('review-and-fix')).getAllByRole('button', {
          name: "the designer's draft",
        }),
      ),
    );
    expect(onSelect).toHaveBeenLastCalledWith('s3', DESIGN);
  });

  it('marks a deferred issue on the Comments tab and leaves a prose note a note', () => {
    render(card(reviewAndFixSnapshot(), REVIEW, 's4'));
    open('comments');
    const marks = screen.getAllByTestId('comment-deferred');
    expect(marks).toHaveLength(1);
    expect(marks[0]?.textContent).toContain('left open');
    expect(screen.getByText(/This will be deferred to a later stage/)).toBeTruthy();
  });
});

describe('the design card of a review-and-fix gate', () => {
  it('labels the publication a reviewer revision with no designer session', () => {
    const onSelect = vi.fn();
    render(card(reviewAndFixSnapshot(), DESIGN, 's4', onSelect));
    open('detail');
    const note = screen.getByTestId('reviewer-revision-note');
    expect(note.textContent).toContain('Reviewer revision.');
    expect(note.textContent).toContain(
      'First reviewer corrected the design while reviewing it in turn 1',
    );
    expect(note.textContent).toContain('No separate designer session ran for it');
    expect(screen.getByTestId('detailed-design-panel')).toBeTruthy();
    fireEvent.click(within(note).getByRole('button', { name: 'Open the review it comes from' }));
    expect(onSelect).toHaveBeenCalledWith('s4', REVIEW);
  });

  it('the designer’s own step shows the flow its draft went through', () => {
    render(card(reviewAndFixSnapshot(), DESIGN, 's3'));
    const flow = screen.getByTestId('review-flow');
    expect(within(flow).getByTestId('review-flow-revisions').textContent).toBe('1');
    open('detail');
    expect(screen.queryByTestId('reviewer-revision-note')).toBeNull();
  });
});

describe('classic history', () => {
  it('a gate that hands back to its designer shows no review-and-fix surface and asks nothing new', async () => {
    render(card(classicSnapshot(), REVIEW, 's4'));
    expect(screen.queryByTestId('review-flow')).toBeNull();
    open('round-1');
    expect(screen.getByTestId('summary-outcome').textContent).toContain('Round 1 of 2: Sent back');
    expect(screen.queryByTestId('review-flow')).toBeNull();
    expect(screen.queryByTestId('round-reviewer-revision')).toBeNull();
    open('detail');
    expect(screen.getByTestId('verdict').textContent).toBe('Approved');
    expect(screen.queryByTestId('review-turn-notes')).toBeNull();
    expect(screen.queryByTestId('review-and-fix')).toBeNull();
    expect(screen.queryByTestId('independent-check')).toBeNull();
    open('comments');
    expect(screen.getByText(/Deferred to planning, says an old note in prose/)).toBeTruthy();
    expect(screen.queryByTestId('comment-deferred')).toBeNull();
    await waitFor(() => {
      expect(api.callsTo(ASKS)).toHaveLength(0);
    });
    expect(api.callsTo(EVIDENCE)).toHaveLength(0);
  });

  it('the classic design card carries no reviewer revision note', () => {
    render(card(classicSnapshot(), DESIGN, 's4'));
    expect(screen.queryByTestId('review-flow')).toBeNull();
    open('detail');
    expect(screen.queryByTestId('reviewer-revision-note')).toBeNull();
  });
});
