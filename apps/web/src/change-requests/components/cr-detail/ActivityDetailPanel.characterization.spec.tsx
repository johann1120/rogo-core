// @vitest-environment jsdom
// Characterization (_plans/activity-view-rework/implementation-plan.md 0.2): today's step card as
// the activity data model left it, on run-tree snapshots. The rework moves this body under a
// Detail tab and adds Summary / Round N tabs; every assertion here is on content, and every way
// of reaching content goes through the helpers below (`openDetail`, `pickRound`, `openComments`,
// `openTranscript`, `openPreviewDoc`) — the only lines the rework may change.

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CrProvider } from '@/change-requests/components/CrContext';
import { record, snapshot } from '@/shared/lib/__fixtures__/snapshot';

import type { ActivityRecordRow, CrSnapshot } from '../../lib/snapshotTypes';
import {
  consolidator,
  m1,
  m2,
  panelInEndedRun,
  panelRound,
  REVIEW,
  redone,
  restarted,
  reviewTicket,
  round1,
  round2,
  twoRounds,
} from './__fixtures__/stepCardRounds';
import { ActivityDetailPanel } from './ActivityDetailPanel';

// ── Navigation: the only part the rework may change ─────────────────────────

/** The card opens on Summary; today's body is its Detail tab. */
function openDetail(): void {
  fireEvent.click(screen.getByTestId('step-tab-detail'));
}

/** The n-th (1-based) round chip of the step's picker, clicked. */
function pickRound(n: number): void {
  openDetail();
  const chip = screen.getAllByTestId('cycle-chip').at(n - 1);
  if (chip === undefined) throw new Error(`no round chip ${String(n)}`);
  fireEvent.click(chip);
}

/** The step's comments on screen. */
function openComments(): void {
  openDetail();
  fireEvent.click(screen.getByRole('button', { name: 'Comments' }));
}

/** The shown run's transcript on screen. */
function openTranscript(): void {
  openDetail();
  fireEvent.click(screen.getByRole('button', { name: 'Transcript' }));
}

/** A document the shown run produced, opened. */
function openPreviewDoc(path: string): void {
  openDetail();
  fireEvent.click(screen.getByText(/What this step produced/));
  fireEvent.click(screen.getByRole('button', { name: path }));
}

// ── Rendering ───────────────────────────────────────────────────────────────

// Every step-files read answers one `notes.md`; every committed file read answers the record it
// was asked for, so a spec can tell whose file opened. The transcript's trace read fails (the
// stored transcript is shown as is).
// A review ticket's offers as the api answers them (_plans/next-actions.md 5.2).
const TICKET_OFFERS = {
  subject: { type: 'ticket', id: 't', version: 'v' },
  offers: (['approve', 'reject'] as const).map((kind, index) => ({
    subject: { type: 'ticket', id: 't', version: 'v' },
    mode: 'command' as const,
    kind,
    label: kind === 'approve' ? 'Approve' : 'Reject',
    meaning: 'm',
    consequence: { keeps: 'Keeps the work so far.', drops: null },
    primary: index === 0,
  })),
};

function stubApi() {
  const fetch = vi.fn((input: string | URL) => {
    const url = String(input);
    if (url.includes('/api/next-actions'))
      return Promise.resolve(Response.json({ data: TICKET_OFFERS }));
    if (url.includes('/step-files')) {
      return Promise.resolve(
        Response.json({ data: { dir: 'x/steps/s1', files: ['x/steps/s1/notes.md'] } }),
      );
    }
    if (url.includes('/file?committed=1')) {
      const id = new URL(url).searchParams.get('activityRecordId') ?? 'none';
      return Promise.resolve(Response.json({ data: { content: `# Notes\n\nnotes of ${id}` } }));
    }
    return Promise.resolve(Response.json({ error: { code: 'NOT_STUBBED' } }, { status: 500 }));
  });
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

function renderCard(
  snap: CrSnapshot,
  over: { activityType?: string; memberRecordId?: string; onBackToStep?: () => void } = {},
) {
  const activityType = over.activityType ?? REVIEW;
  render(
    <CrProvider crId="cr-1" apiUrl="http://api.test" accessToken="t">
      <ActivityDetailPanel
        snapshot={snap}
        activityType={activityType}
        phaseId={null}
        apiUrl="http://api.test"
        accessToken="t"
        member={
          over.memberRecordId === undefined
            ? null
            : { activityType, phaseId: null, memberRecordId: over.memberRecordId }
        }
        onBackToStep={over.onBackToStep}
      />
    </CrProvider>,
  );
  // Today's card is the Detail tab: the card is read there.
  openDetail();
}

// The card with the latest round's record changed, rendered afresh.
function shownWith(over: Partial<ActivityRecordRow>): HTMLElement {
  cleanup();
  renderCard(twoRounds({ crActivityRecords: [round1, { ...round2, ...over }] }));
  openDetail();
  return card();
}

// Today's card: the step card's Detail tab (its header now names the latest run only).
function card(): HTMLElement {
  return screen.getByTestId('step-detail');
}

// The header's state chip (a Runs list repeats the chip per run, below it).
function stateChip(root: HTMLElement): string {
  return within(root).getAllByTestId('step-state')[0]?.textContent ?? '';
}

beforeEach(() => {
  stubApi();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('step card — actions belong to the latest round (characterization)', () => {
  it('the latest round of the current run shows the ticket’s actions, and no past-round note', async () => {
    renderCard(twoRounds({ openTickets: [reviewTicket()] }));
    openDetail();
    expect(stateChip(card())).toBe('waiting for you');
    const waiting = screen.getByTestId('waiting-for-you');
    expect(waiting.textContent).toContain('Waiting for you');
    expect(await within(waiting).findByRole('button', { name: 'Approve' })).toBeTruthy();
    expect(within(waiting).getByRole('button', { name: 'Reject' })).toBeTruthy();
    expect(screen.queryByTestId('past-cycle-note')).toBeNull();
  });

  it('an earlier round is a read: no actions, its own state, and the note naming the latest', () => {
    renderCard(twoRounds({ openTickets: [reviewTicket()] }));
    pickRound(1);
    expect(screen.queryByTestId('waiting-for-you')).toBeNull();
    expect(screen.queryByTestId('approve')).toBeNull();
    expect(stateChip(card())).toBe('done');
    expect(screen.getByTestId('past-cycle-note').textContent).toBe(
      'Showing an earlier run — the step is on cycle 2. Nothing here acts on it.',
    );
  });

  it('going back to the latest round brings the actions back', () => {
    renderCard(twoRounds({ openTickets: [reviewTicket()] }));
    pickRound(1);
    pickRound(2);
    expect(screen.getByTestId('waiting-for-you')).toBeTruthy();
    expect(screen.queryByTestId('past-cycle-note')).toBeNull();
  });

  // The note names the latest chip by its label: after a redo back at gate cycle 1, round 1 and
  // the redo's round 3 both read "cycle 1", so the note says the step is on the cycle being read.
  it('after a redo, round 1 is an earlier run though the note names the same cycle', () => {
    renderCard(redone({ openTickets: [reviewTicket()] }));
    expect(screen.getAllByTestId('cycle-chip').map((c) => c.textContent)).toEqual([
      'cycle 1',
      'cycle 2',
      'cycle 1',
    ]);
    expect(screen.getByTestId('waiting-for-you')).toBeTruthy();
    pickRound(1);
    expect(screen.queryByTestId('waiting-for-you')).toBeNull();
    expect(screen.getByTestId('past-cycle-note').textContent).toContain('the step is on cycle 1');
    openPreviewDoc('round-one.md');
    expect(screen.getByText('body of round-one')).toBeTruthy();
  });

  it('a restarted run’s rounds are not offered, and its content is not on the card', () => {
    renderCard(restarted());
    expect(screen.getAllByTestId('cycle-chip').map((c) => c.textContent)).toEqual([
      'cycle 1',
      'cycle 2',
    ]);
    expect(card().textContent).not.toContain('old-round');
  });
});

describe('step card — documents of the shown round (characterization)', () => {
  it('opens the latest round’s produced document by default', () => {
    renderCard(twoRounds());
    openPreviewDoc('round-two.md');
    expect(screen.getByText('body of round-two')).toBeTruthy();
    expect(screen.queryByText('round-one.md')).toBeNull();
  });

  it('opens an earlier round’s own document once that round is picked', () => {
    renderCard(twoRounds());
    pickRound(1);
    openPreviewDoc('round-one.md');
    expect(screen.getByText('body of round-one')).toBeTruthy();
  });

  it('lists the shown round’s step folder and opens a file from it, read at that record', async () => {
    const fetch = stubApi();
    renderCard(twoRounds());
    pickRound(1);
    openDetail();
    fireEvent.click(await screen.findByText('Files (1)'));
    fireEvent.click(screen.getByRole('button', { name: 'x/steps/s1/notes.md' }));
    expect(await screen.findByText(`notes of ${round1.id}`)).toBeTruthy();
    const urls = fetch.mock.calls.map(([u]) => String(u));
    expect(urls.findLast((u) => u.includes('/step-files'))).toContain(
      `stepKey=${encodeURIComponent('s1/cycle-1')}&activityRecordId=${round1.id}`,
    );
  });
});

describe('step card — comments and transcript (characterization)', () => {
  it('the Comments view lists every round’s comments of the current run, whichever round is shown', () => {
    renderCard(twoRounds());
    pickRound(1);
    openComments();
    expect(screen.getByText('comment of round-one')).toBeTruthy();
    expect(screen.getByText('comment of round-two')).toBeTruthy();
  });

  it('a restarted run’s comments are not among them', () => {
    renderCard(restarted());
    openComments();
    expect(screen.getByText('comment of round-two')).toBeTruthy();
    expect(screen.queryByText(/comment of old-round/)).toBeNull();
  });

  it('a step with no comment offers no comments view', () => {
    const bare = { ...round2, comments: [] };
    renderCard(twoRounds({ crActivityRecords: [{ ...round1, comments: [] }, bare] }));
    openDetail();
    expect(screen.queryByRole('button', { name: 'Comments' })).toBeNull();
  });

  it('the transcript is the shown round’s: the latest, then the one picked', async () => {
    renderCard(twoRounds());
    openTranscript();
    expect(await screen.findByText('thinking of round-two')).toBeTruthy();
    pickRound(1);
    openTranscript();
    expect(await screen.findByText('thinking of round-one')).toBeTruthy();
    expect(screen.queryByText('thinking of round-two')).toBeNull();
  });

  it('a round with no transcript offers no transcript view', () => {
    renderCard(twoRounds({ crActivityRecords: [round1, { ...round2, transcript: [] }] }));
    openDetail();
    expect(screen.queryByRole('button', { name: 'Transcript' })).toBeNull();
  });
});

describe('step card — the state chip (characterization)', () => {
  const cases: [string, Partial<ActivityRecordRow>, boolean, string][] = [
    ['done', { status: 'success', deliveredSha: 'abc1234def' }, false, 'done'],
    ['failed', { status: 'failed', errorMessage: 'the agent gave up' }, false, 'failed'],
    ['running', { status: 'in_progress', completedAt: null }, false, 'running'],
    ['waiting (open ticket)', { status: 'success' }, true, 'waiting for you'],
    ['waiting (announced)', { status: 'waiting' }, false, 'waiting for you'],
    [
      'delivered-invalid',
      {
        status: 'success',
        outputData: { deliverable: { state: 'invalid', reasons: ['no VERDICT line'] } },
      },
      true,
      'delivered, needs fixing',
    ],
  ];

  it.each(cases)('%s: the latest round reads its derived state', (_name, over, open, label) => {
    renderCard(
      twoRounds({
        crActivityRecords: [round1, { ...round2, ...over }],
        openTickets: open ? [reviewTicket()] : [],
      }),
    );
    openDetail();
    expect(stateChip(card())).toBe(label);
  });

  it('each state says its sentence on the card', () => {
    expect(
      within(shownWith({ status: 'failed', errorMessage: 'the agent gave up' })).getByTestId(
        'step-failed',
      ).textContent,
    ).toBe('This step failed. the agent gave up');
    expect(shownWith({ status: 'in_progress', completedAt: null }).textContent).toContain(
      'Working. A headless step has nothing to show until it submits its result',
    );
    expect(
      within(
        shownWith({
          outputData: { deliverable: { state: 'invalid', reasons: ['no VERDICT line'] } },
        }),
      ).getByTestId('delivered-invalid').textContent,
    ).toContain('no VERDICT line');
  });

  it('an earlier round reads its own state, never the ticket’s', () => {
    renderCard(
      twoRounds({
        crActivityRecords: [{ ...round1, status: 'failed', errorMessage: 'boom' }, round2],
        openTickets: [reviewTicket()],
      }),
    );
    pickRound(1);
    expect(stateChip(card())).toBe('failed');
  });
});

describe('panel member card — read-only (characterization)', () => {
  it('shows the member’s verdict, the read-only note, the round’s cycle and no actions', () => {
    renderCard(panelRound({ openTickets: [reviewTicket()] }), { memberRecordId: m1.id });
    const member = screen.getByTestId('panel-member-card');
    expect(screen.getByTestId('panel-member-title').textContent).toBe(
      'Panel member m1 of Design Review',
    );
    expect(screen.getByTestId('panel-member-verdict').textContent).toBe('approved');
    expect(screen.getByTestId('panel-member-note').textContent).toBe(
      "One member's own run, read-only. The step's state and verdict are its consolidator's.",
    );
    // The member's records were told cycle 1; the stored round says 2.
    expect(member.textContent).toContain('cycle 2');
    expect(stateChip(member)).toBe('done');
    expect(screen.queryByTestId('waiting-for-you')).toBeNull();
    expect(screen.queryByTestId('approve')).toBeNull();
    expect(screen.queryByTestId('cycle-picker')).toBeNull();
    expect(screen.queryByTestId('past-cycle-note')).toBeNull();
    expect(screen.queryByTestId('step-card')).toBeNull();
  });

  it('opens the member’s own document, comments and transcript', async () => {
    renderCard(panelRound(), { memberRecordId: m1.id });
    openPreviewDoc('m1-review.md');
    expect(screen.getByText('body of m1 review')).toBeTruthy();
    cleanup();
    renderCard(panelRound(), { memberRecordId: m1.id });
    openComments();
    expect(screen.getByText('comment of m1')).toBeTruthy();
    openTranscript();
    expect(await screen.findByText('thinking of m1')).toBeTruthy();
  });

  it('reads its own step folder, at its own record', async () => {
    renderCard(panelRound(), { memberRecordId: m1.id });
    openDetail();
    fireEvent.click(await screen.findByText('Files (1)'));
    fireEvent.click(screen.getByRole('button', { name: 'x/steps/s1/notes.md' }));
    expect(await screen.findByText(`notes of ${m1.id}`)).toBeTruthy();
  });

  it('the other member shows its own verdict, not the consolidator’s', () => {
    renderCard(panelRound(), { memberRecordId: m2.id });
    expect(screen.getByTestId('panel-member-verdict').textContent).toBe('revision requested');
  });

  it('the step’s own card is the consolidator’s, its ticket actions there', () => {
    renderCard(panelRound({ openTickets: [reviewTicket()] }));
    expect(screen.queryByTestId('panel-member-card')).toBeNull();
    expect(screen.getByTestId('waiting-for-you')).toBeTruthy();
    expect(card().textContent).not.toContain('One member');
    // Its Technical details are the consolidator's record: the step's own folder.
    fireEvent.click(screen.getByText('Technical details'));
    expect(card().textContent).toContain('step-gate--design_review/cycle-1');
    expect(consolidator.inputData?.['stepKey']).toBe('step-gate--design_review/cycle-1');
  });

  it('a member of a restarted run opens no member card: the step’s card shows instead', () => {
    renderCard(panelInEndedRun(), { memberRecordId: m1.id });
    expect(screen.queryByTestId('panel-member-card')).toBeNull();
    expect(screen.getByTestId('step-card')).toBeTruthy();
  });
});

describe('step card — the latest round is the default view (characterization)', () => {
  it('a step that never ran says so', () => {
    renderCard(snapshot({ crActivityRecords: [record({ activityType: 'solution_architect' })] }));
    openDetail();
    expect(card().textContent).toContain('No runs yet.');
  });

  it('the latest round is current in the picker and its content is shown', async () => {
    renderCard(twoRounds());
    const chips = screen.getAllByTestId('cycle-chip');
    expect(chips.map((c) => c.getAttribute('aria-current'))).toEqual([null, 'true']);
    openTranscript();
    await waitFor(() => {
      expect(screen.getByText('thinking of round-two')).toBeTruthy();
    });
  });
});
