// @vitest-environment jsdom
// The step card's Summary as built (_plans/activity-view-rework/implementation-plan.md 4.1–4.5):
// every step at every moment on a fixture, the golden rule (no line from an empty field), G while a
// step runs — from its run's conversation, events arriving, a reconnect, no thread, switching
// steps — a failure in plain words (blocked after delivery, invalid, ended, closed by a restart),
// and the owner line under a finished model step's outcome.

import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TimelineItem } from '@/agent-execution/components/agent-session/projection';
import { deriveStepState } from '@/change-requests/lib/stepState';
import { round, run, runStep } from '@/shared/lib/__fixtures__/runTree';
import { definition, record, snapshot } from '@/shared/lib/__fixtures__/snapshot';
import { rollupWithUsage } from '@/shared/lib/__fixtures__/usage';

import type { ActivityRecordRow, CostRollup, CrSnapshot } from '../../../lib/snapshotTypes';
import { designPayload } from '../../high-level-design/__fixtures__/high-level-design';
import { ARCHITECT, DESIGN_REVIEW } from '../__fixtures__/designGateRuns';
import { everyActivity, shownStep } from './__fixtures__/everyActivity';
import { said, tool } from './__fixtures__/thread';
import { StepSummary } from './StepSummary';

const server = vi.hoisted(() => ({
  // The conversation each record's offer names (null: the run keeps no thread).
  conversations: new Map<string, string | null>(),
  // Each conversation's items, and whether its room is followed now.
  items: new Map<string, TimelineItem[]>(),
  connected: true,
  offers: [] as string[],
}));

vi.mock('@/change-requests/lib/stepInClient', () => ({
  fetchStepInOffer: (_api: unknown, _crId: string, recordId: string) => {
    server.offers.push(recordId);
    return Promise.resolve({
      stepIn: true,
      chat: true,
      copy: true,
      reason: null,
      conversationId: server.conversations.get(recordId) ?? null,
    });
  },
}));

vi.mock('@/agent-execution/components/conversation/useConversation', () => ({
  useConversation: ({ id }: { id: string | null }) => ({
    id,
    projection: { items: server.items.get(id ?? '') ?? [] },
    session: { connected: server.connected },
  }),
}));

vi.mock('@/change-requests/features/run-baselines/api', async (importActual) => {
  const actual =
    await importActual<typeof import('@/change-requests/features/run-baselines/api')>();
  return { ...actual, useRunBaselines: () => ({ baselines: null, error: null }) };
});

vi.mock('@/change-requests/components/high-level-design/MermaidView', () => ({
  MermaidView: ({ source }: { readonly source: string }) => <pre>{source}</pre>,
}));

afterEach(() => {
  cleanup();
  server.conversations.clear();
  server.items.clear();
  server.connected = true;
  server.offers = [];
});

function summaryOf(
  snap: CrSnapshot,
  activityType: string,
  rec: ActivityRecordRow | null,
  phaseId: string | null = shownStep(activityType).phaseId,
) {
  return (
    <StepSummary
      snapshot={snap}
      activityType={activityType}
      phaseId={phaseId}
      record={rec}
      state={deriveStepState(rec, false)}
      ticket={null}
      crId="cr-1"
      apiUrl="http://api.test"
      accessToken="t"
      onResolved={noop}
    />
  );
}

function noop(): void {
  // The ticket's actions are not under test here.
}

const summary = (): HTMLElement => screen.getByTestId('step-summary');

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

// Each step's latest record on the fixture, and the outcome line its agreed "after" leads with.
const AFTER: readonly (readonly [string, string | null])[] = [
  ['design_triage', 'Needs a standard design'],
  ['solution_architect', 'People can export their data'],
  ['detailed_design', '2 files to change'],
  ['release_planner', '2 phases'],
  ['phase_planner', 'Phase 1 of 2: Back end'],
  ['developer', 'Changed 2 files'],
  ['local_verification', '1 of 2 checks failed'],
  ['code_review_l2', 'Sent back: 1 thing must change'],
  ['cr_reviewer', 'Approved for merge'],
  ['remote_ci', 'CI passed'],
  ['phase_committer', 'Work saved'],
  ['phase_closer', 'Phase 1 of 2 done'],
  ['preview_deploy', 'Ready to try'],
  ['integration_review', 'Approved'],
  ['cr_closer', 'Merged'],
  ['something_else', null],
];

function latestOf(snap: CrSnapshot, activityType: string): ActivityRecordRow {
  const all = [...snap.crActivityRecords, ...snap.phases.flatMap((p) => p.activityRecords)];
  const found = all.findLast((r) => r.activityType === activityType);
  if (found === undefined) throw new Error(`no ${activityType} on the fixture`);
  return found;
}

describe('4.3 after: each step’s agreed idea, led by its outcome line', () => {
  const snap = everyActivity();
  it.each(AFTER)('%s', (t, outcome) => {
    const { container } = render(summaryOf(snap, t, latestOf(snap, t)));
    expectNoEmptyLine(container);
    if (t === 'detailed_design') {
      // Drawn by its own component, the bottom panel's: no outcome line above it.
      expect(within(summary()).getByRole('article', { name: 'Detailed design' })).toBeTruthy();
    } else if (outcome === null) {
      expect(summary().textContent).toBe('');
    } else {
      expect(within(summary()).getAllByTestId('summary-outcome')[0]?.textContent).toContain(
        outcome,
      );
    }
    expect(within(summary()).queryByTestId('summary-failure')).toBeNull();
  });

  it('the high-level design is drawn: its views, its parts by area, its diagram; the full document folds below', () => {
    render(summaryOf(snap, 'solution_architect', latestOf(snap, 'solution_architect')));
    expect(screen.getAllByText('Exporter').length).toBeGreaterThan(0);
    expect(screen.getByText('graph TD; A-->B')).toBeTruthy();
    expect(screen.getByText('Read the full design').closest('details')).not.toBeNull();
  });

  it('the architect with a high-level design: the HighLevelDesign component, the bottom panel’s', () => {
    const architect = latestOf(snap, 'solution_architect');
    const withDesign = { ...architect, outputData: { payload: designPayload } };
    render(summaryOf(snap, 'solution_architect', withDesign));
    expect(within(summary()).getByRole('article', { name: 'High-level design' })).toBeTruthy();
    expect(within(summary()).queryByText('What gets built')).toBeNull();
  });

  it('the developer: its files by functional area, each a row that opens its diff', () => {
    render(summaryOf(snap, 'developer', latestOf(snap, 'developer')));
    const files = within(summary()).getByTestId('summary-files');
    // The detailed design placed api/export.ts in `api`; web/stray.ts it never listed: its folder.
    expect(
      within(files)
        .getAllByRole('heading')
        .map((h) => h.textContent),
    ).toEqual(['api', 'web']);
    const row = within(files).getByRole('button', { name: /api\/export\.ts/ });
    act(() => {
      row.click();
    });
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('the detailed design: the DetailedDesign component, its files grouped by functional area', () => {
    render(summaryOf(snap, 'detailed_design', latestOf(snap, 'detailed_design')));
    expect(screen.getByText('api')).toBeTruthy();
    expect(screen.getByText('web')).toBeTruthy();
    expect(screen.getAllByTestId('dd-area')).toHaveLength(2);
  });
});

describe('4.1 before: what is known in advance, else nothing', () => {
  const snap = everyActivity();
  it.each(AFTER.map(([t]) => t))('%s draws, or says nothing', (t) => {
    const { container } = render(summaryOf(snap, t, null));
    expectNoEmptyLine(container);
    expect(within(summary()).queryByTestId('summary-outcome')).toBeNull();
    expect(within(summary()).queryByTestId('owner-line')).toBeNull();
  });

  it('the developer: the files the plan expects it to change', () => {
    render(summaryOf(snap, 'developer', null));
    expect(screen.getByText('Files expected to change')).toBeTruthy();
    expect(screen.getByText('api/export.ts')).toBeTruthy();
  });

  it('with nothing known in advance the Summary is empty', () => {
    render(summaryOf(everyActivity({ crActivityRecords: [], phases: [] }), 'developer', null));
    expect(summary().textContent).toBe('');
  });
});

describe('the golden rule on records that said nothing', () => {
  const bare = everyActivity({ crActivityRecords: [], phases: [] });
  it.each(AFTER.map(([t]) => t))('%s: no outcome claimed, no empty line', (t) => {
    const rec = record({ id: 'e', activityType: t, outputData: {} });
    const { container } = render(summaryOf(bare, t, rec));
    expectNoEmptyLine(container);
    expect(within(summary()).queryByTestId('summary-outcome')).toBeNull();
  });
});

// ── 4.2 G while running ────────────────────────────────────────────────────────────────────────

const STARTED = new Date(Date.now() - 125_000).toISOString();

function headless(id: string, activityType = 'developer'): ActivityRecordRow {
  return record({
    id,
    activityType,
    status: 'in_progress',
    startedAt: STARTED,
    completedAt: null,
    inputData: { execution: { mode: 'headless' } },
  });
}

describe('4.2 while running: G for every step', () => {
  const snap = everyActivity();
  it.each(AFTER.map(([t]) => t))('%s: how long it has been running, nothing else made up', (t) => {
    const { container } = render(
      summaryOf(
        snap,
        t,
        record({
          id: 'r',
          activityType: t,
          status: 'in_progress',
          startedAt: STARTED,
          completedAt: null,
        }),
      ),
    );
    expectNoEmptyLine(container);
    expect(within(summary()).getByTestId('summary-live').textContent).toMatch(
      // The card's one duration wording (`formatDuration`'s `step` style, as the owner line).
      /^Running for 2m\d*s?$/,
    );
  });

  it('reads the run’s conversation: stages, the last actions, the time — as events arrive', async () => {
    server.conversations.set('run-a', 'conv-a');
    server.items.set('conv-a', [tool('Read', 'read', 'plan.yaml')]);
    const { rerender } = render(summaryOf(snap, 'developer', headless('run-a')));
    await waitFor(() => {
      expect(screen.getByTestId('summary-live-feed').textContent).toBe('Read plan.yaml');
    });
    expect(screen.getByText('Reading')).toBeTruthy();
    expect(screen.queryByText('1×')).toBeTruthy();

    // More of the run arrives while the record is still running.
    server.items.set('conv-a', [
      tool('Read', 'read', 'plan.yaml'),
      tool('Edit', 'write', 'api/export.ts'),
      tool('Bash', 'exec', 'pnpm test'),
    ]);
    rerender(summaryOf(snap, 'developer', headless('run-a')));
    const feed = screen.getByTestId('summary-live-feed');
    expect([...feed.querySelectorAll('li')].map((li) => li.textContent)).toEqual([
      'Read plan.yaml',
      'Changed api/export.ts',
      'Ran pnpm test',
    ]);
    expect(screen.getByText('Checking')).toBeTruthy();
    expect(within(summary()).getByTestId('summary-live').textContent).toContain('Running for 2m');
    // Never the record's transcript: the conversation is what it reads.
    expect(server.offers).toEqual(['run-a']);
  });

  it('a reconnect: says so while the room is lost, then catches up', async () => {
    server.conversations.set('run-a', 'conv-a');
    server.items.set('conv-a', [tool('Read', 'read', 'plan.yaml')]);
    server.connected = false;
    const { rerender } = render(summaryOf(snap, 'developer', headless('run-a')));
    await waitFor(() => {
      expect(within(summary()).getByTestId('summary-live').textContent).toContain(
        'Reconnecting to the run…',
      );
    });
    server.connected = true;
    server.items.set('conv-a', [tool('Read', 'read', 'plan.yaml'), said('Writing it now.')]);
    rerender(summaryOf(snap, 'developer', headless('run-a')));
    expect(within(summary()).getByTestId('summary-live').textContent).not.toContain('Reconnecting');
    expect(screen.getByText('Writing it now.')).toBeTruthy();
  });

  it('a run that keeps no thread: only how long it has been running', async () => {
    const { container } = render(summaryOf(snap, 'developer', headless('run-a')));
    await act(async () => {
      await Promise.resolve();
    });
    expect(server.offers).toEqual(['run-a']);
    expect(within(summary()).getByTestId('summary-live').textContent).toMatch(/^Running for 2m/);
    expect(screen.queryByTestId('summary-live-feed')).toBeNull();
    expectNoEmptyLine(container);
  });

  it('switching steps: the card follows the new step’s run, never the last one’s', async () => {
    server.conversations.set('run-a', 'conv-a');
    server.conversations.set('run-b', 'conv-b');
    server.items.set('conv-a', [tool('Edit', 'write', 'a-only.ts')]);
    server.items.set('conv-b', [tool('Read', 'read', 'b-only.ts')]);
    const { rerender } = render(summaryOf(snap, 'developer', headless('run-a')));
    await waitFor(() => {
      expect(screen.getByText('Changed a-only.ts')).toBeTruthy();
    });
    rerender(summaryOf(snap, 'local_verification', headless('run-b', 'local_verification')));
    await waitFor(() => {
      expect(screen.getByText('Read b-only.ts')).toBeTruthy();
    });
    expect(screen.queryByText('Changed a-only.ts')).toBeNull();
  });
});

// ── 4.4 failures ───────────────────────────────────────────────────────────────────────────────

const ENDED = '2026-01-01T01:00:00.000Z';

describe('4.4 a failure in plain words, first; the raw message never on Summary', () => {
  const snap = everyActivity();

  it('blocked after delivery: the result was kept, saving it failed', () => {
    const rec = { ...latestOf(snap, 'developer'), deliveryError: 'post-run: push failed: gnutls' };
    render(summaryOf(snap, 'developer', rec));
    const failure = screen.getByTestId('summary-failure');
    expect(failure.dataset['kind']).toBe('blocked');
    expect(failure.textContent).toContain('Its result was kept, but saving it failed');
    expect(failure.textContent).toContain('Its work could not be saved to the repository.');
    expect(summary().textContent).not.toContain('gnutls');
    // What it made still shows, under the failure.
    expect(screen.getByText('Changed 2 files')).toBeTruthy();
  });

  it('an invalid deliverable: how many problems, the reasons left to Detail', () => {
    const rec = record({
      id: 'inv',
      activityType: 'developer',
      outputData: { deliverable: { state: 'invalid', reasons: ['no VERDICT line'] } },
    });
    render(summaryOf(snap, 'developer', rec));
    expect(screen.getByTestId('summary-failure').textContent).toContain(
      '1 problem to fix; Detail lists them.',
    );
    expect(summary().textContent).not.toContain('VERDICT');
  });

  it('ended: says it ended, and draws nothing it did not make', () => {
    const rec = record({
      id: 'end',
      activityType: 'developer',
      outputData: { deliverable: { state: 'ended', marker: { status: 'abandoned' } } },
    });
    render(summaryOf(snap, 'developer', rec));
    expect(screen.getByTestId('summary-failure-line').textContent).toContain(
      'This step ended: abandoned',
    );
    expect(within(summary()).queryByTestId('summary-outcome')).toBeNull();
  });

  it('a failure with a known cause says the cause; an unknown one only that it failed', () => {
    const known = record({
      id: 'f1',
      activityType: 'developer',
      status: 'failed',
      errorMessage: 'developer hit maxTurns before calling submit_code',
    });
    render(summaryOf(snap, 'developer', known));
    expect(screen.getByTestId('summary-failure').textContent).toBe(
      '✕This step failedIt ran out of turns before handing in its result.',
    );
    cleanup();
    render(
      summaryOf(snap, 'developer', { ...known, errorMessage: 'INTERNAL_ERROR: stack at x.ts:4' }),
    );
    expect(screen.getByTestId('summary-failure').textContent).toBe('✕This step failed');
  });

  it('closed by a restart: "stopped by a restart", never a failure', () => {
    const rec = record({
      id: 'closed',
      activityType: 'design_review',
      status: 'failed',
      completedAt: ENDED,
      errorMessage: 'cancelled',
    });
    const restartedSnap = snapshot({
      workflowDefinition: definition([ARCHITECT, DESIGN_REVIEW]),
      crActivityRecords: [rec],
      runs: [
        run('run-1', 1, [runStep('s1', [round('r-1', 1, [rec])], { kind: 'gate_cycle' })], {
          endedAt: ENDED,
          endReason: 'restarted',
        }),
      ],
      currentRunId: null,
      unplaced: [],
    });
    render(summaryOf(restartedSnap, 'design_review', rec, null));
    const failure = screen.getByTestId('summary-failure');
    expect(failure.dataset['kind']).toBe('restart');
    expect(failure.textContent).toContain('Stopped by a restart');
    expect(failure.textContent).not.toMatch(/fail/i);
  });

  it('fallback (no runs): a failed record reads as a failure, as today', () => {
    const rec = record({
      id: 'f',
      activityType: 'developer',
      status: 'failed',
      completedAt: ENDED,
    });
    render(summaryOf(snap, 'developer', rec));
    expect(screen.getByTestId('summary-failure').dataset['kind']).toBe('failed');
  });
});

// ── the owner line (5.3) under a finished model step's outcome ─────────────────────────────────

const PRICED: CostRollup = rollupWithUsage({
  usd: 0.42,
  estimatedUsd: 0,
  records: 1,
  unpricedRecords: 0,
  unpricedKnownUsd: 0,
  // CR-17's additive fields: the lower bound's estimate, tokens and unknown cache.
  unpricedKnownEstimatedUsd: 0,
  partialRecords: 0,
  tokens: { in: 12_000, cached: 8000, out: 900 },
  unknownCachedSessions: 0,
});

describe('the owner line', () => {
  const review = record({
    id: 'dr-1',
    activityType: 'design_review',
    outputData: { decision: 'approved', payload: { verdict: 'approve' } },
  });
  const reviewed = snapshot({
    workflowDefinition: definition([ARCHITECT, DESIGN_REVIEW]),
    crActivityRecords: [review],
    runs: [
      run(
        'run-1',
        1,
        [
          runStep('s1', [round('r-1', 1, [review], { gateCycle: 1, cost: PRICED })], {
            kind: 'gate_cycle',
          }),
        ],
        { current: true },
      ),
    ],
    currentRunId: 'run-1',
    unplaced: [],
  });

  it('sits under a finished model step’s outcome: its cost, time and rounds', () => {
    render(summaryOf(reviewed, 'design_review', review, null));
    const outcome = screen.getByTestId('summary-outcome');
    expect(outcome.textContent).toContain('Approved');
    const owner = within(outcome).getByTestId('owner-line');
    // tokens-and-cost-everywhere 5.2: the step's tokens beside its money.
    expect(within(owner).getByTestId('owner-line-cost').textContent).toBe(
      '$0.42 · 12.9k tokens (900 out)',
    );
    expect(within(owner).getByTestId('owner-line-rounds').textContent).toBe('1 round');
    expect(screen.getAllByTestId('owner-line')).toHaveLength(1);
  });

  it('none before the step ran', () => {
    render(summaryOf(reviewed, 'design_review', null, null));
    expect(screen.queryByTestId('owner-line')).toBeNull();
  });
});
