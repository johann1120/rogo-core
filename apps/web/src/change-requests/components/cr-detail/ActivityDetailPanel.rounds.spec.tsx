// @vitest-environment jsdom
// The step card's Round tabs (_plans/activity-view-rework/implementation-plan.md Phase 3): each
// says why its round happened (from the round's `openedBy`; a person's redo named from its
// request), its verdict and what changed; the rail's ×N is the card's Round tab count; and an
// earlier run named by the overview opens its own step, read-only (6.2). A round the snapshot
// serves a checkpoint for (verified-review-cycle 5.9) shows it: the delivery it judged, its diff
// from the one before, folded away, and the concerns that closed, stayed open and are new.

import type { RedoRequestView } from '@rogo/api-schemas';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CrProvider } from '@/change-requests/components/CrContext';
import { ref } from '@/shared/lib/__fixtures__/runTree';
import { record } from '@/shared/lib/__fixtures__/snapshot';

import type { ActivityRecordRow, CrSnapshot, StepRoundNode } from '../../lib/snapshotTypes';
import { redoRequest } from '../__fixtures__/redo';
import { withoutRunTree } from './__fixtures__/finalReviewRuns';
import {
  REVIEW,
  redone,
  restarted,
  reviewTicket,
  round1,
  round2,
  twoRounds,
} from './__fixtures__/stepCardRounds';
import { ActivityDetailPanel } from './ActivityDetailPanel';
import { journeySnapshot } from './overview/__fixtures__/journeyRuns';
import { StepRail } from './StepRail';
import { designCheckpoints } from './summary/__fixtures__/everyActivity';

function renderCard(
  snap: CrSnapshot,
  over?: {
    readonly redoRequests?: readonly RedoRequestView[];
    readonly runId?: string | null;
  },
): void {
  render(
    <CrProvider crId="cr-1" apiUrl="http://api.test" accessToken="t">
      <ActivityDetailPanel
        snapshot={snap}
        activityType={REVIEW}
        phaseId={null}
        apiUrl="http://api.test"
        accessToken="t"
        redoRequests={over?.redoRequests}
        runId={over?.runId}
      />
    </CrProvider>,
  );
}

function roundTabs(): string[] {
  return within(screen.getByTestId('step-tabs'))
    .getAllByRole('button')
    .map((b) => (b.dataset['testid'] ?? '').replace('step-tab-', ''))
    .filter((k) => k.startsWith('round-'));
}

// The why-line of a round's tab, opened; null when the tab has none.
function whyOf(key: string): string | null {
  fireEvent.click(screen.getByTestId(`step-tab-${key}`));
  return within(screen.getByTestId('round-tab')).queryByTestId('why-round')?.textContent ?? null;
}

// The snapshot with every round of the design review's step changed by `edit`.
function withRounds(snap: CrSnapshot, edit: (r: StepRoundNode) => StepRoundNode): CrSnapshot {
  return {
    ...snap,
    runs: (snap.runs ?? []).map((run) => ({
      ...run,
      steps: run.steps.map((step) =>
        step.stepKey === 's1' ? { ...step, rounds: step.rounds.map((r) => edit(r)) } : step,
      ),
    })),
  };
}

beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn(() => Promise.resolve(Response.json({ data: { dir: 'x', files: [] } }))),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('round tabs — why this round', () => {
  it('a gate with three rounds (the third a redo, gate cycle back at 1): the first says no why, a redo does', () => {
    renderCard(redone(), { redoRequests: [redoRequest({ id: 'redo-1' })] });
    expect(roundTabs()).toEqual(['round-1', 'round-2', 'round-3']);
    expect(whyOf('round-1')).toBeNull();
    expect(whyOf('round-2')).toContain('Round 1 sent it back');
    // A redo between rounds reads as the person's redo, named from its request.
    expect(whyOf('round-3')).toContain("jana@ledgerly's redo ran this step again.");
  });

  it('a redo whose request the page has not read reads as a person’s redo, unnamed', () => {
    renderCard(redone());
    expect(whyOf('round-3')).toContain("A person's redo ran this step again.");
  });

  it('only a request that opened a round shown names anyone', () => {
    renderCard(redone(), {
      redoRequests: [redoRequest({ id: 'redo-9', requestedBy: { kind: 'person', name: 'ola' } })],
    });
    expect(whyOf('round-3')).toContain("A person's redo");
  });

  it('a system’s redo is named the way the redo history names it', () => {
    renderCard(redone(), {
      redoRequests: [
        redoRequest({ id: 'redo-1', requestedBy: { kind: 'system', name: 'Dispatcher' } }),
      ],
    });
    expect(whyOf('round-3')).toContain("The Dispatcher's redo ran this step again.");
  });

  it('a redo with no request is Rogo going back', () => {
    renderCard(withRounds(redone(), (r) => (r.number === 3 ? { ...r, redoRequestId: null } : r)));
    expect(whyOf('round-3')).toContain('Rogo went back to this step');
  });

  it('a round worked out afterwards says so', () => {
    renderCard(withRounds(twoRounds(), (r) => ({ ...r, source: 'inferred' })));
    expect(whyOf('round-2')).toContain('Worked out afterwards');
  });

  it('with no run tree the rounds are grouped by gate cycle and no why line is guessed', () => {
    renderCard(withoutRunTree(twoRounds()));
    // Numbered by their place among the review's rounds, though the fallback grouped the
    // architect's uncycled record into a round of its own first.
    expect(roundTabs()).toEqual(['round-1', 'round-2']);
    expect(whyOf('round-1')).toBeNull();
    expect(whyOf('round-2')).toBeNull();
  });

  it('a tab and its body name the same round', () => {
    renderCard(withoutRunTree(twoRounds()));
    fireEvent.click(screen.getByTestId('step-tab-round-2'));
    expect(screen.getByTestId('step-tab-round-2').textContent).toContain('Round 2');
    expect(screen.getByTestId('round-tab').textContent).toContain('Round 2 of 2');
  });

  it('every round tab carries its verdict line', () => {
    renderCard(redone());
    fireEvent.click(screen.getByTestId('step-tab-round-2'));
    expect(screen.getByTestId('round-tab').textContent).toContain('Round 2 of 3');
  });
});

describe('the rail’s ×N is the card’s Round tab count', () => {
  it('reads ×3 on the gate a redo took to a third round, though its gate cycle is back at 1', () => {
    render(<StepRail snapshot={redone()} selectedNodeId={null} onSelect={vi.fn()} />);
    const gate = screen
      .getAllByTestId('step-rail-item')
      .find((el) => el.textContent.includes('Design Review'));
    if (gate === undefined) throw new Error('no Design Review row');
    const badge = within(gate).getByTestId('step-rail-cycle').textContent;
    cleanup();
    renderCard(redone());
    expect(badge).toBe(`×${String(roundTabs().length)}`);
    expect(badge).toBe('×3');
  });
});

describe('an earlier run’s step, opened read-only', () => {
  it('reads its own run’s records and rounds, and offers no actions', () => {
    renderCard(restarted({ openTickets: [reviewTicket()] }), { runId: 'run-1' });
    expect(roundTabs()).toEqual(['round-1', 'round-2', 'round-3']);
    expect(screen.queryByTestId('waiting-for-you')).toBeNull();
    expect(screen.queryByTestId('approve')).toBeNull();
    fireEvent.click(screen.getByTestId('step-tab-detail'));
    expect(screen.getByTestId('step-detail').textContent).toContain('old-round-three');
  });

  it('the current run named is today’s card, its ticket and actions on it', () => {
    renderCard(restarted({ openTickets: [reviewTicket()] }), { runId: 'run-2' });
    expect(roundTabs()).toEqual(['round-1', 'round-2']);
    expect(screen.getByTestId('waiting-for-you')).toBeTruthy();
  });
});

// The overview's two-run journey (6.4): run 1's final review sent the code back, run 2's approved
// it and shipped. Opened on run 1, the card's Summary is run 1's — its outcome and its owner line
// (cost · time · rounds) — never the run shown's.
function decided(r: ActivityRecordRow): ActivityRecordRow {
  if (r.id === 'old-review') return { ...r, outputData: { decision: 'rejected' } };
  if (r.id === 'rev-final') return { ...r, outputData: { decision: 'approved' } };
  return r;
}

function journeyWithVerdicts(): CrSnapshot {
  const snap = journeySnapshot();
  return {
    ...snap,
    crActivityRecords: snap.crActivityRecords.map((r) => decided(r)),
    earlierRecords: (snap.earlierRecords ?? []).map((r) => decided(r)),
  };
}

function renderFinalReview(runId: string | null): void {
  render(
    <CrProvider crId="cr-1" apiUrl="http://api.test" accessToken="t">
      <ActivityDetailPanel
        snapshot={journeyWithVerdicts()}
        activityType="cr_reviewer"
        phaseId={null}
        nodeId="s2"
        apiUrl="http://api.test"
        accessToken="t"
        runId={runId}
      />
    </CrProvider>,
  );
}

describe('an earlier run’s step: its Summary is that run’s', () => {
  it('run 1’s final review: its own outcome and owner line', () => {
    renderFinalReview('run-1');
    const summary = screen.getByTestId('step-summary');
    expect(summary.textContent).toContain('Sent back');
    expect(summary.textContent).not.toContain('Approved for merge');
    expect(within(summary).getByTestId('owner-line-cost').textContent).toBe(
      '$1.50 · 1.1k tokens (100 out)',
    );
    expect(within(summary).getByTestId('owner-line-time').textContent).toBe('30m');
    expect(within(summary).getByTestId('owner-line-rounds').textContent).toBe('1 round');
    expect(screen.queryByTestId('waiting-for-you')).toBeNull();
  });

  it('the run shown’s final review, opened without a run: the run shown’s', () => {
    renderFinalReview(null);
    const summary = screen.getByTestId('step-summary');
    expect(summary.textContent).toContain('Approved for merge');
    expect(within(summary).getByTestId('owner-line-cost').textContent).toBe(
      '$1.00 · 1.1k tokens (100 out)',
    );
    expect(within(summary).getByTestId('owner-line-time').textContent).toBe('20m');
  });
});

// An old CR: its review raised its issues as threads, which the backfill moved onto the reviewer
// record that opened them; the record's output carries none. A thread stands in every later round
// until a reviewer's close resolves it.
const RAISED = 'The rollback re-adds the compose service.';

function legacyThread(state: string, closes: readonly Record<string, unknown>[]) {
  return {
    stepId: 's1',
    threadId: 'T1',
    obligationId: 'check.harness-change#10',
    anchor: '#rollback',
    openedCycle: 1,
    state,
    blocking: true,
    outOfScope: false,
    messages: [
      {
        round: 1,
        from: 'reviewer',
        author: REVIEW,
        kind: 'finding',
        text: RAISED,
        toHold: 'No service is added.',
      },
      { round: 2, from: 'doer', author: 'solution_architect', kind: 'fixed', text: 'Done.' },
      ...closes,
    ],
  };
}

const revisedDesign = record({ id: 'arch-2', activityType: 'solution_architect' });

// Round 1 raised the thread; round 2 opened on the architect's revision, then reviewed again.
function oldCr(thread: ReturnType<typeof legacyThread>): CrSnapshot {
  const raised = { ...round1, reviewThreads: [thread] };
  const snap = twoRounds({ crActivityRecords: [raised, revisedDesign, round2] });
  return withRounds(snap, (r) =>
    r.number === 2 ? { ...r, records: [ref(revisedDesign), ...r.records] } : r,
  );
}

function roundTwo(): string {
  fireEvent.click(screen.getByTestId('step-tab-round-2'));
  return screen.getByTestId('round-tab').textContent;
}

describe('round tabs — an old CR’s review threads', () => {
  it('a thread round 2’s review kept open reads still open there', () => {
    renderCard(
      oldCr(
        legacyThread('still_open', [
          { round: 2, from: 'reviewer', author: REVIEW, kind: 'still_open', text: 'Still there.' },
        ]),
      ),
    );
    const tab = roundTwo();
    expect(tab).toContain('Still open · 1');
    expect(tab).toContain(RAISED);
    expect(tab).toContain('To pass: No service is added.');
    expect(tab).toContain('Fixed · 0');
  });

  it('a thread round 2’s review resolved reads fixed there', () => {
    renderCard(
      oldCr(
        legacyThread('resolved', [
          { round: 2, from: 'reviewer', author: REVIEW, kind: 'resolved', text: 'Gone.' },
        ]),
      ),
    );
    const tab = roundTwo();
    expect(tab).toContain('Fixed · 1');
    expect(tab).toContain(RAISED);
    expect(tab).toContain('Still open · 0');
  });
});

// activity-view-rework 4.4: a record a restart closed is no failure — its chips say the run
// stopped it, by the rule the Summary's failure line reads (`closedByRestart`).
function headerState(): string | null {
  return within(screen.getByTestId('step-header')).getByTestId('step-state').textContent;
}

describe('a record a restart closed', () => {
  it('reads "stopped by a restart" in the header and Detail’s meta line, never "failed"', () => {
    const snap = restarted();
    const closed = {
      ...snap,
      crActivityRecords: snap.crActivityRecords.map((r) =>
        r.id === 'old-dr-3'
          ? { ...r, status: 'failed', completedAt: null, errorMessage: 'cancelled: restart' }
          : r,
      ),
    };
    renderCard(closed, { runId: 'run-1' });
    expect(headerState()).toBe('stopped by a restart');
    fireEvent.click(screen.getByTestId('step-tab-detail'));
    expect(
      within(screen.getByTestId('step-detail')).getAllByTestId('step-state')[0]?.textContent,
    ).toBe('stopped by a restart');
  });

  it('a failure in the current run still reads failed', () => {
    const snap = twoRounds();
    renderCard({
      ...snap,
      crActivityRecords: snap.crActivityRecords.map((r) =>
        r.id === 'dr-2' ? { ...r, status: 'failed', errorMessage: 'gave up' } : r,
      ),
    });
    expect(headerState()).toBe('failed');
  });
});

describe('round tabs — each round as a checkpoint (5.9)', () => {
  const gate = designCheckpoints(['arch-1', 'arch-2'], [['dr-1'], ['dr-2']]);

  it('a round’s tab shows its checkpoint, the diff closed, and which concerns it closed', () => {
    renderCard(twoRounds({ gateCheckpoints: [gate] }));
    fireEvent.click(screen.getByTestId('step-tab-round-2'));
    const tab = screen.getByTestId('round-tab');
    expect(within(tab).getByTestId('checkpoint').textContent).toContain('Checkpoint 2');
    const diff = within(tab).getByTestId<HTMLDetailsElement>('checkpoint-diff');
    expect(diff.open).toBe(false);
    fireEvent.click(within(diff).getByText(/^Since checkpoint 1/));
    expect(diff.open).toBe(true);
    expect(
      within(tab)
        .getAllByTestId('checkpoint-part')
        .map((p) => p.dataset['part']),
    ).toEqual(['risks', 'rollout', 'notes']);
    expect(within(tab).getByTestId('concerns-closed').textContent).toContain('Closed · 1');
    expect(within(tab).getByTestId('concerns-open').textContent).toContain('Still open · 1');
    expect(within(tab).getByTestId('concerns-new').textContent).toContain('New · 1');
  });

  it('the first round’s tab shows the first delivery, with no diff', () => {
    renderCard(twoRounds({ gateCheckpoints: [gate] }));
    fireEvent.click(screen.getByTestId('step-tab-round-1'));
    const tab = screen.getByTestId('round-tab');
    expect(within(tab).getByTestId('checkpoint').dataset['round']).toBe('1');
    expect(within(tab).queryByTestId('checkpoint-diff')).toBeNull();
  });

  it('a snapshot from before checkpoints: no checkpoint, the issues compared as before', () => {
    renderCard(twoRounds());
    fireEvent.click(screen.getByTestId('step-tab-round-2'));
    expect(within(screen.getByTestId('round-tab')).queryByTestId('checkpoint')).toBeNull();
  });
});
