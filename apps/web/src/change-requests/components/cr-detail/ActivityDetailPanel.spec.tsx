// @vitest-environment jsdom
// The step card renders the DERIVED state — never `record.status` verbatim
// (git-derived done-ness). A parked step must not show "success"; a failure
// must read as a failure, with the server's code only under the fold.

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CrProvider } from '@/change-requests/components/CrContext';

import {
  gateExhaustion,
  gateStep,
  panelConsolidator,
  panelMember,
  phase,
  record,
  snapshot,
  ticket,
} from '../../../shared/lib/__fixtures__/snapshot';
import type { ActivitySessionStats } from '../../lib/snapshotTypes';
import {
  COST as COST_LENS,
  L3 as L3_REVIEW,
  lensGateSnapshot,
  OPS as OPS_LENS,
  SECURITY as SECURITY_LENS,
} from './__fixtures__/lensCycles';

import { ActivityDetailPanel } from './ActivityDetailPanel';

const noFiles = (): Promise<Response> =>
  Promise.resolve(Response.json({ data: { dir: 'x', files: [] } }, { status: 200 }));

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

// A step folder's non-result files (`changes.md`, `trace.ndjson`, …) — used
// to unroll their content inline on the card the moment their name was
// clicked (rule 3: no markdown wall). Every row is a `FileRow` now; opening
// one fetches the content on demand and shows it in a dialog.
function stubFiles(files: string[], content: string) {
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string) => {
      if (url.includes('/step-files')) {
        return Promise.resolve(
          Response.json({ data: { dir: 'x/steps/s', files } }, { status: 200 }),
        );
      }
      if (url.includes('/file?committed=1')) {
        return Promise.resolve(Response.json({ data: { content } }, { status: 200 }));
      }
      return Promise.resolve(noFiles());
    }),
  );
}

// The card's parts read `crId`/`apiUrl`/`accessToken` via `useCr()` — every
// render needs the provider, same as the real tree (`CrLiveView`).
function withCr(children: ReactElement) {
  return (
    <CrProvider crId="cr-1" apiUrl="http://api.test" accessToken="t">
      {children}
    </CrProvider>
  );
}

function panel(over: Parameters<typeof snapshot>[0]) {
  return withCr(
    <ActivityDetailPanel
      snapshot={snapshot({
        activities: [{ activityType: 'design', displayName: 'Solution Design' }],
        ...over,
      })}
      activityType="design"
      apiUrl="http://api.test"
      accessToken="t"
    />,
  );
}

// One run of the design step in a phase, at a cycle.
function phaseRun(phaseId: string, cycle: number) {
  return record({
    id: `${phaseId}-c${String(cycle)}`,
    phaseId,
    activityType: 'design',
    inputData: { parameters: { cycle } },
  });
}

// The card opens on Summary; today's body — the picker, the deliverables, the footer — is Detail.
function openDetail(): void {
  fireEvent.click(screen.getByTestId('step-tab-detail'));
}

function withSession(over: Partial<ActivitySessionStats> = {}) {
  return panel({
    crActivityRecords: [
      record({
        session: {
          model: 'm',
          tokensInput: 0,
          tokensOutput: 0,
          apiCostUsd: null,
          ...over,
        },
      }),
    ],
  });
}

describe('ActivityDetailPanel', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn(noFiles));
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('names the step by its display name, never the slug', () => {
    render(panel({ crActivityRecords: [record({ status: 'success' })] }));
    expect(screen.getByRole('heading', { name: 'Solution Design' })).toBeTruthy();
  });

  it('shows five cycles once, with no duplicate Runs list', () => {
    render(
      panel({
        crActivityRecords: [1, 2, 3, 4, 5].map((cycle) =>
          record({
            id: `run-${cycle}`,
            inputData: { parameters: { cycle } },
          }),
        ),
      }),
    );
    openDetail();
    expect(screen.getAllByTestId('cycle-chip')).toHaveLength(5);
    expect(screen.queryByText(/^Runs \(/)).toBeNull();
  });

  // CR-4: phase 2's Code review offered phase 1's cycles as its own, and its
  // "cycle 3" chip opened phase 1's overridden "too large" verdict.
  it("shows only the given phase's runs of a step that repeats in every phase", () => {
    const phases = [
      { phase: phase({ id: 'p1' }), activityRecords: [1, 2, 3].map((c) => phaseRun('p1', c)) },
      {
        phase: phase({ id: 'p2', phaseNumber: 2, status: 'in_progress' }),
        activityRecords: [1, 2].map((c) => phaseRun('p2', c)),
      },
    ];
    const show = (phaseId: string) =>
      withCr(
        <ActivityDetailPanel
          snapshot={snapshot({
            activities: [{ activityType: 'design', displayName: 'Solution Design' }],
            phases,
          })}
          activityType="design"
          phaseId={phaseId}
          apiUrl="http://api.test"
          accessToken="t"
        />,
      );
    render(show('p2'));
    openDetail();
    expect(screen.getAllByTestId('cycle-chip').map((c) => c.textContent)).toEqual([
      'cycle 1',
      'cycle 2',
    ]);
    cleanup();
    render(show('p1'));
    openDetail();
    expect(screen.getAllByTestId('cycle-chip')).toHaveLength(3);
  });

  it('keeps the Runs list when same-cycle runs collapse to a single hidden chip', () => {
    render(
      panel({
        crActivityRecords: [1, 2].map((attemptNumber) =>
          record({
            id: `run-${attemptNumber}`,
            attemptNumber,
            inputData: { parameters: { cycle: 1 } },
          }),
        ),
      }),
    );
    openDetail();
    expect(screen.queryByTestId('cycle-picker')).toBeNull();
    const summary = screen.getByText('Runs (2)');
    // History: one click away, closed by default (cr-focus-view-declutter 2.1), and its
    // heading is the step card's one fold style, sentence case (5.3).
    const details = summary.closest('details');
    expect(details?.open).toBe(false);
    expect(details?.textContent).toContain('attempt 2');
    expect(summary.className).not.toContain('uppercase');
  });

  describe('session footer', () => {
    it('hides unreported usage and keeps the model', () => {
      render(withSession());
      openDetail();
      expect(screen.getByText('model m')).toBeTruthy();
      expect(screen.queryByText(/tokens \(/)).toBeNull();
      expect(screen.queryByText('cost not reported')).toBeNull();
    });

    it('keeps a reported zero cost', () => {
      render(withSession({ apiCostUsd: 0 }));
      openDetail();
      expect(screen.getByText('$0.0000')).toBeTruthy();
      expect(screen.getByText('0 tokens (0 in / 0 out)')).toBeTruthy();
    });

    it('keeps token usage when the cost was not reported', () => {
      render(withSession({ tokensInput: 12, tokensOutput: 3 }));
      openDetail();
      expect(screen.getByText('15 tokens (12 in / 3 out)')).toBeTruthy();
      expect(screen.getByText('cost not reported')).toBeTruthy();
    });

    it.each([
      { tokensInput: 12, tokensOutput: 0 },
      { tokensInput: 0, tokensOutput: 3 },
    ])('keeps usage reported on only one side: $tokensInput in / $tokensOutput out', (usage) => {
      render(withSession(usage));
      openDetail();
      expect(screen.getByText(/tokens \(/)).toBeTruthy();
    });

    it('keeps the fallback warning and follow-ups without usage or model', () => {
      render(
        withSession({
          model: null,
          subscription: {
            ranOn: 'Codex',
            link: 1,
            passedOver: [{ harness: 'dsh', why: 'exhausted' }],
          },
          followUpChecks: ['submit-called'],
        }),
      );
      openDetail();
      expect(screen.getByText('ran on Codex — dsh: exhausted')).toBeTruthy();
      expect(screen.getByText('1 follow-up: submit-called')).toBeTruthy();
      expect(screen.queryByText(/tokens \(/)).toBeNull();
      expect(screen.queryByText('cost not reported')).toBeNull();
    });

    it('renders no footer row for an empty session with no model', () => {
      render(withSession({ model: null }));
      openDetail();
      expect(screen.getByTestId('step-detail').querySelector(':scope > .border-t')).toBeNull();
    });

    // tokens-and-cost-everywhere 5.3: with the snapshot's usage, the footer is `formatUsage`'s line.
    it('reads the session usage: ~ on a plan, tokens beside it, the split and cache in its tooltip', () => {
      render(
        withSession({
          tokensInput: 412_000,
          tokensOutput: 38_000,
          apiCostUsd: 1.24,
          provenance: 'estimated',
          usage: {
            chargedUsd: 0,
            estimatedUsd: 1.24,
            records: 1,
            unpricedRecords: 0,
            lowerBound: null,
            running: false,
            tokens: { in: 412_000, cached: 300_000, out: 38_000 },
            unknownCachedSessions: 0,
          },
        }),
      );
      openDetail();
      const usage = screen.getByTestId('session-usage');
      expect(usage.textContent).toBe('~$1.24 · 450k tokens (38k out)');
      expect(usage.getAttribute('title')).toBe(
        [
          'charged $0.00 · estimated ~$1.24 (API-equivalent, list price)',
          '412,000 in (300,000 cached) · 38,000 out',
        ].join('\n'),
      );
      expect(screen.queryByText('cost not reported')).toBeNull();
    });

    it('an unpriced running session reads not priced so far, its cache unknown, never $0', () => {
      render(
        withSession({
          tokensInput: 1000,
          tokensOutput: 100,
          apiCostUsd: null,
          usage: {
            chargedUsd: 0,
            estimatedUsd: 0,
            records: 1,
            unpricedRecords: 1,
            lowerBound: { usd: 0, estimatedUsd: 0 },
            running: true,
            tokens: { in: 1000, cached: null, out: 100 },
            unknownCachedSessions: 1,
          },
        }),
      );
      openDetail();
      const usage = screen.getByTestId('session-usage');
      expect(usage.textContent).toBe('not priced so far · 1.1k tokens (100 out)');
      expect(usage.getAttribute('title')).toContain('1,000 in (cache unknown for 1 session)');
    });

    // A free system or null agent writes a cost of 0: not usage (cr-focus-view-declutter 5.1).
    it('renders no usage line or footer for a model-less session that reports a zero cost', () => {
      render(withSession({ model: null, apiCostUsd: 0 }));
      openDetail();
      expect(screen.queryByText(/tokens \(/)).toBeNull();
      expect(screen.queryByText('$0.0000')).toBeNull();
      expect(screen.getByTestId('step-detail').querySelector(':scope > .border-t')).toBeNull();
    });
  });

  it('a parked step reads "waiting for you", not "success"', () => {
    render(
      panel({
        crActivityRecords: [
          record({
            status: 'success',
            outputData: { shape: 'human_task', summary: 'Waiting on human verdict for design' },
            inputData: { stepKey: 's/cycle-1' },
          }),
        ],
        openTickets: [ticket({ activityType: 'design', kind: 'human' })],
      }),
    );
    expect(screen.getByTestId('step-state').textContent).toBe('waiting for you');
    expect(screen.getByTestId('waiting-for-you')).toBeTruthy();
    // the raw record status never reaches the card body (only the Technical
    // details fold names it, as `record status:`)
    const stateChips = screen.getAllByTestId('step-state').map((n) => n.textContent);
    expect(stateChips).not.toContain('success');
  });

  it('the announce record without a ticket still reads waiting, not success', () => {
    render(
      panel({
        crActivityRecords: [
          record({
            status: 'success',
            outputData: { shape: 'human_task', summary: 'Waiting on human verdict for design' },
          }),
        ],
      }),
    );
    expect(screen.getByTestId('step-state').textContent).toBe('waiting for you');
  });

  it('a delivered step shows done with its commit receipt', () => {
    render(
      panel({
        crActivityRecords: [
          record({
            status: 'success',
            deliveredSha: 'abcdef1234567890',
            outputData: { shape: 'human_verdict', outcome: 'approved', resolvedByUserId: 'alice' },
          }),
        ],
      }),
    );
    expect(screen.getByTestId('step-state').textContent).toBe('done');
    openDetail();
    expect(screen.getByTestId('step-receipt').textContent).toContain('abcdef1');
    expect(screen.getByTestId('step-receipt').textContent).toContain('alice');
  });

  it('names the completion follow-ups the run was sent, in the session footer', () => {
    const session = { model: 'm', tokensInput: 1, tokensOutput: 1, apiCostUsd: 0 };
    render(
      panel({
        crActivityRecords: [
          record({
            session: { ...session, followUpChecks: ['submit-called', 'last-submit-accepted'] },
          }),
        ],
      }),
    );
    openDetail();
    expect(screen.getByText('2 follow-ups: submit-called, last-submit-accepted')).toBeTruthy();
    cleanup();
    render(panel({ crActivityRecords: [record({ session })] }));
    openDetail();
    expect(screen.queryByText(/follow-up/)).toBeNull();
  });

  it('a failure reads as a failure; the server code lives under Technical details only', () => {
    render(
      panel({ crActivityRecords: [record({ status: 'failed', errorMessage: 'INTERNAL_ERROR' })] }),
    );
    expect(screen.getByTestId('step-state').textContent).toBe('failed');
    // Summary says it failed, in plain words; the code is in Detail's Technical details.
    expect(screen.getByTestId('summary-failure-line').textContent).toContain('This step failed');
    expect(screen.getByTestId('step-summary').textContent).not.toContain('INTERNAL_ERROR');
    expect(screen.queryByTestId('error-code')).toBeNull();
    openDetail();
    expect(screen.getByTestId('step-failed').textContent).toContain('This step failed.');
    const code = screen.getByTestId('error-code');
    expect(code.textContent).toBe('INTERNAL_ERROR');
    expect(code.closest('details')).not.toBeNull();
  });

  // failures-always-visible 3.2 — a kept result whose push failed reads as
  // blocked with why, first on the card; never done, never "Working…".
  it('a delivery failure reads as blocked with its reason, not done and not working', () => {
    render(
      panel({
        crActivityRecords: [
          record({ status: 'success', deliveryError: 'post-run: push failed: gnutls_handshake()' }),
        ],
      }),
    );
    expect(screen.getByTestId('step-state').textContent).toBe('blocked');
    // Summary: the plain words; Detail: the reason as the server wrote it.
    expect(screen.getByTestId('summary-failure').textContent).toContain(
      'Its work could not be saved to the repository.',
    );
    openDetail();
    expect(screen.getByTestId('step-blocked').textContent).toContain(
      'post-run: push failed: gnutls_handshake()',
    );
    expect(screen.queryByText(/^Working\./)).toBeNull();
  });

  it('a blocked record says why too', () => {
    render(
      panel({
        crActivityRecords: [
          record({ status: 'blocked', errorMessage: 'session capped (3 sessions of 3 used)' }),
        ],
      }),
    );
    expect(screen.getByTestId('summary-failure').textContent).toContain(
      'It used up the sessions it is allowed.',
    );
    openDetail();
    expect(screen.getByTestId('step-blocked').textContent).toContain('session capped');
  });

  it('shows the gate-exhausted banner on the producer when the gate passed on exhaustion', () => {
    render(
      panel({
        crActivityRecords: [record({ status: 'success' })],
        workflowDefinition: {
          ...snapshot().workflowDefinition,
          steps: [gateStep({ config: { ...gateStep().config, label: 'Design gate' } })],
        },
        gateExhaustions: [
          gateExhaustion({
            producer: 'design',
            accumulated: [
              '[cycle 1][design_review] no rollback plan',
              '[cycle 2][design_review] still none',
            ],
          }),
        ],
      }),
    );
    const banner = screen.getByTestId('gate-exhausted-banner');
    expect(banner.textContent).toContain(
      'Design gate did not approve — proceeding under minimal-depth policy',
    );
    expect(banner.textContent).toContain('[cycle 1][design_review] no rollback plan');
    expect(banner.textContent).toContain('[cycle 2][design_review] still none');
  });

  it('a parked gate (passed: false) is the blocker, not this banner', () => {
    render(
      panel({
        crActivityRecords: [record({ status: 'success' })],
        gateExhaustions: [gateExhaustion({ producer: 'design', passed: false })],
      }),
    );
    expect(screen.queryByTestId('gate-exhausted-banner')).toBeNull();
  });

  it('an exhaustion on another producer does not reach this card', () => {
    render(
      panel({
        crActivityRecords: [record({ status: 'success' })],
        gateExhaustions: [gateExhaustion({ producer: 'release_planner' })],
      }),
    );
    expect(screen.queryByTestId('gate-exhausted-banner')).toBeNull();
  });

  it('a degraded record wears the degraded pill; a normal one does not', () => {
    const { unmount } = render(
      panel({ crActivityRecords: [record({ status: 'success', outputData: { degraded: true } })] }),
    );
    openDetail();
    expect(screen.getByTestId('degraded-pill').textContent).toBe('degraded');
    unmount();
    render(
      panel({
        crActivityRecords: [record({ status: 'success', outputData: { degraded: false } })],
      }),
    );
    openDetail();
    expect(screen.queryByTestId('degraded-pill')).toBeNull();
  });

  // A stuck workflow cannot take a verdict: the ticket's offers are withheld (_plans/next-actions.md
  // 5.2), never shown greyed.
  it("a human ticket's verdict offers are withheld while the workflow is stuck", async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) =>
        Promise.resolve(
          url.includes('/api/next-actions') ? Response.json({ data: TICKET_OFFERS }) : noFiles(),
        ),
      ),
    );
    const reviewer = (stuck: boolean) =>
      withCr(
        <ActivityDetailPanel
          snapshot={snapshot({
            crActivityRecords: [
              record({
                activityType: 'design_review',
                status: 'success',
                outputData: { shape: 'human_task', summary: 'Waiting on human verdict' },
              }),
            ],
            openTickets: [
              ticket({ activityType: 'design_review', activityRole: 'reviewer', kind: 'human' }),
            ],
            health: stuck ? { stuck: true, attempt: 3, reason: null } : null,
          })}
          activityType="design_review"
          apiUrl="http://api.test"
          accessToken="t"
        />,
      );
    const { unmount } = render(reviewer(true));
    await waitFor(() => {
      expect(
        vi
          .mocked(fetch)
          .mock.calls.some(([url]) => typeof url === 'string' && url.includes('/api/next-actions')),
      ).toBe(true);
    });
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
    unmount();
    render(reviewer(false));
    expect(await screen.findByRole('button', { name: 'Approve' })).toBeTruthy();
  });

  it('an invalid deliverable says why and stays open', () => {
    render(
      panel({
        crActivityRecords: [
          record({
            status: 'success',
            outputData: { deliverable: { state: 'invalid', reasons: ['no VERDICT line'] } },
          }),
        ],
      }),
    );
    expect(screen.getByTestId('step-state').textContent).toBe('delivered, needs fixing');
    expect(screen.getByTestId('summary-failure').textContent).toContain(
      '1 problem to fix; Detail lists them.',
    );
    openDetail();
    expect(screen.getByTestId('delivered-invalid').textContent).toContain('no VERDICT line');
  });

  it('CR-10: an invalid deliverable says why even while its own ticket is still open for retry', () => {
    render(
      panel({
        crActivityRecords: [
          record({
            status: 'waiting',
            outputData: {
              deliverable: { state: 'invalid', reasons: ["missing 'timeout', 'error'"] },
            },
          }),
        ],
        openTickets: [ticket({ activityType: 'design', kind: 'user_session' })],
      }),
    );
    expect(screen.getByTestId('step-state').textContent).toBe('delivered, needs fixing');
    openDetail();
    expect(screen.getByTestId('delivered-invalid').textContent).toContain(
      "missing 'timeout', 'error'",
    );
  });

  describe("Deliverables (the step folder's committed files)", () => {
    it('lists a non-result file as a real button, not rendered open on the card', async () => {
      stubFiles(['x/steps/s/changes.md'], '# Changes\n\nAppended a Status section.');
      render(
        panel({
          crActivityRecords: [record({ status: 'success', inputData: { stepKey: 's/cycle-1' } })],
        }),
      );
      openDetail();
      expect(await screen.findByRole('button', { name: 'x/steps/s/changes.md' })).toBeTruthy();
      expect(screen.queryByText('Appended a Status section.')).toBeNull();
    });

    it('heads Result and Files in the one fold style, sentence case', async () => {
      stubFiles(['x/steps/s/result.md', 'x/steps/s/changes.md'], '# Result');
      render(
        panel({
          crActivityRecords: [record({ status: 'success', inputData: { stepKey: 's/cycle-1' } })],
        }),
      );
      openDetail();
      const files = await screen.findByText('Files (1)');
      const result = screen.getByText('Result');
      for (const heading of [files, result]) {
        expect(heading.className).toContain('text-xs text-muted-foreground');
        expect(heading.className).not.toMatch(/uppercase|tracking-wide|font-medium/);
      }
    });

    it('opening a markdown file shows it in DocumentDialog, rendered as markdown', async () => {
      stubFiles(['x/steps/s/changes.md'], '# Changes\n\nAppended a Status section.');
      render(
        panel({
          crActivityRecords: [record({ status: 'success', inputData: { stepKey: 's/cycle-1' } })],
        }),
      );
      openDetail();
      fireEvent.click(await screen.findByRole('button', { name: 'x/steps/s/changes.md' }));
      expect(await screen.findByText('Appended a Status section.')).toBeTruthy();
      expect(screen.getByRole('heading', { name: 'Changes' })).toBeTruthy();
      const urls = vi.mocked(fetch).mock.calls.map(([url]) => (typeof url === 'string' ? url : ''));
      expect(urls.find((url) => url.includes('/step-files'))).toContain('activityRecordId=rec-1');
      expect(urls.find((url) => url.includes('/file?committed=1'))).toContain(
        'activityRecordId=rec-1',
      );
    });

    it('opening a non-markdown file shows its raw content in FileDialog', async () => {
      stubFiles(['x/steps/s/trace.ndjson'], '{"event":"start"}\n{"event":"end"}');
      render(
        panel({
          crActivityRecords: [record({ status: 'success', inputData: { stepKey: 's/cycle-1' } })],
        }),
      );
      openDetail();
      fireEvent.click(await screen.findByRole('button', { name: 'x/steps/s/trace.ndjson' }));
      expect(await screen.findByText('{"event":"start"}')).toBeTruthy();
    });
  });
});

// A past CR's provisional verdict (design-review-convergence 8.4): a reviewer that asked the doer
// questions, and its re-run with the answers that superseded it. The questions round is gone
// (obligation-list-review-and-scoped-revision 5.3) and so is its note on the card (5.7); the
// classifier stays, so the asking run is still a chip of its own, marked superseded, and never
// reads as the verdict that stood.
describe('ActivityDetailPanel — a past provisional verdict', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn(noFiles));
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  const asking = record({
    id: 'r1',
    inputData: { parameters: { cycle: 1 } },
    outputData: { verdict: 'revise', questions: [{ id: 'q1', text: 'Is the key stable?' }] },
  });
  const rerun = record({
    id: 'r2',
    attemptNumber: 1,
    startedAt: '2026-01-01T00:05:00Z',
    inputData: { parameters: { cycle: 1, supersedesRecordId: 'r1' } },
    outputData: { verdict: 'approve' },
  });

  it('shows an asking verdict with no re-run as an ordinary run, with no questions note', () => {
    render(panel({ crActivityRecords: [asking] }));
    expect(screen.getByTestId('step-card')).toBeTruthy();
    expect(screen.queryByTestId('verdict-standing')).toBeNull();
    expect(screen.queryByText(/asked the doer/)).toBeNull();
  });

  // 11.7: the asking run is a run of its own — a chip before its re-run's, never folded into it
  // (on CR-5 that fold is what made the lenses' earlier runs unreachable).
  it('shows the re-run as the verdict, and keeps the asking run a chip of its own', () => {
    render(panel({ crActivityRecords: [asking, rerun] }));
    openDetail();
    // One cycle, two runs: two chips, the asking run marked, and no Runs list repeating them.
    expect(screen.getAllByTestId('cycle-chip').map((chip) => chip.textContent)).toEqual([
      'cycle 1 · superseded',
      'cycle 1',
    ]);
    expect(screen.queryByText(/^Runs \(/)).toBeNull();
  });

  it('opens the superseded verdict from its chip, as an earlier run', () => {
    const second = record({
      id: 'r3',
      inputData: { parameters: { cycle: 2 } },
      outputData: { verdict: 'approve' },
    });
    render(panel({ crActivityRecords: [asking, rerun, second] }));
    openDetail();
    const [first] = screen.getAllByTestId('cycle-chip');
    if (first === undefined) throw new Error('no cycle chip');
    expect(first.textContent).toBe('cycle 1 · superseded');
    expect(first.getAttribute('title') ?? '').not.toContain('doer');
    fireEvent.click(first);
    expect(first.getAttribute('aria-current')).toBe('true');
    expect(screen.getByTestId('past-cycle-note').textContent).toContain('the step is on cycle 2');
    expect(screen.queryByTestId('verdict-standing')).toBeNull();
  });
});

// Each chip of the card on screen, clicked, and the run summary its card then shows.
function openedChips(): [string | null, string | null][] {
  if (screen.queryByTestId('step-detail') === null) openDetail();
  return screen.getAllByTestId('cycle-chip').map((chip) => {
    fireEvent.click(chip);
    const summary = /(?:L3|security|ops|cost) cycle \d(?: re-run)?: \w+/.exec(
      screen.getByTestId('step-card').textContent,
    );
    return [chip.textContent, summary?.[0] ?? null];
  });
}

// in-session-doer-validation 11.7 — every reviewer of a design gate, lenses included, shows every
// cycle in its picker, and each chip opens its own run. The fixture is the gate as the workflow
// writes it: an unstamped first design, L3 as a panel, the lenses single with an answer round
// and re-runs, and the cost lens left out of cycle 1.
describe("ActivityDetailPanel — a gate reviewer's cycles", () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn(noFiles));
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  function show(activityType: string) {
    return withCr(
      <ActivityDetailPanel
        snapshot={lensGateSnapshot()}
        activityType={activityType}
        phaseId={null}
        apiUrl="http://api.test"
        accessToken="t"
      />,
    );
  }

  it('opens every cycle of L3, the panel that never asked', () => {
    render(show(L3_REVIEW));
    expect(openedChips()).toEqual([
      ['cycle 1', 'L3 cycle 1: revise'],
      ['cycle 2', 'L3 cycle 2: revise'],
      ['cycle 3', 'L3 cycle 3: approve'],
    ]);
  });

  it('opens every run of a lens that asked in two cycles, its provisional verdicts included', () => {
    render(show(SECURITY_LENS));
    expect(openedChips()).toEqual([
      ['cycle 1 · superseded', 'security cycle 1: approve'],
      ['cycle 1', 'security cycle 1 re-run: revise'],
      ['cycle 2 · superseded', 'security cycle 2: approve'],
      ['cycle 2', 'security cycle 2 re-run: revise'],
      ['cycle 3', 'security cycle 3: approve'],
    ]);
  });

  it('opens every cycle of a lens that asked once', () => {
    render(show(OPS_LENS));
    expect(openedChips()).toEqual([
      ['cycle 1 · superseded', 'ops cycle 1: approve'],
      ['cycle 1', 'ops cycle 1 re-run: approve'],
      ['cycle 2', 'ops cycle 2: approve'],
      ['cycle 3', 'ops cycle 3: approve'],
    ]);
  });

  it('shows the cycle a lens was left out of, in its place, saying why', () => {
    render(show(COST_LENS));
    openDetail();
    const nav = screen.getByTestId('cycle-picker');
    expect(Array.from(nav.children, (chip) => chip.textContent)).toEqual([
      'cycle 1: not needed',
      'cycle 2',
      'cycle 3',
    ]);
    expect(screen.getByTestId('cycle-chip-left-out').getAttribute('title')).toBe(
      'not needed — no new spend',
    );
    expect(openedChips()).toEqual([
      ['cycle 2', 'cost cycle 2: approve'],
      ['cycle 3', 'cost cycle 3: approve'],
    ]);
  });
});

// in-session-doer-validation 11.2 — a panel member picked in the rail or the
// graph opens its own run, read-only, under a header naming it and its step.
describe('ActivityDetailPanel — a panel member', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn(noFiles));
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  const m1 = panelMember('m1', 1, {
    outputData: { payload: { verdict: 'approve' }, decision: 'approved' },
  });
  const m2 = panelMember('m2', 1, {
    outputData: { payload: { verdict: 'revise' }, decision: 'rejected', summary: 'm2 says no' },
  });
  const consolidator = panelConsolidator([m1, m2], 1, {
    outputData: { payload: { verdict: 'approve' }, decision: 'approved' },
  });

  function memberPanel(
    memberRecordId: string,
    over: Parameters<typeof snapshot>[0] = {},
    onBackToStep?: () => void,
  ) {
    return withCr(
      <ActivityDetailPanel
        snapshot={snapshot({
          activities: [{ activityType: 'design_review', displayName: 'Design Review' }],
          crActivityRecords: [m1, m2, consolidator],
          ...over,
        })}
        activityType="design_review"
        phaseId={null}
        apiUrl="http://api.test"
        accessToken="t"
        member={{ activityType: 'design_review', phaseId: null, memberRecordId }}
        onBackToStep={onBackToStep}
      />,
    );
  }

  it("shows the member's own record under a header naming it and its step", () => {
    render(memberPanel(m2.id));
    openDetail();
    const card = screen.getByTestId('panel-member-card');
    expect(card.dataset['memberKey']).toBe('m2');
    expect(screen.getByTestId('panel-member-title').textContent).toBe(
      'Panel member m2 of Design Review',
    );
    // m2's verdict and family, not the consolidator's approve.
    expect(screen.getByTestId('panel-member-verdict').textContent).toBe('revision requested');
    expect(card.textContent).toContain('ran on openai');
    expect(card.textContent).toContain('cycle 1');
    // Its own record under Technical details: its own step folder.
    fireEvent.click(screen.getByText('Technical details'));
    expect(card.textContent).toContain('step-gate--design_review~m2/cycle-1');
    expect(screen.queryByTestId('step-card')).toBeNull();
  });

  it("reads its own step folder's files, not the step's", () => {
    const fetchMock = vi.fn(noFiles);
    vi.stubGlobal('fetch', fetchMock);
    render(memberPanel(m1.id));
    openDetail();
    const urls = fetchMock.mock.calls.map((call: unknown[]) => String(call[0]));
    expect(urls.some((u) => u.includes(encodeURIComponent('~m1/cycle-1')))).toBe(true);
  });

  it("is read-only: the step's open ticket offers no action here, and there is no cycle picker", () => {
    render(
      memberPanel(m2.id, {
        openTickets: [ticket({ activityType: 'design_review', kind: 'human' })],
      }),
    );
    expect(screen.queryByTestId('waiting-for-you')).toBeNull();
    expect(screen.queryAllByTestId('cycle-chip')).toHaveLength(0);
    expect(screen.getByTestId('panel-member-note').textContent).toContain('read-only');
  });

  it('goes back to the step', () => {
    const back = vi.fn();
    render(memberPanel(m1.id, {}, back));
    fireEvent.click(screen.getByTestId('panel-member-back'));
    expect(back).toHaveBeenCalledTimes(1);
  });

  it("shows the step's own card for a selection that names no member of the step", () => {
    render(memberPanel(consolidator.id));
    expect(screen.queryByTestId('panel-member-card')).toBeNull();
    expect(screen.getByTestId('step-card')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Design Review' })).toBeTruthy();
  });

  it('opens a member of a panel whose consolidator has not run', () => {
    const running = panelMember('m1', 2, { status: 'in_progress', completedAt: null });
    render(memberPanel(running.id, { crActivityRecords: [running, panelMember('m2', 2)] }));
    expect(screen.getByTestId('panel-member-title').textContent).toBe(
      'Panel member m1 of Design Review',
    );
    expect(screen.getByTestId('step-state').textContent).toBe('running');
  });
});
