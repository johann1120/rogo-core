// @vitest-environment jsdom
// The Override review action (_plans/review-override.md): offered only while
// the CR is parked on a review gate, and sent only with a reason.

import type { ActionOffer, ActResult, StopPointExplanation } from '@rogo/api-schemas';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Button } from '../../../shared/components/ui/button';
import type { CrProblem, CrSnapshot } from '../../lib/snapshotTypes';
import { conflictSummary } from './base-conflict/__fixtures__/conflict';
import { CrControlBar } from './CrControlBar';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
}));

const common: {
  crId: string;
  apiUrl: string;
  accessToken: string;
  health: null;
  problem: CrProblem;
  awaitingHuman: boolean;
  ticketOpen: boolean;
  onDeleted: () => void;
  crNumber: number;
} = {
  crId: 'cr-1',
  crNumber: 21,
  apiUrl: 'https://api',
  accessToken: 't',
  health: null,
  problem: {
    kind: 'blocked',
    reason: 'gate cycle: 1 cycles exhausted',
    stepIndex: 8,
    phaseId: null,
    activityType: null,
    activityRecordId: null,
    overridable: true,
    at: '2026-10-08T00:00:00Z',
  },
  awaitingHuman: false,
  ticketOpen: false,
  onDeleted: vi.fn(),
};

// The header's More menu (`CrMoreActions`): High-level design, Retrospectives, Redo, Restart and
// Delete are its items, not the row's buttons.
function openMore(): void {
  fireEvent.click(screen.getByRole('button', { name: 'More ▾' }));
}

// Each item's label, without the description line under it.
function menuLabels(): (string | null | undefined)[] {
  return screen
    .getAllByRole('menuitem')
    .map((item) => item.querySelector('span > span')?.textContent);
}

function menuItem(label: string): HTMLElement {
  const item = screen
    .getAllByRole('menuitem')
    .find((i) => i.querySelector('span > span')?.textContent === label);
  if (item === undefined) throw new Error(`no menu item ${label}`);
  return item;
}

describe('CrControlBar — Redo during pending signals', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it.each([
    { status: 'implementation', signal: 'Pause', pending: 'Pausing…' },
    { status: 'blocked', signal: 'Cancel', pending: 'Cancelling…' },
    { status: 'paused', signal: 'Resume', pending: 'Resuming…' },
  ] as const)('keeps only the More menu, with Redo, while $signal is pending', ({
    status,
    signal,
    pending,
  }) => {
    const fetchMock = vi.fn(
      () =>
        new Promise<Response>(() => {
          /* this lifecycle POST stays pending */
        }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const onRedo = vi.fn();
    render(
      <CrControlBar
        {...common}
        status={status}
        parkedGateLabel="Final review"
        redoLabel="Redo from Preview Deploy…"
        onRedo={onRedo}
        onRedone={vi.fn()}
        primary={<Button>Primary action</Button>}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: signal }));
    expect(screen.getByText(pending)).toBeTruthy();
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['More ▾']);
    for (const name of [
      'Pause',
      'Override review',
      'Cancel',
      'Delete',
      'Resume',
      'Primary action',
    ]) {
      expect(screen.queryByRole('button', { name })).toBeNull();
    }
    openMore();
    const redo = menuItem('Redo from Preview Deploy…');
    expect(redo).toHaveProperty('disabled', false);
    fireEvent.click(redo);
    expect(onRedo).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      `https://api/api/change-requests/cr-1/${signal.toLowerCase()}`,
      expect.objectContaining({ method: 'POST' }),
    );
  });
});

// The Dashboard's buttons open the change request on their action
// (_plans/initiatives-and-epics/detailed-design-stage3.md, 6d): `?act=override`
// opens the form, `?act=resume` marks and focuses the button, never presses
// it; an action not offered does nothing. `?act=redo` opens the redo dialog,
// which the page does (stage 4, 9a: `CrLiveView.redo.spec.tsx`).
describe('CrControlBar — opened on an action', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('marks and focuses Resume without pressing it', () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    render(
      <CrControlBar
        {...common}
        status="paused"
        parkedGateLabel={null}
        initialAct="resume"
        onRedone={vi.fn()}
      />,
    );
    const resume = screen.getByRole('button', { name: 'Resume' });
    expect(document.activeElement).toBe(resume);
    expect(resume.className).toContain('ring-accent');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('names Redo for the step it redoes from and opens the dialog, sending nothing', () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const onRedo = vi.fn();
    render(
      <CrControlBar
        {...common}
        status="design_review"
        parkedGateLabel={null}
        redoLabel="Redo from Solution Architect…"
        onRedo={onRedo}
        onRedone={vi.fn()}
      />,
    );
    openMore();
    fireEvent.click(menuItem('Redo from Solution Architect…'));
    expect(onRedo).toHaveBeenCalledTimes(1);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('offers no Redo when there is nothing to redo from', () => {
    render(<CrControlBar {...common} status="design" parkedGateLabel={null} onRedone={vi.fn()} />);
    openMore();
    expect(menuLabels()).toEqual(['Retrospectives', 'Delete']);
  });

  it('does nothing for an action that is not offered', () => {
    render(
      <CrControlBar
        {...common}
        status="implementation"
        parkedGateLabel={null}
        initialAct="override"
        onRedone={vi.fn()}
      />,
    );
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByTestId('override-review')).toBeNull();
  });
});

// A merge conflict with the target branch (_plans/merge-conflict-with-main.md 3.3): its panel
// in place of the banner, with no Override and no plain Resume, and the one Cancel; a park the
// merge conflict is not (the api sets `conflict` for its own park only) keeps the banner.
describe('CrControlBar — a merge-conflict park', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  const REFUSED = 'cr_reviewer produced no verdict: Merge conflict with develop in src/picker.ts';

  it('shows the panel: no Override, no Resume, one Cancel that cancels', async () => {
    const fetchMock = vi.fn(() => Promise.resolve(new Response(null, { status: 202 })));
    vi.stubGlobal('fetch', fetchMock);
    render(
      <CrControlBar
        {...common}
        status="blocked"
        // Even were the events to say the gate ran out, a merge conflict is not overridden.
        problem={{ ...common.problem, reason: REFUSED, conflict: conflictSummary() }}
        parkedGateLabel="Final review"
        initialAct="resume"
        onRedone={vi.fn()}
      />,
    );
    expect(screen.getByTestId('cr-base-conflict')).toBeTruthy();
    expect(screen.queryByTestId('cr-problem')).toBeNull();
    expect(screen.queryByTestId('override-review')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Resume' })).toBeNull();
    expect(screen.getAllByRole('button', { name: 'Cancel' })).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        'https://api/api/change-requests/cr-1/cancel',
        expect.objectContaining({ method: 'POST' }),
      );
    });
  });
});

// The buttons each kind of stop leaves the person (failures-always-visible): every started one
// can be restarted from its first step (one-redo-always-available 4.2); a run that failed can be
// deleted; a person's open ticket is answered on the ticket, so no Resume; a pause
// and any park that is not a gate out of cycles is cleared by Resume, never overridden.
function park(reason: string | null): CrProblem {
  return { ...common.problem, reason, overridable: false };
}

describe('CrControlBar — the buttons for each status', () => {
  afterEach(cleanup);

  it.each([
    {
      kind: 'a failed run',
      status: 'failed',
      problem: { ...park('release plan has no phases'), kind: 'failed', stepIndex: null },
      awaitingHuman: false,
      ticketOpen: false,
      parkedGateLabel: null,
      buttons: ['Restart', 'More ▾'],
      menu: ['Retrospectives', 'Delete'],
    },
    {
      kind: 'a person’s open ticket',
      status: 'blocked',
      problem: null,
      awaitingHuman: true,
      ticketOpen: true,
      parkedGateLabel: null,
      buttons: ['Cancel', 'More ▾'],
      menu: ['Retrospectives', 'Restart', 'Delete'],
    },
    {
      kind: 'a pause',
      status: 'paused',
      problem: null,
      awaitingHuman: false,
      ticketOpen: false,
      parkedGateLabel: null,
      buttons: ['Cancel', 'More ▾', 'Resume'],
      menu: ['Retrospectives', 'Restart', 'Delete'],
    },
    {
      kind: 'a post-run failure on a gate step',
      status: 'blocked',
      problem: park('post-run: push failed: gnutls_handshake() failed'),
      awaitingHuman: false,
      ticketOpen: false,
      parkedGateLabel: 'Design review',
      // A park's Resume is its offer, in its banner (_plans/next-actions.md 4.5).
      buttons: ['Cancel', 'More ▾'],
      menu: ['Retrospectives', 'Restart', 'Delete'],
    },
    {
      kind: 'a session cap',
      status: 'blocked',
      problem: { ...park('session capped (1 of 1 used)'), activityType: 'developer' },
      awaitingHuman: false,
      ticketOpen: false,
      parkedGateLabel: null,
      // A park's Resume is its offer, in its banner (_plans/next-actions.md 4.5).
      buttons: ['Cancel', 'More ▾'],
      menu: ['Retrospectives', 'Restart', 'Delete'],
    },
    {
      kind: 'a park with nothing on record',
      status: 'blocked',
      problem: null,
      awaitingHuman: false,
      ticketOpen: false,
      parkedGateLabel: null,
      // A park's Resume is its offer, in its banner (_plans/next-actions.md 4.5).
      buttons: ['Cancel', 'More ▾'],
      menu: ['Retrospectives', 'Restart', 'Delete'],
    },
  ] as const)('offers $buttons, and $menu under More, after $kind', ({
    status,
    problem,
    awaitingHuman,
    ticketOpen,
    parkedGateLabel,
    buttons,
    menu,
  }) => {
    render(
      <CrControlBar
        {...common}
        status={status}
        problem={problem}
        awaitingHuman={awaitingHuman}
        ticketOpen={ticketOpen}
        parkedGateLabel={parkedGateLabel}
        restart={{ runId: 'run-7', refusal: null, targetBranch: 'develop' }}
        onRedone={vi.fn()}
      />,
    );
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(buttons);
    openMore();
    expect(menuLabels()).toEqual(menu);
  });
});

// _plans/mvp-rework/10-cr-orchestration.md, "Report and web": a change request waiting at its stop
// point reads `paused` but is no person's pause — the bar says it waits for implementation, offers
// Release in place of Resume. A person's release is a command: the api never refuses it for
// overlapping work, and any refusal left is said beside the bar.
// The park's offers (_plans/next-actions.md 4.5): read from `/api/next-actions` for the CR's park,
// shown in its banner (keep-first) and sent through `/api/next-actions/act`; the row keeps Pause,
// Cancel, More and the page's own main action, never a park's Resume, Override or grant of its own.
const SUBJECT = { type: 'park', id: 'cr-1', version: 'v1' };
const KEEPS = { keeps: 'Keeps the branch and its work.', drops: null };
const REVISE: ActionOffer = {
  subject: SUBJECT,
  kind: 'resume',
  mode: 'command',
  label: 'Revise again',
  meaning: 'Runs another revise on the same branch.',
  consequence: KEEPS,
  primary: true,
};
const OVERRIDE: ActionOffer = {
  ...REVISE,
  kind: 'override',
  label: 'Override review',
  meaning: 'Accepts the work as it stands.',
  primary: false,
  args: { form: 'override_reason', initial: { reason: '' } },
};
const GRANT: ActionOffer = {
  ...REVISE,
  kind: 'grant_rounds',
  label: 'Grant review rounds and continue',
  meaning: 'Gives the gate more review rounds.',
  args: { form: 'grant_rounds', initial: { rounds: 1 } },
};
const REDO: ActionOffer = {
  ...REVISE,
  kind: 'redo',
  label: 'Redo from Developer',
  meaning: 'Starts the work again from Developer.',
  primary: false,
  consequence: {
    keeps: 'Keeps everything before Developer.',
    drops: 'It redoes from Developer and drops 45 commits.',
    preview: { href: '/change-requests/cr-1?step=developer&act=redo', label: 'preview' },
  },
  args: { form: 'redo', initial: { activityType: 'developer' } },
};
const RELEASE: ActionOffer = {
  ...REVISE,
  kind: 'stop_release',
  label: 'Release into implementation',
  meaning: 'Releases it from its stop point into implementation.',
};

const PARKED = {
  generation: 1,
  seq: 4,
  updatedAt: '2026-11-10T09:00:00.000Z',
  state: {
    generation: 1,
    park: {
      id: 'park-1',
      kind: 'exhausted',
      stepKey: 'default-cr-3--design_review_l2/cycle-3',
      allowedInputs: ['grant_rounds', 'override', 'redo'],
      exhaustedBudget: 'review',
    },
    gates: {
      'default-cr-3--design_review_l2/cycle-3': { cycle: 3, roundAllowance: 3, checkAllowance: 3 },
    },
  },
} as unknown as CrSnapshot['projection'];

// The api, answering the park's offers and every act with `acted` (done by default).
const SENT: ActResult = { status: 'done', says: 'Sent.', output: null };

function offering(offers: readonly ActionOffer[], acted: ActResult = SENT) {
  const fetchMock = vi.fn((url: string, _init?: RequestInit) => {
    if (url.includes('/api/next-actions/act'))
      return Promise.resolve(Response.json({ data: acted }));
    if (url.includes('/api/next-actions'))
      return Promise.resolve(Response.json({ data: { subject: SUBJECT, offers } }));
    return Promise.resolve(new Response(null, { status: 202 }));
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function actsSent(fetchMock: ReturnType<typeof offering>): unknown[] {
  return fetchMock.mock.calls
    .filter(([url]) => url.includes('/api/next-actions/act'))
    .map(([, init]) => JSON.parse(init?.body as string) as unknown);
}

describe("CrControlBar — the park's offers", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("CR-21: the banner offers Revise again, Override, Redo — the row none of a park's own", async () => {
    offering([REVISE, OVERRIDE, REDO]);
    render(
      <CrControlBar
        {...common}
        status="blocked"
        projection={PARKED}
        parkedGateLabel="Final review"
        onRedone={vi.fn()}
      />,
    );
    const banner = await screen.findByTestId('offered-actions');
    expect(banner.closest('[data-testid="cr-problem"]')).not.toBeNull();
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual([
      'Cancel',
      'More ▾',
      'Revise again',
      'Override review',
      'Redo from Developer',
    ]);
    expect(screen.getByText(/drops 45 commits/)).toBeTruthy();
  });

  it('sends a command offer through act on the version it was offered on, then refreshes', async () => {
    const fetchMock = offering([REVISE, REDO]);
    const onRedone = vi.fn();
    render(
      <CrControlBar
        {...common}
        status="blocked"
        projection={PARKED}
        parkedGateLabel={null}
        onRedone={onRedone}
      />,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Revise again' }));
    await waitFor(() => {
      expect(onRedone).toHaveBeenCalled();
    });
    expect(actsSent(fetchMock)).toEqual([{ subject: SUBJECT, kind: 'resume' }]);
  });

  it('asks for the override’s reason in its form, then sends it', async () => {
    const fetchMock = offering([OVERRIDE, REDO]);
    const onRedone = vi.fn();
    render(
      <CrControlBar
        {...common}
        status="blocked"
        projection={PARKED}
        parkedGateLabel="Final review"
        onRedone={onRedone}
      />,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Override review' }));
    const submit = screen.getByTestId('override-review-submit');
    expect(submit).toHaveProperty('disabled', true);
    fireEvent.change(screen.getByLabelText('Why is the review wrong?'), {
      target: { value: 'the reviewer counted _rogo/ records' },
    });
    fireEvent.click(submit);
    await waitFor(() => {
      expect(onRedone).toHaveBeenCalled();
    });
    expect(actsSent(fetchMock)).toEqual([
      {
        subject: SUBJECT,
        kind: 'override',
        args: { reason: 'the reviewer counted _rogo/ records' },
      },
    ]);
    expect(screen.queryByTestId('override-review-form')).toBeNull();
  });

  it('a closer’s acceptance shows the blocked steps, or warns their statuses could not be read', async () => {
    offering([{ ...OVERRIDE, label: 'Accept blocked steps' }]);
    const gate = {
      stepIndex: 5,
      phaseId: 'phase-1',
      producer: 'developer',
      reason: 'steps blocked: S7',
      closer: {
        activityRecordId: 'closer-1',
        statusesReadable: true,
        steps: [
          { step: 'S7', status: 'blocked' as const, note: 'Hardware verification is unavailable.' },
        ],
      },
    };
    const { rerender } = render(
      <CrControlBar
        {...common}
        status="blocked"
        projection={PARKED}
        parkedGateLabel="Phase completion"
        parkedGate={gate}
        onRedone={vi.fn()}
      />,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Accept blocked steps' }));
    expect(screen.getByTestId('override-review-form').textContent).toContain(
      'S7 — Hardware verification is unavailable.',
    );
    rerender(
      <CrControlBar
        {...common}
        status="blocked"
        projection={PARKED}
        parkedGateLabel="Phase completion"
        parkedGate={{ ...gate, closer: { ...gate.closer, statusesReadable: false, steps: [] } }}
        onRedone={vi.fn()}
      />,
    );
    expect(screen.getByTestId('override-review-form').textContent).toContain('could not be read');
  });

  it('shows both positions and sends one scoped decision, never a gate override', async () => {
    const origin = 'finding:review:A';
    const deliveryRecordId = 'delivery';
    const projection = structuredClone(PARKED);
    if (!projection.state.park) throw new Error('missing park');
    projection.state.park.finding = {
      findingId: origin,
      deliveryRecordId,
      obligationId: 'rule#1',
      problem: 'Missing host coverage',
      toHold: 'Exercise a host-only key',
      status: 'disputed',
      response: 'Already covered',
      reviewerReason: 'Only the item is covered',
    };
    const fetchMock = offering([
      {
        ...REVISE,
        kind: 'decide_finding',
        label: 'Decide this finding',
        args: { form: 'decide_finding', initial: { origin, deliveryRecordId } },
      },
      OVERRIDE,
    ]);
    render(
      <CrControlBar
        {...common}
        status="blocked"
        projection={projection}
        parkedGateLabel="Design review"
        onRedone={vi.fn()}
      />,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Decide this finding' }));
    expect(screen.getByText(/Doer .*Already covered/)).toBeTruthy();
    expect(screen.getByText(/Reviewer: Only the item is covered/)).toBeTruthy();
    const record = screen.getByRole('button', { name: 'Record decision' });
    expect(record).toHaveProperty('disabled', true);
    fireEvent.change(screen.getByLabelText('Decision for this finding only'), {
      target: { value: 'require_fix' },
    });
    fireEvent.change(screen.getByLabelText('Reason'), {
      target: { value: '  Missing host case.  ' },
    });
    fireEvent.click(record);
    await waitFor(() => {
      expect(actsSent(fetchMock)).toEqual([
        {
          subject: SUBJECT,
          kind: 'decide_finding',
          args: {
            origin,
            deliveryRecordId,
            decision: 'require_fix',
            reason: 'Missing host case.',
          },
        },
      ]);
    });
  });

  it('grants rounds through its form, with the gate’s budget', async () => {
    const fetchMock = offering([GRANT, OVERRIDE, REDO]);
    render(
      <CrControlBar
        {...common}
        status="blocked"
        projection={PARKED}
        parkedGateLabel="Design review"
        onRedone={vi.fn()}
      />,
    );
    fireEvent.click(
      await screen.findByRole('button', { name: 'Grant review rounds and continue' }),
    );
    fireEvent.change(screen.getByLabelText('Additional review rounds'), { target: { value: '2' } });
    fireEvent.click(
      screen.getAllByRole('button', { name: 'Grant review rounds and continue' }).at(-1) ??
        document.body,
    );
    await waitFor(() => {
      expect(actsSent(fetchMock)).toEqual([
        { subject: SUBJECT, kind: 'grant_rounds', args: { rounds: 2 } },
      ]);
    });
  });

  it('Redo opens the page’s redo dialog, sending nothing', async () => {
    const fetchMock = offering([REVISE, REDO]);
    const onRedo = vi.fn();
    render(
      <CrControlBar
        {...common}
        status="blocked"
        projection={PARKED}
        parkedGateLabel={null}
        onRedo={onRedo}
        onRedone={vi.fn()}
      />,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Redo from Developer' }));
    await waitFor(() => {
      expect(onRedo).toHaveBeenCalledTimes(1);
    });
    expect(actsSent(fetchMock)).toEqual([]);
  });

  it('says a refusal under the offer that was pressed, with the offers it has now', async () => {
    offering([REVISE, REDO], {
      status: 'refused',
      code: 'stale',
      reason: 'The park moved since it was offered.',
      offers: [REDO],
    });
    const onRedone = vi.fn();
    render(
      <CrControlBar
        {...common}
        status="blocked"
        projection={PARKED}
        parkedGateLabel={null}
        onRedone={onRedone}
      />,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Revise again' }));
    expect((await screen.findByRole('alert')).textContent).toBe(
      'The park moved since it was offered.',
    );
    expect(onRedone).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'Revise again' })).toBeNull();
    });
  });

  it('keeps a Resume 500 visible beside the pressed offer and the existing park reason', async () => {
    const resume: ActionOffer = { ...REVISE, label: 'Resume' };
    const fetchMock = vi.fn((url: string, _init?: RequestInit) => {
      if (url.includes('/api/next-actions/act')) {
        return Promise.resolve(
          Response.json(
            {
              error: { code: 'INTERNAL_ERROR', message: 'Internal server error' },
            },
            { status: 500 },
          ),
        );
      }
      if (url.includes('/api/next-actions')) {
        return Promise.resolve(Response.json({ data: { subject: SUBJECT, offers: [resume] } }));
      }
      return Promise.resolve(new Response(null, { status: 202 }));
    });
    vi.stubGlobal('fetch', fetchMock);
    const onRedone = vi.fn();
    render(
      <CrControlBar
        {...common}
        status="blocked"
        projection={PARKED}
        parkedGateLabel={null}
        onRedone={onRedone}
      />,
    );
    const button = await screen.findByRole('button', { name: 'Resume' });
    fireEvent.click(button);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe('Internal server error');
    expect(alert.closest('li')?.contains(button)).toBe(true);
    expect(button.getAttribute('aria-describedby')).toBe(alert.id);
    expect(screen.getByTestId('cr-problem').textContent).toContain(common.problem.reason);
    expect(onRedone).not.toHaveBeenCalled();
    expect(button).toHaveProperty('disabled', false);
    expect(actsSent(fetchMock)).toEqual([{ subject: SUBJECT, kind: 'resume' }]);
  });

  it('opened on ?act=override: the override’s form is open', async () => {
    offering([REVISE, OVERRIDE]);
    render(
      <CrControlBar
        {...common}
        status="blocked"
        projection={PARKED}
        parkedGateLabel="Final review"
        initialAct="override"
        onRedone={vi.fn()}
      />,
    );
    expect(await screen.findByTestId('override-review-form')).toBeTruthy();
  });

  it('prod nexus-pipeline CR-3: a gate parked as not converging is the person’s with no ticket — the banner says why and offers', async () => {
    offering([REVISE, OVERRIDE, REDO]);
    const reason =
      'The developer review is not converging: round 2 fixed 2 of the 2 concern(s) sent back, raised 2 new, and 2 stay open.';
    render(
      <CrControlBar
        {...common}
        status="blocked"
        problem={{ ...common.problem, reason, activityType: 'cr_reviewer' }}
        problemStepLabel="Final review (merge gate)"
        projection={PARKED}
        awaitingHuman
        ticketOpen={false}
        parkedGateLabel="Final review (merge gate)"
        onRedone={vi.fn()}
      />,
    );
    const banner = screen.getByTestId('cr-problem');
    expect(banner.textContent).toContain('⚠ Blocked at Final review (merge gate)');
    expect(banner.textContent).toContain('not converging');
    const revise = await screen.findByRole('button', { name: 'Revise again' });
    expect(revise.closest('[data-testid="cr-problem"]')).not.toBeNull();
    expect(screen.getByRole('button', { name: 'Override review' })).toBeTruthy();
  });

  it('a person’s open ticket: no park banner — its panel is the way forward', () => {
    offering([REVISE]);
    render(
      <CrControlBar
        {...common}
        status="blocked"
        projection={PARKED}
        awaitingHuman
        ticketOpen
        parkedGateLabel={null}
        onRedone={vi.fn()}
      />,
    );
    expect(screen.queryByTestId('cr-problem')).toBeNull();
  });

  it('a park with nothing on record says it is blocked, and offers what the park offers', () => {
    offering([]);
    render(
      <CrControlBar
        {...common}
        status="blocked"
        problem={null}
        parkedGateLabel={null}
        onRedone={vi.fn()}
      />,
    );
    expect(screen.getByTestId('cr-problem').textContent).toBe('⚠ Blocked.');
  });
});

describe('CrControlBar — the stop point', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  const waiting = {
    after: 'detailed_design' as const,
    stoppedAt: '2026-10-18T10:00:00.000Z',
    releasedBy: null,
    releasedAt: null,
  };

  it.each([
    false,
    true,
  ])('renders the shared stop source and live Dispatcher state (%s), without a release promise', (on) => {
    offering([RELEASE]);
    const explanation: StopPointExplanation = {
      source: {
        kind: 'repository_policy',
        repositoryId: 'repo-a',
        setting: 'dispatcher.stopAfter',
        selectedAt: waiting.stoppedAt,
      },
      arrivedAt: waiting.stoppedAt,
      automation: on ? 'on' : 'off',
      release: 'pending_checks',
      personReleaseOffered: true,
      explanation: `Repository policy selected this stop. ${on ? 'The Dispatcher is on; automatic release still depends on admission.' : 'The Dispatcher is off and will not release it automatically.'}`,
      next: 'Use the offered release; admission is checked again.',
    };
    const { rerender } = render(
      <CrControlBar
        {...common}
        status="paused"
        projection={PARKED}
        parkedGateLabel={null}
        onRedone={vi.fn()}
        stop={{ ...waiting, explanation }}
      />,
    );
    expect(screen.getByTestId('stop-point-banner').textContent).toContain(explanation.explanation);
    expect(screen.getByTestId('stop-point-banner').textContent).not.toContain(
      'once nothing overlaps',
    );
    const person = {
      ...explanation,
      source: { kind: 'person' as const, by: 'auth0|owner', selectedAt: waiting.stoppedAt },
      explanation: 'A person selected this stop. The run is also paused.',
    };
    rerender(
      <CrControlBar
        {...common}
        status="paused"
        projection={PARKED}
        parkedGateLabel={null}
        onRedone={vi.fn()}
        stop={{ ...waiting, explanation: person }}
      />,
    );
    expect(screen.getByTestId('stop-point-banner').textContent).toContain('A person selected');
    expect(screen.getByTestId('stop-point-banner').textContent).not.toContain('Repository policy');
  });

  it('waiting: the park’s Release in place of Resume, with the banner; a plain pause still offers Resume', async () => {
    const fetchMock = offering([RELEASE, REDO]);
    render(
      <CrControlBar
        {...common}
        status="paused"
        projection={PARKED}
        parkedGateLabel={null}
        onRedone={vi.fn()}
        stop={waiting}
      />,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Release into implementation' }));
    expect(screen.queryByRole('button', { name: 'Resume' })).toBeNull();
    expect(screen.getByTestId('stop-point-banner').textContent).toContain(
      'Waiting for implementation since',
    );
    await waitFor(() => {
      expect(actsSent(fetchMock)).toEqual([{ subject: SUBJECT, kind: 'stop_release' }]);
    });
    cleanup();
    render(<CrControlBar {...common} status="paused" parkedGateLabel={null} onRedone={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Resume' })).toBeTruthy();
    expect(screen.queryByTestId('stop-point-banner')).toBeNull();
  });
});

// 04-join-any-session: a person stepped into a running step and has not carried on. The row's main
// action is the page's Carry on, never a plain Resume, and there is nothing to pause.
describe('CrControlBar — stepped in', () => {
  afterEach(() => {
    cleanup();
  });

  it('offers Cancel, Redo and the page’s Carry on — no Pause, no Resume — and says who stepped in', () => {
    render(
      <CrControlBar
        {...common}
        status="stepped_in"
        parkedGateLabel={null}
        redoLabel="Redo from Solution architect…"
        onRedo={vi.fn()}
        onRedone={vi.fn()}
        primary={<Button>Carry on</Button>}
        steppedInNote="ann stepped in on Solution architect."
      />,
    );
    const names = screen.getAllByRole('button').map((b) => b.textContent);
    expect(names).toContain('Cancel');
    expect(names).toContain('Carry on');
    expect(names).not.toContain('Pause');
    expect(names).not.toContain('Resume');
    openMore();
    expect(menuLabels()).toContain('Redo from Solution architect…');
    expect(screen.getByTestId('stepped-in-banner').textContent).toContain(
      'ann stepped in on Solution architect.',
    );
  });
});

// Restart = Redo from the first step (_plans/one-redo-always-available.md 4.2): in the More menu
// for every started change request, on the bar as the main action of a failed or cancelled one; it names the run the page showed, and a refused one is greyed with the api's reason.
describe('CrControlBar — Restart', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  const offered = { runId: 'run-7', refusal: null, targetBranch: 'develop' };

  it.each([
    'implementation',
    'design',
    'paused',
    'blocked',
    'stepped_in',
  ] as const)('is offered while %s, and sends the run the page showed', async (status) => {
    const fetchMock = vi.fn(() => Promise.resolve(Response.json({ workflowId: 'cr-cr-1' })));
    vi.stubGlobal('fetch', fetchMock);
    render(
      <CrControlBar
        {...common}
        status={status}
        parkedGateLabel={null}
        restart={offered}
        onRedone={vi.fn()}
      />,
    );
    openMore();
    fireEvent.click(menuItem('Restart'));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api/api/change-requests/cr-1/restart');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string)).toEqual({ expectedRunId: 'run-7' });
  });

  it.each([
    'failed',
    'cancelled',
  ] as const)('a %s change request offers Restart on the bar, Redo and Delete under More', (status) => {
    render(
      <CrControlBar
        {...common}
        status={status}
        problem={null}
        parkedGateLabel={null}
        redoLabel="Redo from Solution Architect…"
        onRedo={vi.fn()}
        restart={offered}
        onRedone={vi.fn()}
      />,
    );
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['Restart', 'More ▾']);
    openMore();
    expect(menuLabels()).toEqual(['Retrospectives', 'Redo from Solution Architect…', 'Delete']);
  });

  // It starts over on the latest target branch (_plans/conversation-windows-and-detail-level.md
  // 6.4), and its title says so.
  it('its line says it starts over on the latest target branch, its intake kept', () => {
    render(
      <CrControlBar
        {...common}
        status="design"
        parkedGateLabel={null}
        restart={{ ...offered, targetBranch: 'main' }}
        onRedone={vi.fn()}
      />,
    );
    openMore();
    expect(menuItem('Restart').textContent).toBe(
      'RestartStart it over on the latest main: every step from its first runs again, its intake kept',
    );
  });

  it('a completed change request offers neither (the page passes no offer)', () => {
    render(
      <CrControlBar
        {...common}
        status="completed"
        problem={null}
        parkedGateLabel={null}
        redoLabel="Redo from Solution Architect…"
        onRedo={vi.fn()}
        restart={null}
        onRedone={vi.fn()}
      />,
    );
    expect(screen.queryByRole('button', { name: 'Restart' })).toBeNull();
    openMore();
    expect(menuLabels()).toEqual(['Retrospectives', 'Delete']);
  });

  it('refused: greyed, its reason the tooltip and the accessible description', () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    render(
      <CrControlBar
        {...common}
        status="failed"
        problem={null}
        parkedGateLabel={null}
        restart={{ runId: 'run-7', refusal: 'Its worktree is gone.', targetBranch: 'develop' }}
        onRedone={vi.fn()}
      />,
    );
    const restart = screen.getByRole('button', { name: 'Restart' });
    expect(restart).toHaveProperty('disabled', true);
    expect(restart.getAttribute('aria-describedby')).not.toBeNull();
    const reason = document.querySelector(
      `[id="${restart.getAttribute('aria-describedby') ?? ''}"]`,
    );
    expect(reason?.textContent).toBe('Cannot restart: Its worktree is gone.');
    expect(restart.parentElement?.getAttribute('title')).toBe(
      'Cannot restart: Its worktree is gone.',
    );
    fireEvent.click(restart);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('a workflow that cannot replay is still restarted and redone (the CR-12 case)', () => {
    render(
      <CrControlBar
        {...common}
        health={{ stuck: true, attempt: 3, reason: 'nondeterminism' }}
        status="blocked"
        parkedGateLabel={null}
        redoLabel="Redo from Solution Architect…"
        onRedo={vi.fn()}
        restart={offered}
        onRedone={vi.fn()}
      />,
    );
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveProperty('disabled', true);
    openMore();
    expect(menuItem('Restart')).toHaveProperty('disabled', false);
    expect(menuItem('Redo from Solution Architect…')).toHaveProperty('disabled', false);
  });

  it('a stranded one (no run named) is restarted, sending no run', async () => {
    const fetchMock = vi.fn(() => Promise.resolve(Response.json({ workflowId: 'cr-cr-1' })));
    vi.stubGlobal('fetch', fetchMock);
    render(
      <CrControlBar
        {...common}
        status="design"
        parkedGateLabel={null}
        restart={{ runId: null, refusal: null, targetBranch: 'develop' }}
        onRedone={vi.fn()}
      />,
    );
    openMore();
    const restart = menuItem('Restart');
    expect(restart).toHaveProperty('disabled', false);
    fireEvent.click(restart);
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api/api/change-requests/cr-1/restart');
    expect(init.body).toBeUndefined();
  });

  it('refused in the menu: greyed, its reason the line under it', () => {
    render(
      <CrControlBar
        {...common}
        status="design"
        parkedGateLabel={null}
        restart={{ runId: 'run-7', refusal: 'Its worktree is gone.', targetBranch: 'develop' }}
        onRedone={vi.fn()}
      />,
    );
    openMore();
    const restart = menuItem('Restart');
    expect(restart).toHaveProperty('disabled', true);
    expect(restart.textContent).toBe('RestartCannot restart: Its worktree is gone.');
  });
});

// Delete, from the More menu: asked once in a dialog, the safe way out focused.
describe('CrControlBar — Delete', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('asks first, then deletes and hands the page on', async () => {
    const fetchMock = vi.fn(() => Promise.resolve(new Response(null, { status: 204 })));
    vi.stubGlobal('fetch', fetchMock);
    const onDeleted = vi.fn();
    render(
      <CrControlBar
        {...common}
        onDeleted={onDeleted}
        status="implementation"
        parkedGateLabel={null}
        onRedone={vi.fn()}
      />,
    );
    openMore();
    fireEvent.click(menuItem('Delete'));
    expect(screen.getByText('Delete CR-21?')).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Delete for good' }));
    await waitFor(() => {
      expect(onDeleted).toHaveBeenCalledTimes(1);
    });
    expect(fetchMock).toHaveBeenCalledWith(
      'https://api/api/change-requests/cr-1',
      expect.objectContaining({ method: 'DELETE' }),
    );
  });
});
