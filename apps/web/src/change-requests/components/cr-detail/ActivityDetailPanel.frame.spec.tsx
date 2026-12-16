// @vitest-environment jsdom
// The step card's frame (_plans/activity-view-rework/implementation-plan.md Phase 2): Summary ·
// Detail · Round N · Comments · Transcript. The card opens on Summary, which leads with what needs
// the person; Detail is today's card; a round tab exists only when the step ran more than one
// round in the run shown; the picker changes Detail and the Transcript, never Summary or the
// header. A panel member's card is on the same frame, with no round tabs of its own.

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CrProvider } from '@/change-requests/components/CrContext';

import type { ActivityRecordRow, CrSnapshot } from '../../lib/snapshotTypes';
import {
  m1,
  panelRound,
  REVIEW,
  restarted,
  reviewTicket,
  round1,
  round2,
  twoRounds,
} from './__fixtures__/stepCardRounds';
import { ActivityDetailPanel } from './ActivityDetailPanel';

function renderCard(snap: CrSnapshot, memberRecordId?: string): void {
  render(
    <CrProvider crId="cr-1" apiUrl="http://api.test" accessToken="t">
      <ActivityDetailPanel
        snapshot={snap}
        activityType={REVIEW}
        phaseId={null}
        apiUrl="http://api.test"
        accessToken="t"
        member={
          memberRecordId === undefined
            ? null
            : { activityType: REVIEW, phaseId: null, memberRecordId }
        }
      />
    </CrProvider>,
  );
}

function tabKeys(): string[] {
  return within(screen.getByTestId('step-tabs'))
    .getAllByRole('button')
    .map((b) => (b.dataset['testid'] ?? '').replace('step-tab-', ''));
}

function activeTab(): string | undefined {
  return within(screen.getByTestId('step-tabs'))
    .getAllByRole('button')
    .find((b) => b.getAttribute('aria-current') === 'true')
    ?.dataset['testid']?.replace('step-tab-', '');
}

function openTab(key: string): void {
  fireEvent.click(screen.getByTestId(`step-tab-${key}`));
}

function headerState(): string | null {
  return within(screen.getByTestId('step-header')).getByTestId('step-state').textContent;
}

function verdictOf(row: ActivityRecordRow, verdict: string): ActivityRecordRow {
  return { ...row, outputData: { ...row.outputData, payload: { verdict } } };
}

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

beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn((input: string | URL) =>
      Promise.resolve(
        Response.json({
          data: String(input).includes('/api/next-actions')
            ? TICKET_OFFERS
            : { dir: 'x', files: [] },
        }),
      ),
    ),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('step card — the tab set', () => {
  it('Summary, Detail, a tab per round, Comments, Transcript — and it opens on Summary', () => {
    renderCard(twoRounds());
    expect(tabKeys()).toEqual([
      'summary',
      'detail',
      'round-1',
      'round-2',
      'comments',
      'transcript',
    ]);
    expect(activeTab()).toBe('summary');
    expect(screen.getByTestId('step-summary')).toBeTruthy();
    expect(screen.queryByTestId('step-detail')).toBeNull();
  });

  it('the header keeps the step, its state and duration; the rest is at the top of Detail', () => {
    renderCard(twoRounds());
    const header = screen.getByTestId('step-header');
    expect(within(header).getByRole('heading', { level: 2 }).textContent).toBe('Design Review');
    expect(within(header).getByTestId('step-header-duration')).toBeTruthy();
    expect(header.textContent).not.toContain('(no agent)');
    expect(screen.queryByTestId('step-meta')).toBeNull();
    openTab('detail');
    expect(
      within(screen.getByTestId('step-detail')).getByTestId('step-meta').textContent,
    ).toContain('(no agent)');
  });

  it('with nothing that needs the person and no verdict, the Summary shows the owner line only', () => {
    renderCard(twoRounds());
    const summary = screen.getByTestId('step-summary');
    expect(within(summary).queryByTestId('waiting-for-you')).toBeNull();
    expect(within(summary).queryByTestId('summary-failure')).toBeNull();
    expect(within(summary).queryByTestId('summary-outcome')).toBeNull();
    expect(summary.textContent).toBe(within(summary).getByTestId('owner-line').textContent);
  });

  it('Comments and Transcript only with content', () => {
    renderCard(
      twoRounds({
        crActivityRecords: [
          { ...round1, comments: [] },
          { ...round2, comments: [], transcript: [] },
        ],
      }),
    );
    expect(tabKeys()).toEqual(['summary', 'detail', 'round-1', 'round-2']);
  });
});

describe('step card — Summary leads with what needs the person', () => {
  it('the open ticket’s ask and its actions are on the tab the card opens on', async () => {
    renderCard(twoRounds({ openTickets: [reviewTicket()] }));
    const waiting = within(screen.getByTestId('step-summary')).getByTestId('waiting-for-you');
    expect(waiting.textContent).toContain('Waiting for you');
    expect(await within(waiting).findByRole('button', { name: 'Approve' })).toBeTruthy();
    expect(within(waiting).getByRole('button', { name: 'Reject' })).toBeTruthy();
  });

  it('a failed latest run says so on Summary, in plain words; the raw message is in Detail', () => {
    renderCard(
      twoRounds({
        crActivityRecords: [round1, { ...round2, status: 'failed', errorMessage: 'gave up' }],
      }),
    );
    const summary = screen.getByTestId('step-summary');
    expect(within(summary).getByTestId('summary-failure-line').textContent).toContain(
      'This step failed',
    );
    expect(summary.textContent).not.toContain('gave up');
    openTab('detail');
    expect(screen.getByTestId('step-failed').textContent).toBe('This step failed. gave up');
  });
});

describe('step card — round tabs', () => {
  it('none for a step with one round', () => {
    renderCard(panelRound());
    expect(tabKeys().filter((k) => k.startsWith('round-'))).toEqual([]);
  });

  it('counts the run shown only: a restarted run’s rounds are no tabs', () => {
    renderCard(restarted());
    expect(tabKeys().filter((k) => k.startsWith('round-'))).toEqual(['round-1', 'round-2']);
  });

  it('labels each round, with its verdict’s mark when it is plain', () => {
    renderCard(
      twoRounds({
        crActivityRecords: [verdictOf(round1, 'revise'), verdictOf(round2, 'approve')],
      }),
    );
    expect(screen.getByTestId('step-tab-round-1').textContent).toBe('Round 1↺');
    expect(screen.getByTestId('step-tab-round-2').textContent).toBe('Round 2✓');
    expect(
      screen.getByTestId('step-tab-round-1').querySelector('[aria-hidden="true"]')?.textContent,
    ).toBe('↺');
  });

  it('no mark for a round without a verdict', () => {
    renderCard(twoRounds());
    expect(screen.getByTestId('step-tab-round-1').textContent).toBe('Round 1');
  });

  it('a round tab opens on its own, away from Summary and Detail', () => {
    renderCard(twoRounds());
    openTab('round-1');
    expect(activeTab()).toBe('round-1');
    expect(screen.queryByTestId('step-summary')).toBeNull();
    expect(screen.queryByTestId('step-detail')).toBeNull();
  });
});

describe('step card — the cycle picker changes Detail and the Transcript only', () => {
  it('is under Detail, never on Summary', () => {
    renderCard(twoRounds());
    expect(screen.queryByTestId('cycle-picker')).toBeNull();
    openTab('detail');
    expect(within(screen.getByTestId('step-detail')).getAllByTestId('cycle-chip')).toHaveLength(2);
  });

  it('an earlier round picked: Detail reads it, the header and Summary keep the latest', async () => {
    renderCard(twoRounds({ openTickets: [reviewTicket()] }));
    openTab('detail');
    const [first] = screen.getAllByTestId('cycle-chip');
    if (first === undefined) throw new Error('no chip');
    fireEvent.click(first);

    const detail = screen.getByTestId('step-detail');
    expect(within(detail).getByTestId('step-state').textContent).toBe('done');
    expect(within(detail).getByTestId('past-cycle-note')).toBeTruthy();
    expect(within(detail).queryByTestId('waiting-for-you')).toBeNull();
    expect(headerState()).toBe('waiting for you');

    openTab('summary');
    expect(screen.getByTestId('waiting-for-you')).toBeTruthy();
    expect(headerState()).toBe('waiting for you');

    openTab('transcript');
    expect(await screen.findByText('thinking of round-one')).toBeTruthy();
    expect(screen.queryByText('thinking of round-two')).toBeNull();

    openTab('detail');
    expect(screen.getByTestId('past-cycle-note')).toBeTruthy();
  });
});

describe('panel member card — the same frame', () => {
  it('Summary and Detail, no round tabs, and it opens on Summary', () => {
    renderCard(panelRound(), m1.id);
    expect(tabKeys()).toEqual(['summary', 'detail', 'comments', 'transcript']);
    expect(activeTab()).toBe('summary');
    expect(screen.getByTestId('panel-member-summary')).toBeTruthy();
    expect(screen.getByTestId('panel-member-verdict').textContent).toBe('approved');
  });

  it('its run’s particulars and its documents are on Detail', () => {
    renderCard(panelRound(), m1.id);
    const card = screen.getByTestId('panel-member-card');
    expect(card.textContent).not.toContain('cycle 2');
    expect(screen.queryByText(/What this step produced/)).toBeNull();
    openTab('detail');
    const detail = screen.getByTestId('panel-member-detail');
    expect(detail.textContent).toContain('cycle 2');
    expect(within(detail).getByText(/What this step produced/)).toBeTruthy();
  });
});
