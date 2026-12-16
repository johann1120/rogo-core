// @vitest-environment jsdom
// A past CR on the CR page (obligation-list-review-and-scoped-revision 5.7, 5.9): lens rounds, an
// L3 panel, two questions rounds with provisional verdicts, review threads carried on the
// records, and the refuter in a phase's code-review round. The old flow's dedicated views are
// gone — the threads panel, the refuter's panel, the questions notes — and the page no longer
// reads the review threads; the record classifiers stay, so the gate cycles and the obligation
// ledgers read as they did, and the refuter's and the answer round's records open as ordinary
// steps. Its review follow-ups (decision 5) are read from the work item proposals API and listed
// under each review's ledger.

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { StaticCrFollowUps } from '@/change-requests/features/review-follow-ups/api';
import { CrProvider } from '../CrContext';
import { ANSWERS, L3, PRODUCER, SECURITY } from './__fixtures__/lensCycles';
import {
  CODE_FOLLOW_UP,
  CODE_L3,
  OPS_FOLLOW_UP,
  PAST_FOLLOW_UPS,
  PHASE_ID,
  pastCrSnapshot,
  REFUTATION,
  REFUTATION_ID,
  REFUTED_REASON,
  SECURITY_FOLLOW_UP,
} from './__fixtures__/pastCr';
import { ActivityDetailPanel } from './ActivityDetailPanel';
import { CrLiveView } from './CrLiveView';
import { GateCycleView } from './GateCycleView';
import { type GateCyclePick, gatesWithCycles } from './gateCycleModel';
import { DoerObligationLedger, ReviewObligationLedgers } from './ObligationLedger';
import { stepHeadline } from './stepHeadline';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
}));

vi.mock('../../../shared/lib/socketClient', () => {
  const socket = {
    connected: false,
    connect: vi.fn(),
    emit: vi.fn(),
    on: vi.fn(),
    off: vi.fn(),
    onAny: vi.fn(),
    offAny: vi.fn(),
  };
  return { getSocket: () => socket };
});

vi.mock('../../../platform/lib/clientTelemetry', () => ({ reportClientEvent: vi.fn() }));

// A step folder with no files: every card's one read.
function noFiles(_input: string | URL): Promise<Response> {
  return Promise.resolve(Response.json({ data: { dir: 'x', files: [] } }, { status: 200 }));
}

const fetchMock = vi.fn(noFiles);

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockImplementation(noFiles);
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function withCr(children: ReactElement) {
  return (
    <CrProvider crId="cr-1" apiUrl="http://api.test" accessToken="t">
      {children}
    </CrProvider>
  );
}

function recordOf(id: string) {
  const snap = pastCrSnapshot();
  const found = [...snap.crActivityRecords, ...snap.phases.flatMap((p) => p.activityRecords)].find(
    (r) => r.id === id,
  );
  if (found === undefined) throw new Error(`no record ${id}`);
  return found;
}

function renderCycle(pick: GateCyclePick) {
  const snap = pastCrSnapshot();
  render(
    <GateCycleView
      snapshot={snap}
      gates={gatesWithCycles(snap)}
      agents={[]}
      pick={pick}
      onPick={vi.fn()}
      onSelect={vi.fn()}
      onSelectMember={vi.fn()}
    />,
  );
}

function stageIds(): (string | undefined)[] {
  return within(screen.getByTestId('gate-spine'))
    .getAllByRole('listitem')
    .filter((li) => li.dataset['testid']?.startsWith('gate-stage-') === true)
    .map((li) => li.dataset['testid']);
}

describe('a past CR — its gate cycles', () => {
  it('lists both gates, each with every cycle it ran', () => {
    expect(gatesWithCycles(pastCrSnapshot()).map((g) => [g.label, g.cycles, g.phaseId])).toEqual([
      ['Solution Architect gate', 3, null],
      ['Phase 1 · Developer gate', 2, PHASE_ID],
    ]);
  });

  it('shows the design gate’s first cycle: the panel, the questions round and the re-runs', () => {
    renderCycle({ gateKey: 'step-design-gate', cycle: 1 });
    expect(screen.getByTestId('gate-cycle-title').textContent).toBe(
      'Solution Architect gate · attempt 1',
    );
    expect(stageIds()).toEqual([
      'gate-stage-doer',
      'gate-stage-validators',
      'gate-stage-answers',
      'gate-stage-reruns',
      'gate-stage-decision',
    ]);
    // The questions round happened: its stage is not empty.
    expect(
      within(screen.getByTestId('gate-stage-answers')).queryByTestId('gate-stage-empty'),
    ).toBeNull();
    expect(screen.getByTestId('gate-cycle-decision').textContent).toBe('revise');
  });

  it('shows the phase gate’s first cycle, the refuter’s run in it read as no stage', () => {
    const [, codeGate] = gatesWithCycles(pastCrSnapshot());
    if (codeGate === undefined) throw new Error('no code gate');
    renderCycle({ gateKey: codeGate.key, cycle: 1 });
    expect(screen.getByTestId('gate-cycle-title').textContent).toBe(
      'Phase 1 · Developer gate · attempt 1',
    );
    expect(stageIds()).toEqual([
      'gate-stage-doer',
      'gate-stage-validators',
      'gate-stage-answers',
      'gate-stage-reruns',
      'gate-stage-decision',
    ]);
    // No questions round in it: those stages say they did not happen.
    for (const key of ['answers', 'reruns']) {
      expect(
        within(screen.getByTestId(`gate-stage-${key}`)).getByTestId('gate-stage-empty'),
      ).toBeTruthy();
    }
    expect(screen.getByTestId('gate-spine').textContent).not.toContain('Refutation');
    expect(screen.getByTestId('gate-cycle-decision').textContent).toBe('revise');
  });
});

describe('a past CR — its obligation ledgers', () => {
  it('shows the doer’s list with a column per reviewer, and no review thread under any row', () => {
    const snap = pastCrSnapshot();
    render(<DoerObligationLedger record={recordOf('rec-design-3')} snapshot={snap} />);
    expect(screen.getAllByTestId('obligation-row')).toHaveLength(1);
    expect(
      screen.getAllByTestId('obligation-reviewer').map((th) => th.firstChild?.textContent),
    ).toEqual([
      'Design Review — Security',
      'Design Review — Ops',
      'Design Review — Cost',
      'Design Review L3',
    ]);
    expect(screen.queryByTestId('obligation-thread')).toBeNull();
    expect(screen.queryByTestId('review-thread-extras')).toBeNull();
    // The page made no read for it.
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('marks a superseded provisional verdict’s column inside its review', () => {
    render(
      <ReviewObligationLedgers
        record={recordOf('rec-security-c2-provisional')}
        snapshot={pastCrSnapshot()}
      />,
    );
    expect(screen.getByTestId('obligation-reviewer-standing').textContent).toBe('superseded');
    expect(screen.queryByTestId('review-questions')).toBeNull();
  });
});

describe('a past CR — the old flow’s records open as ordinary steps', () => {
  function card(activityType: string, phaseId: string | null) {
    render(
      withCr(
        <ActivityDetailPanel
          snapshot={pastCrSnapshot()}
          activityType={activityType}
          phaseId={phaseId}
          apiUrl="http://api.test"
          accessToken="t"
        />,
      ),
    );
    // The record's own content is on the card's Detail tab.
    fireEvent.click(screen.getByTestId('step-tab-detail'));
    return screen.getByTestId('step-card');
  }

  it('the refuter’s record: its step and its stored record, with no panel of its own', () => {
    // The rail's one line still reads the stored payload, a string reason included.
    expect(stepHeadline(recordOf(REFUTATION_ID))).toBe('0 of 1 promoted');
    const step = card(REFUTATION, PHASE_ID);
    expect(within(step).getByRole('heading', { level: 2 }).textContent).toBe('Refutation');
    // The generic card: its record, under Technical details.
    expect(within(step).getByText('Technical details')).toBeTruthy();
    expect(step.textContent).toContain(REFUTED_REASON);
    expect(within(step).queryByTestId('verdict')).toBeNull();
  });

  it('the answer round’s record: one chip per cycle it ran, each opening its run', () => {
    const step = card(ANSWERS, null);
    expect(
      within(step)
        .getAllByTestId('cycle-chip')
        .map((c) => c.textContent),
    ).toEqual(['cycle 1', 'cycle 2']);
  });

  it('a lens that asked: its provisional runs keep their own chips, with no questions note', () => {
    const step = card(SECURITY, null);
    expect(
      within(step)
        .getAllByTestId('cycle-chip')
        .map((c) => c.textContent),
    ).toEqual(['cycle 1 · superseded', 'cycle 1', 'cycle 2 · superseded', 'cycle 2', 'cycle 3']);
    const [first] = within(step).getAllByTestId('cycle-chip');
    if (first === undefined) throw new Error('no chip');
    fireEvent.click(first);
    expect(screen.queryByTestId('verdict-standing')).toBeNull();
    expect(step.textContent).not.toMatch(/asked the doer/);
  });

  it('the L3 panel: every cycle, as before', () => {
    const step = card(L3, null);
    expect(
      within(step)
        .getAllByTestId('cycle-chip')
        .map((c) => c.textContent),
    ).toEqual(['cycle 1', 'cycle 2', 'cycle 3']);
  });

  it('the code review of the phase: both its cycles', () => {
    const step = card(CODE_L3, PHASE_ID);
    expect(
      within(step)
        .getAllByTestId('cycle-chip')
        .map((c) => c.textContent),
    ).toEqual(['cycle 1', 'cycle 2']);
  });
});

function followUps(step: HTMLElement): (string | null)[] {
  return within(step)
    .queryAllByTestId('review-follow-up')
    .map((row) => row.textContent);
}

describe('a past CR — its review follow-ups, under each review’s ledger', () => {
  function card(activityType: string, phaseId: string | null) {
    render(
      withCr(
        <StaticCrFollowUps proposals={PAST_FOLLOW_UPS}>
          <ActivityDetailPanel
            snapshot={pastCrSnapshot()}
            activityType={activityType}
            phaseId={phaseId}
            apiUrl="http://api.test"
            accessToken="t"
          />
        </StaticCrFollowUps>,
      ),
    );
    // The record's own content is on the card's Detail tab.
    fireEvent.click(screen.getByTestId('step-tab-detail'));
    return screen.getByTestId('step-card');
  }

  it('a lens’s latest card lists what it raised at the design gate, still pending', () => {
    const step = card(SECURITY, null);
    const rows = within(step).getAllByTestId('review-follow-up');
    expect(rows).toHaveLength(1);
    expect(rows[0]?.dataset['status']).toBe('pending');
    expect(rows[0]?.textContent).toContain(SECURITY_FOLLOW_UP);
    expect(rows[0]?.textContent).toContain('Design Review — Security');
    // The bot's proposal on the same CR is no follow-up.
    expect(step.textContent).not.toContain('Fall back to the fast tier.');
  });

  it('a declined one says so', () => {
    const step = card('design_review_ops', null);
    const [row] = within(step).getAllByTestId('review-follow-up');
    expect(row?.dataset['status']).toBe('declined');
    expect(row?.textContent).toContain(OPS_FOLLOW_UP);
  });

  it('the phase’s code review links its filed one to the work item', () => {
    const step = card(CODE_L3, PHASE_ID);
    expect(followUps(step)).toHaveLength(1);
    expect(step.textContent).toContain(CODE_FOLLOW_UP);
    expect(within(step).getByTestId('review-follow-up-link').getAttribute('href')).toBe(
      '/work-items?item=TD-12',
    );
  });

  it('an earlier cycle of the lens lists none: they show on its latest delivery', () => {
    const step = card(SECURITY, null);
    const [first] = within(step).getAllByTestId('cycle-chip');
    if (first === undefined) throw new Error('no chip');
    fireEvent.click(first);
    expect(followUps(step)).toEqual([]);
  });
});

describe('a past CR — the page', () => {
  it('renders it reading its follow-ups from the proposals API, never the review threads', () => {
    // Every read the page makes fails, which it must survive; none of them is the threads'.
    fetchMock.mockImplementation((input: string | URL) =>
      Promise.resolve(
        Response.json({ error: { code: 'NOT_STUBBED', message: String(input) } }, { status: 500 }),
      ),
    );
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => store.set(key, value),
      removeItem: (key: string) => store.delete(key),
      clear: () => {
        store.clear();
      },
    });
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe(): void {
          // no layout in jsdom
        }
        unobserve(): void {
          // no layout in jsdom
        }
        disconnect(): void {
          // no layout in jsdom
        }
      },
    );
    render(
      <CrLiveView
        snapshot={pastCrSnapshot()}
        accessToken="t"
        apiUrl="http://api.test"
        executionData={null}
        initialStep={PRODUCER}
      />,
    );
    expect(
      within(screen.getByTestId('step-card')).getByRole('heading', { level: 2 }).textContent,
    ).toBe('Solution Architect');
    const urls = fetchMock.mock.calls.map(([input]) => String(input));
    expect(urls.filter((url) => url.includes('review-threads'))).toEqual([]);
    expect(urls.filter((url) => url.includes('/api/work-item-proposals'))).toEqual([
      'http://api.test/api/work-item-proposals?changeRequestId=cr-1',
    ]);
  });
});
