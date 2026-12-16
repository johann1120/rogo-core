// @vitest-environment jsdom
// `?act=redo` opens the redo dialog filled in (_plans/initiatives-and-epics/detailed-design-stage4.md,
// 9a "The Dispatcher suggests a redo"): the step the suggestion names, the judgement's note as the
// instructions (read from the inputs check), or a reworked plan's note from the link, and "Update
// from main first" ticked. A change request that cannot be redone opens nothing. A step's card
// is resolved through the shared targetOf function.

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Button } from '../../../shared/components/ui/button';
import { changeRequest } from '../../../shared/lib/__fixtures__/snapshot';
import { redoPreview, redoSnapshot, redoStepsFor } from '../__fixtures__/redo';
import { midSentence } from '../RedoDialog';
import { RedoProvider, restartOffer, useRedo } from './RedoHost';

const api = { apiUrl: 'http://api.test', accessToken: 't' };
const JUDGEMENT = '00000000-0000-4000-8000-0000000000f1';

function checkWith(judgementId: string) {
  return {
    changeRequestId: 'cr-1',
    customerId: '00000000-0000-4000-8000-0000000000c1',
    fetchedAt: null,
    finding: {
      kind: 'landed',
      key: 'landed:cr-1:abc',
      changeRequest: {},
      basis: { kind: 'base', sha: 'x', at: null },
      landed: [],
      judgement: {
        id: judgementId,
        status: 'affects',
        reason: 'r',
        redo: 'high_level_design',
        note: 'Take refund amounts in minor units.',
        at: '2026-09-29T10:31:00Z',
      },
      proposes: null,
    },
  };
}

function stub(judgementId = JUDGEMENT) {
  const fetchMock = vi.fn((url: string, _init?: RequestInit) =>
    Promise.resolve(
      url.includes('/check')
        ? Response.json({ data: checkWith(judgementId) })
        : Response.json({ data: redoPreview() }),
    ),
  );
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

// Exercise targetOf directly, without depending on either page button.
function TargetProbe({
  activityType,
  phaseId,
}: {
  readonly activityType: string;
  readonly phaseId: string | null;
}) {
  const redo = useRedo();
  const target = redo?.targetOf(activityType, phaseId) ?? null;
  if (target === null || redo === null) return null;
  return (
    <Button
      data-target={target.key}
      onClick={() => {
        redo.open({ step: { activityType, phaseId } });
      }}
    >
      Redo from {midSentence(target.label)}…
    </Button>
  );
}

function host(over: Partial<Parameters<typeof RedoProvider>[0]> = {}) {
  return (
    <RedoProvider
      api={api}
      snapshot={redoSnapshot()}
      redoSteps={redoStepsFor(redoSnapshot())}
      requests={[]}
      initialAsk={null}
      workItemNumber="E-3"
      onRedone={vi.fn()}
      {...over}
    >
      <TargetProbe activityType="design_review_l1" phaseId={null} />
    </RedoProvider>
  );
}

function stepSelect(): HTMLSelectElement {
  return screen.getByLabelText<HTMLSelectElement>('Step');
}

describe('?act=redo', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('opens on the step a judgement names, its note as the instructions, main ticked', async () => {
    const fetchMock = stub();
    render(
      host({
        initialAsk: { step: 'plan', activityType: null, judgementId: JUDGEMENT, note: null },
      }),
    );
    expect(await screen.findByTestId('redo-dialog')).toBeTruthy();
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      'http://api.test/api/dispatch/change-requests/cr-1/check?fresh=0',
    );
    expect(stepSelect().value).toBe('cr:release_planner');
    expect(screen.getByLabelText<HTMLTextAreaElement>('Instructions').value).toBe(
      'Take refund amounts in minor units.',
    );
    expect(await screen.findByRole('checkbox', { name: 'Update from main first' })).toHaveProperty(
      'checked',
      true,
    );
    expect(
      screen.getByText(/filled in from the Dispatcher’s judgement of \d\d:\d\d$/),
    ).toBeTruthy();
  });

  it('without a step, the judgement’s own step is used', async () => {
    stub();
    render(
      host({ initialAsk: { step: null, activityType: null, judgementId: JUDGEMENT, note: null } }),
    );
    await screen.findByTestId('redo-dialog');
    expect(stepSelect().value).toBe('cr:solution_architect');
  });

  // Phase 5, 5.5: before a judgement exists, `from` is the landed head's sha. It matches no
  // judgement, so the dialog claims no fill (it used to say "filled in from the Dispatcher's
  // judgement"), and main is still ticked: something landed.
  it('a judgement it cannot find opens on the step alone, main ticked, filled from nothing', async () => {
    stub('00000000-0000-4000-8000-0000000000f2');
    render(
      host({
        initialAsk: {
          step: 'implementation',
          activityType: null,
          judgementId: JUDGEMENT,
          note: null,
        },
      }),
    );
    await screen.findByTestId('redo-dialog');
    expect(stepSelect().value).toBe('cr:implementation');
    expect(screen.getByLabelText<HTMLTextAreaElement>('Instructions').value).toBe('');
    expect(await screen.findByRole('checkbox', { name: 'Update from main first' })).toHaveProperty(
      'checked',
      true,
    );
    expect(screen.queryByText(/filled in from/)).toBeNull();
  });

  it('a landed head’s sha in `from` opens on the high-level design, main ticked, filled from nothing', async () => {
    stub();
    render(
      host({
        initialAsk: {
          step: 'high_level_design',
          activityType: null,
          judgementId: 'c3a1f09b7e2d4c5a8b6e0f1d2c3b4a5968778695',
          note: null,
        },
      }),
    );
    await screen.findByTestId('redo-dialog');
    expect(stepSelect().value).toBe('cr:solution_architect');
    expect(screen.getByLabelText<HTMLTextAreaElement>('Instructions').value).toBe('');
    expect(await screen.findByRole('checkbox', { name: 'Update from main first' })).toHaveProperty(
      'checked',
      true,
    );
    expect(screen.queryByText(/filled in from/)).toBeNull();
  });

  it('a reworked plan’s note comes in the link', async () => {
    const fetchMock = stub();
    render(
      host({
        initialAsk: {
          step: null,
          activityType: null,
          judgementId: null,
          note: 'Plan v2: minor units.',
        },
      }),
    );
    await screen.findByTestId('redo-dialog');
    expect(screen.getByLabelText<HTMLTextAreaElement>('Instructions').value).toBe(
      'Plan v2: minor units.',
    );
    expect(screen.getByText(/filled in from E-3’s new plan$/)).toBeTruthy();
    expect(stepSelect().value).toBe('cr:release_planner');
    expect(fetchMock.mock.calls.some(([url]) => url.includes('/check'))).toBe(false);
  });

  it('the Dashboard’s parked gate names the producer: its step, main left as it is', async () => {
    const fetchMock = stub();
    render(
      host({
        initialAsk: {
          step: null,
          activityType: 'solution_architect',
          judgementId: null,
          note: null,
        },
      }),
    );
    await screen.findByTestId('redo-dialog');
    expect(stepSelect().value).toBe('cr:solution_architect');
    expect(await screen.findByRole('checkbox', { name: 'Update from main first' })).toHaveProperty(
      'checked',
      false,
    );
    expect(screen.queryByText(/filled in from/)).toBeNull();
    expect(fetchMock.mock.calls.some(([url]) => url.includes('/check'))).toBe(false);
  });

  it('opens nothing on a change request that cannot be redone', async () => {
    const fetchMock = stub();
    render(
      host({
        snapshot: redoSnapshot({ changeRequest: changeRequest({ status: 'completed' }) }),
        initialAsk: { step: 'plan', activityType: null, judgementId: null, note: null },
      }),
    );
    await Promise.resolve();
    expect(screen.queryByTestId('redo-dialog')).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('Redo target of a step', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('is named for the step it redoes from and opens the dialog on it, sending nothing', async () => {
    const fetchMock = stub();
    render(host());
    fireEvent.click(screen.getByRole('button', { name: 'Redo from Design review…' }));
    await screen.findByTestId('redo-dialog');
    expect(stepSelect().value).toBe('cr:design_review_l1');
    expect(await screen.findByRole('checkbox', { name: 'Update from main first' })).toHaveProperty(
      'checked',
      false,
    );
    await waitFor(() => {
      expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
    });
  });

  it('a step of a closed phase is its own target', () => {
    stub();
    render(
      <RedoProvider
        api={api}
        snapshot={redoSnapshot()}
        redoSteps={redoStepsFor(redoSnapshot())}
        requests={[]}
        initialAsk={null}
        workItemNumber={null}
        onRedone={vi.fn()}
      >
        <TargetProbe activityType="developer" phaseId="phase-1" />
      </RedoProvider>,
    );
    const target = screen.getByRole('button', { name: 'Redo from Developer, phase 1…' });
    expect(target.dataset['target']).toBe('phase-1:developer');
  });

  it('shows nothing for a step with nothing to redo from', () => {
    stub();
    render(
      <RedoProvider
        api={api}
        snapshot={redoSnapshot()}
        redoSteps={redoStepsFor(redoSnapshot(), {
          'cr:release_planner': 'The step before it is pending.',
          'cr:plan_review_l1': 'The step before it is pending.',
        })}
        requests={[]}
        initialAsk={null}
        workItemNumber={null}
        onRedone={vi.fn()}
      >
        <TargetProbe activityType="release_planner" phaseId={null} />
      </RedoProvider>,
    );
    expect(screen.queryByRole('button', { name: /^Redo from/ })).toBeNull();
  });
});

// Phase 4: every started change request is redone — running, failed, cancelled, unable to replay
// — and a step row's redo says why the api refuses it.
function StepRedoProbe({
  stepIndex,
  phaseId,
}: {
  readonly stepIndex: number;
  readonly phaseId: string | null;
}) {
  const redo = useRedo();
  const step = redo?.stepRedo?.(stepIndex, phaseId) ?? null;
  if (step === null) return <span>no row redo</span>;
  return <span>{step.refusal === null ? `redo ${step.label}` : `refused: ${step.refusal}`}</span>;
}

describe('Redo on every step (one redo, always available — 4.1)', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  function probe(snapshot = redoSnapshot(), refused: Record<string, string> = {}) {
    stub();
    render(
      <RedoProvider
        api={api}
        snapshot={snapshot}
        redoSteps={redoStepsFor(snapshot, refused)}
        requests={[]}
        initialAsk={null}
        workItemNumber={null}
        onRedone={vi.fn()}
      >
        <StepRedoProbe stepIndex={5} phaseId={null} />
        <StepRedoProbe stepIndex={2} phaseId="phase-2" />
        <TargetProbe activityType="release_planner" phaseId={null} />
      </RedoProvider>,
    );
  }

  it('a step row’s redo is its target, or the api’s reason it is refused', () => {
    probe(redoSnapshot(), { 'phase-2:code_review_l1': 'The step before it is pending.' });
    expect(screen.getByText('redo Release Planner')).toBeTruthy();
    expect(screen.getByText('refused: The step before it is pending.')).toBeTruthy();
  });

  it.each([
    'failed',
    'cancelled',
    'blocked',
  ] as const)('a %s change request is redone', (status) => {
    probe(redoSnapshot({ changeRequest: changeRequest({ status }) }));
    expect(screen.getByRole('button', { name: 'Redo from Release Planner…' })).toBeTruthy();
  });

  it('a workflow that cannot replay is redone (the redo terminates its run)', () => {
    probe(
      redoSnapshot({
        health: { stuck: true, reason: 'nondeterminism', attempt: 3 },
      }),
    );
    expect(screen.getByRole('button', { name: 'Redo from Release Planner…' })).toBeTruthy();
  });

  it('a completed change request offers no redo, on no row', () => {
    probe(redoSnapshot({ changeRequest: changeRequest({ status: 'completed' }) }));
    expect(screen.queryByRole('button', { name: /^Redo from/ })).toBeNull();
    expect(screen.getAllByText('no row redo')).toHaveLength(2);
  });
});

// Restart = Redo from the first step, as the api's list says (`RedoStepsView.restart`).
describe('restartOffer', () => {
  const started = redoSnapshot({ changeRequest: changeRequest({ status: 'design' }) });

  it('a stranded change request (no step listed) is restarted, naming no run', () => {
    expect(
      restartOffer(started, {
        view: { runId: null, restart: { refusal: null }, steps: [] },
        error: null,
      }),
    ).toEqual({ runId: null, refusal: null, targetBranch: 'main' });
  });

  it('refused as the api says, with the run it read', () => {
    expect(
      restartOffer(started, {
        view: {
          runId: 'run-7',
          restart: { refusal: { code: 'NO_WORKTREE', says: 'Its worktree is gone.' } },
          steps: [],
        },
        error: null,
      }),
    ).toEqual({ runId: 'run-7', refusal: 'Its worktree is gone.', targetBranch: 'main' });
  });

  it('not offered on a draft or a completed change request', () => {
    const view = { runId: null, restart: { refusal: null }, steps: [] };
    for (const status of ['draft', 'completed'] as const) {
      expect(
        restartOffer(redoSnapshot({ changeRequest: changeRequest({ status }) }), {
          view,
          error: null,
        }),
      ).toBeNull();
    }
  });
});
