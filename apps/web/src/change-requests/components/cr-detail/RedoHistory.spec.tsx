// @vitest-environment jsdom
// The redo requests in the change request page's history
// (_plans/initiatives-and-epics/detailed-design-stage4.md, 9a "Screens"): who asked and when,
// which step, the instructions, what it reset and cleared, whether the update from main merged —
// and a conflict names its files, leads to the merge conflict tool and offers Redo… again, without
// the update; merged by hand there, it says so (_plans/merge-conflict-with-main.md 4.3). A restart
// says it started the branch over on the target branch's head
// (_plans/conversation-windows-and-detail-level.md Phase 6).

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { run } from '@/shared/lib/__fixtures__/runTree';
import { formatStamp } from '@/shared/lib/formatDuration';

import { redoPreview, redoRequest, redoSnapshot, redoStepsFor } from '../__fixtures__/redo';
import { RedoHistory } from './RedoHistory';
import { RedoProvider } from './RedoHost';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function entries(): HTMLElement[] {
  return screen.getAllByTestId('redo-entry');
}

function disclosures(): HTMLDetailsElement[] {
  return entries().map((entry) => {
    const details = entry.querySelector('details');
    if (details === null) throw new Error('A redo entry must have a disclosure');
    return details;
  });
}

function summary(details: HTMLDetailsElement): HTMLElement {
  const element = details.querySelector('summary');
  if (element === null) throw new Error('A redo disclosure must have a summary');
  return element;
}

// The section's own fold (cr-focus-view-declutter 2.2): the outer `<details>`.
function section(): HTMLDetailsElement {
  const details = screen.getByTestId('redo-history').querySelector(':scope > details');
  if (!(details instanceof HTMLDetailsElement)) throw new Error('The section must fold');
  return details;
}

describe('RedoHistory section fold', () => {
  it('is closed when every request is resolved, and says the count', () => {
    render(
      <RedoHistory
        requests={[
          redoRequest({ id: 'redo-3', number: 3, outcome: 'superseded' }),
          redoRequest({ id: 'redo-2', number: 2 }),
          redoRequest(),
        ]}
        crNumber={5}
      />,
    );
    expect(section().open).toBe(false);
    expect(summary(section()).textContent).toBe('Redo requests (3)');
    // Closed is not gone: the entries stay in the DOM.
    expect(entries()).toHaveLength(3);
  });

  it.each([
    null,
    'failed',
    'update_conflicted',
  ] as const)('is open with a %s request among resolved ones', (outcome) => {
    render(
      <RedoHistory
        requests={[redoRequest({ id: 'redo-2', number: 2, outcome }), redoRequest()]}
        crNumber={5}
      />,
    );
    expect(section().open).toBe(true);
  });

  it('is open when the request just made here is among them', () => {
    render(<RedoHistory requests={[redoRequest()]} crNumber={5} freshNumber={1} />);
    expect(section().open).toBe(true);
  });

  it('stays closed for a fresh number that names no request', () => {
    render(<RedoHistory requests={[redoRequest()]} crNumber={5} freshNumber={7} />);
    expect(section().open).toBe(false);
  });

  it('a request resolving never closes it on someone reading', () => {
    const { rerender } = render(
      <RedoHistory requests={[redoRequest({ outcome: null })]} crNumber={5} />,
    );
    expect(section().open).toBe(true);
    rerender(<RedoHistory requests={[redoRequest()]} crNumber={5} />);
    expect(section().open).toBe(true);
  });

  it('stays as the person set it when the default flips', () => {
    const resolved = [redoRequest()];
    const live = [redoRequest({ id: 'redo-2', number: 2, outcome: null }), redoRequest()];
    const { rerender } = render(<RedoHistory requests={resolved} crNumber={5} />);
    expect(fireEvent.click(summary(section()))).toBe(false);
    expect(section().open).toBe(true);
    rerender(<RedoHistory requests={resolved} crNumber={5} />);
    expect(section().open).toBe(true);

    // Closed by hand while a request waits: a second redo arriving keeps it closed.
    rerender(<RedoHistory requests={live} crNumber={5} />);
    fireEvent.click(summary(section()));
    expect(section().open).toBe(false);
    rerender(
      <RedoHistory
        requests={[redoRequest({ id: 'redo-3', number: 3, outcome: null }), ...live]}
        crNumber={5}
      />,
    );
    expect(section().open).toBe(false);
  });

  it('a click inside an entry leaves the section as it was', () => {
    render(<RedoHistory requests={[redoRequest()]} crNumber={5} />);
    const entry = disclosures()[0];
    if (entry === undefined) throw new Error('Expected a redo');
    fireEvent.click(summary(entry));
    expect(entry.open).toBe(true);
    expect(section().open).toBe(false);
  });

  it('the section is still named "Redo requests"', () => {
    render(<RedoHistory requests={[redoRequest()]} crNumber={5} />);
    expect(screen.getByRole('region', { name: /^Redo requests/ })).toBe(
      screen.getByTestId('redo-history'),
    );
    expect(screen.getByRole('heading', { level: 2, name: 'Redo requests (1)' })).toBeTruthy();
  });
});

describe('RedoHistory', () => {
  it('shows nothing for a change request never redone', () => {
    const { container } = render(<RedoHistory requests={[]} crNumber={5} />);
    expect(container.innerHTML).toBe('');
  });

  it('folds two applied redos to one line and opens just the clicked entry with every detail', () => {
    const requestedAt = '2026-10-09T16:39:00Z';
    render(
      <RedoHistory
        requests={[
          redoRequest({
            id: 'redo-2',
            number: 2,
            label: 'Preview Deploy',
            requestedAt,
            appliedAt: requestedAt,
            instructions: null,
            headBefore: 'a072a9eaa',
            resetTo: '62bd871aa',
            updateBase: false,
            baseAfter: null,
          }),
          redoRequest({ label: 'Final review' }),
        ]}
        crNumber={5}
      />,
    );
    const [newest, older] = disclosures();
    if (newest === undefined || older === undefined) throw new Error('Expected two redos');
    expect(newest.open).toBe(false);
    expect(older.open).toBe(false);
    expect(summary(newest).textContent).toBe(
      `Redo 2: Preview Deploy · ${formatStamp(requestedAt)} · applied`,
    );
    expect(summary(newest).textContent).not.toContain('No instructions.');
    expect(summary(newest).textContent).not.toContain('Reset the branch');

    expect(fireEvent.click(summary(newest))).toBe(false);
    expect(newest.open).toBe(true);
    expect(older.open).toBe(false);
    const body = newest.querySelector('summary + div');
    expect(body?.textContent).toContain('requested by jana@ledgerly');
    expect(body?.textContent).toContain('No instructions.');
    expect(body?.textContent).toContain('Reset the branch from a072a9e to 62bd871');
    expect(body?.textContent).toContain(
      'Superseded phases 1 and 2; cancelled 1 ticket: Code review; cleared 1 verdict.',
    );
    expect(body?.textContent).toContain('Not updated from main');
    expect(body?.textContent).toContain(
      `Applied ${formatStamp(requestedAt)}; Preview Deploy runs again.`,
    );
  });

  it.each([
    { outcome: null, word: 'waiting', open: true },
    { outcome: 'applied', word: 'applied', open: false },
    { outcome: 'superseded', word: 'superseded', open: false },
    { outcome: 'failed', word: 'failed', open: true },
    { outcome: 'update_conflicted', word: 'update_conflicted', open: true },
  ] as const)('$word carries its outcome and starts open=$open with a text-only summary', ({
    outcome,
    word,
    open,
  }) => {
    render(<RedoHistory requests={[redoRequest({ outcome })]} crNumber={5} />);
    const details = disclosures()[0];
    if (details === undefined) throw new Error('Expected a redo');
    expect(details.open).toBe(open);
    expect(details.parentElement?.dataset['outcome']).toBe(word);
    expect(summary(details).textContent).toContain(` · ${word}`);
    expect(summary(details).querySelector('button, a')).toBeNull();
    expect(summary(details).textContent).not.toContain('requested by');
  });

  it.each([
    'applied',
    'superseded',
  ] as const)('folds a waiting redo when it settles to %s', (outcome) => {
    const { rerender } = render(
      <RedoHistory requests={[redoRequest({ outcome: null, appliedAt: null })]} crNumber={5} />,
    );
    expect(disclosures()[0]?.open).toBe(true);
    rerender(<RedoHistory requests={[redoRequest({ outcome })]} crNumber={5} />);
    expect(disclosures()[0]?.open).toBe(false);
  });

  it('keeps a clicked choice across a same-outcome re-read but forgets it on remount', () => {
    const request = redoRequest();
    const { rerender, unmount } = render(<RedoHistory requests={[request]} crNumber={5} />);
    const details = disclosures()[0];
    if (details === undefined) throw new Error('Expected a redo');
    fireEvent.click(summary(details));
    expect(details.open).toBe(true);
    rerender(
      <RedoHistory
        requests={[{ ...request, instructions: 'Re-read instructions.' }]}
        crNumber={5}
      />,
    );
    expect(disclosures()[0]?.open).toBe(true);
    expect(screen.getByText('Re-read instructions.')).toBeTruthy();
    unmount();
    render(<RedoHistory requests={[request]} crNumber={5} />);
    expect(disclosures()[0]?.open).toBe(false);
  });

  it('ignores a mount toggle that restates open, so waiting still folds when applied', () => {
    const { rerender } = render(
      <RedoHistory requests={[redoRequest({ outcome: null })]} crNumber={5} />,
    );
    const details = disclosures()[0];
    if (details === undefined) throw new Error('Expected a redo');
    fireEvent(details, new Event('toggle'));
    expect(details.open).toBe(true);
    rerender(<RedoHistory requests={[redoRequest()]} crNumber={5} />);
    expect(details.open).toBe(false);
  });

  it('records a toggle the page did not cause only for the outcome on screen', () => {
    const request = redoRequest({ outcome: null });
    const { rerender } = render(<RedoHistory requests={[request]} crNumber={5} />);
    const details = disclosures()[0];
    if (details === undefined) throw new Error('Expected a redo');
    details.open = false;
    fireEvent(details, new Event('toggle'));
    rerender(<RedoHistory requests={[{ ...request }]} crNumber={5} />);
    expect(details.open).toBe(false);
    rerender(<RedoHistory requests={[{ ...request, outcome: 'failed' }]} crNumber={5} />);
    expect(details.open).toBe(true);
  });

  it('cancels a summary click to fold waiting, then opens a live conflict before its late toggle', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(Response.json({ data: redoPreview() }))),
    );
    const request = redoRequest({ outcome: null, appliedAt: null, baseAfter: null });
    const onRedone = vi.fn();
    const history = (current: typeof request) => (
      <RedoProvider
        api={{ apiUrl: 'http://api.test', accessToken: 't' }}
        snapshot={redoSnapshot()}
        redoSteps={redoStepsFor(redoSnapshot())}
        requests={[current]}
        initialAsk={null}
        workItemNumber={null}
        onRedone={onRedone}
      >
        <RedoHistory requests={[current]} crId="cr-5" crNumber={5} />
      </RedoProvider>
    );
    const { rerender } = render(history(request));
    const details = disclosures()[0];
    if (details === undefined) throw new Error('Expected a redo');
    // No toggle event is delivered between this click and the live re-read.
    expect(fireEvent.click(summary(details))).toBe(false);
    expect(details.open).toBe(false);
    const conflicted = {
      ...request,
      outcome: 'update_conflicted' as const,
      conflict: ['src/a.ts'],
    };
    rerender(history(conflicted));
    expect(details.open).toBe(true);
    expect(within(details).getByText('src/a.ts')).toBeTruthy();
    expect(within(details).getByRole('link', { name: 'Resolve the conflicts' })).toBeTruthy();
    const redo = within(details).getByRole('button', { name: 'Redo…' });
    fireEvent(details, new Event('toggle'));
    expect(details.open).toBe(true);

    // Body actions must neither cancel the action nor store a fold choice.
    expect(fireEvent.click(redo)).toBe(true);
    await screen.findByTestId('redo-dialog');
    expect(details.open).toBe(true);
    rerender(history({ ...conflicted }));
    expect(details.open).toBe(true);
    rerender(history(redoRequest()));
    expect(details.open).toBe(false);
  });

  it('handles a click on the outcome text as a summary click and ignores body text', () => {
    render(<RedoHistory requests={[redoRequest({ outcome: null })]} crNumber={5} />);
    const details = disclosures()[0];
    if (details === undefined) throw new Error('Expected a redo');
    const outcome = within(summary(details)).getByText('waiting');
    expect(fireEvent.click(outcome)).toBe(false);
    expect(details.open).toBe(false);
    fireEvent.click(outcome);
    expect(details.open).toBe(true);
    expect(fireEvent.click(screen.getByText('Take refund amounts in minor units.'))).toBe(true);
    expect(details.open).toBe(true);
  });

  it('names a person through a model as the api words them', () => {
    render(
      <RedoHistory
        requests={[
          redoRequest({
            requestedBy: { kind: 'person_via_model', name: 'jana@ledgerly via chat' },
          }),
        ]}
        crNumber={5}
      />,
    );
    const [entry] = entries();
    expect(entry?.textContent).toContain('requested by jana@ledgerly via chat');
    expect(entry?.textContent).not.toContain('the jana@ledgerly');
  });

  it('an applied redo: who, which step, the instructions, the reset, what it cleared, main merged', () => {
    render(<RedoHistory requests={[redoRequest()]} crNumber={5} />);
    const [entry] = entries();
    const text = entry?.textContent ?? '';
    expect(text).toContain('Redo 1: Release Planner');
    expect(text).toContain('requested by jana@ledgerly');
    expect(text).toContain('Take refund amounts in minor units.');
    expect(text).toContain(
      'Reset the branch from 9c41e07 to 4b2d8e1, where Release Planner started; 2 commits kept under refs/rogo/redo/cr-5/1.',
    );
    expect(text).toContain(
      'Superseded phases 1 and 2; cancelled 1 ticket: Code review; cleared 1 verdict.',
    );
    expect(text).toContain('Updated from main: 4 commits merged cleanly; the base is now e2f81c4.');
    expect(text).toContain('Release Planner runs again.');
  });

  it('a restart that failed after its reset: started over on main’s head, its intake carried, no update from main said', () => {
    render(
      <RedoHistory
        requests={[
          redoRequest({
            outcome: 'failed',
            reason: 'origin moved',
            label: 'Design Triage',
            updateBase: false,
            resetTo: 'e2f81c4aa',
            baseAfter: 'e2f81c4aa',
            replaces: redoPreview({
              branch: { ...redoPreview().branch, startsOver: true, resetTo: 'e2f81c4aa' },
            }),
          }),
        ]}
        crNumber={5}
      />,
    );
    const text = entries()[0]?.textContent ?? '';
    expect(text).toContain(
      'Started the branch over from 9c41e07 on main’s head e2f81c4, its brief and intake documents carried onto it; 2 commits kept under refs/rogo/redo/cr-5/1.',
    );
    expect(text).not.toContain('Reset the branch');
    expect(text).not.toContain('pdated from main');
  });

  // conversation-windows Phase 7: an applied restart is where the page starts from. Without a run
  // tree (an api from before run history) every other request shows.
  it('a restart once applied leaves the page; a redo after it still shows', () => {
    const restart = redoRequest({
      number: 1,
      label: 'Design Triage',
      replaces: redoPreview({ branch: { ...redoPreview().branch, startsOver: true } }),
    });
    const { unmount } = render(<RedoHistory requests={[restart]} crNumber={5} />);
    expect(screen.queryByTestId('redo-history')).toBeNull();
    unmount();
    render(
      <RedoHistory
        requests={[restart, redoRequest({ number: 2, label: 'Developer' })]}
        crNumber={5}
      />,
    );
    expect(entries()).toHaveLength(1);
    expect(entries()[0]?.textContent ?? '').toContain('Developer');
  });

  // activity-data-model Phase 6: a restart keeps every earlier run and its redo requests; with the
  // snapshot's run tree the history shows only the current run's.
  it('two runs: only the current run’s requests show, never run 1’s nor the start-over', () => {
    const inRun1 = redoRequest({
      id: 'redo-1',
      number: 1,
      label: 'Release Planner',
      requestedAt: '2026-09-29T10:00:00Z',
      appliedAt: '2026-09-29T10:01:00Z',
    });
    const startOver = redoRequest({
      id: 'redo-2',
      number: 2,
      label: 'Design Triage',
      requestedAt: '2026-09-29T11:00:00Z',
      appliedAt: '2026-09-29T11:00:30Z',
      replaces: redoPreview({ branch: { ...redoPreview().branch, startsOver: true } }),
    });
    const inRun2 = redoRequest({
      id: 'redo-3',
      number: 3,
      label: 'Developer',
      requestedAt: '2026-09-29T12:00:00Z',
      appliedAt: '2026-09-29T12:01:00Z',
    });
    const waiting = redoRequest({
      id: 'redo-4',
      number: 4,
      label: 'Code Review',
      requestedAt: '2026-09-29T13:00:00Z',
      appliedAt: null,
      outcome: null,
    });
    const runTree = {
      currentRunId: 'run-2',
      runs: [
        run('run-1', 1, [], { endedAt: '2026-09-29T11:00:30Z', endReason: 'restarted' }),
        run('run-2', 2, [], {
          redoRequestId: 'redo-2',
          startedAt: '2026-09-29T11:00:30Z',
          current: true,
        }),
      ],
    };
    // Newest first, as the api lists them.
    const all = [waiting, inRun2, startOver, inRun1];
    const { unmount } = render(<RedoHistory requests={all} runTree={runTree} crNumber={5} />);
    const shown = entries().map((entry) => entry.textContent);
    expect(shown).toHaveLength(2);
    expect(shown[0]).toContain('Code Review');
    expect(shown[1]).toContain('Developer');
    expect(shown.join(' ')).not.toContain('Release Planner');
    unmount();
    // Without a tree: today's answer, every request but the applied start-over.
    render(<RedoHistory requests={all} crNumber={5} />);
    expect(entries()).toHaveLength(3);
  });

  it('newest first, with no instructions and no update said as such', () => {
    render(
      <RedoHistory
        requests={[
          redoRequest({
            id: 'redo-2',
            number: 2,
            label: 'The implementation',
            instructions: null,
            updateBase: false,
            baseAfter: null,
            outcome: null,
            appliedAt: null,
            headBefore: null,
            resetTo: null,
            requestedBy: { kind: 'system', name: 'Dispatcher' },
          }),
          redoRequest(),
        ]}
        crNumber={5}
      />,
    );
    const [newest, older] = entries();
    expect(newest?.textContent).toContain('Redo 2: The implementation');
    expect(newest?.textContent).toContain('requested by the Dispatcher');
    expect(newest?.textContent).toContain('No instructions.');
    expect(newest?.textContent).toContain(
      'Not updated from main: the base stays 4 commits behind.',
    );
    expect(newest?.textContent).toContain('Waiting for the run to reach its next wait');
    expect(older?.textContent).toContain('Redo 1: Release Planner');
  });

  it('a superseded and a failed request say so', () => {
    render(
      <RedoHistory
        requests={[
          redoRequest({ id: 'b', number: 2, outcome: 'failed', reason: 'the signal failed' }),
          redoRequest({ id: 'a', number: 1, outcome: 'superseded', appliedAt: null }),
        ]}
        crNumber={5}
      />,
    );
    const [failed, superseded] = entries();
    expect(failed?.textContent).toContain('Failed: the signal failed');
    expect(superseded?.textContent).toContain('Superseded by a later redo before it was applied.');
  });

  it('a conflict names its files and offers Redo… again, without the update', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(Response.json({ data: redoPreview() }))),
    );
    const conflicted = redoRequest({
      number: 2,
      phaseId: 'phase-2',
      label: 'Developer, phase 2',
      outcome: 'update_conflicted',
      conflict: ['src/payments/money.ts'],
      baseAfter: null,
      appliedAt: null,
      replaces: redoPreview({
        target: { scope: 'phase', stepIndex: 1, phaseId: 'phase-2', label: 'Phase 2: Developer' },
      }),
    });
    render(
      <RedoProvider
        api={{ apiUrl: 'http://api.test', accessToken: 't' }}
        snapshot={redoSnapshot()}
        redoSteps={redoStepsFor(redoSnapshot())}
        requests={[conflicted]}
        initialAsk={null}
        workItemNumber={null}
        onRedone={vi.fn()}
      >
        <RedoHistory requests={[conflicted]} crId="cr-5" crNumber={5} />
      </RedoProvider>,
    );
    const note = screen.getByRole('note');
    expect(note.textContent).toContain('Update from main conflicted in the files below.');
    expect(note.textContent).toContain('The branch stays at 4b2d8e1');
    expect(note.textContent).toContain('until the conflicts are decided and merged');
    expect(within(note).getByText('src/payments/money.ts')).toBeTruthy();
    expect(
      within(note).getByRole('link', { name: 'Resolve the conflicts' }).getAttribute('href'),
    ).toBe('/change-requests/cr-5/merge-conflict');

    fireEvent.click(within(note).getByRole('button', { name: 'Redo…' }));
    await screen.findByTestId('redo-dialog');
    expect(screen.getByLabelText<HTMLSelectElement>('Step').value).toBe('phase-2:developer');
    expect(screen.getByLabelText<HTMLTextAreaElement>('Instructions').value).toBe(
      'Take refund amounts in minor units.',
    );
    expect(screen.getByRole('checkbox', { name: 'Update from main first' })).toHaveProperty(
      'checked',
      false,
    );
  });

  it('without the change request, a conflict offers Redo… alone', () => {
    const conflicted = redoRequest({
      outcome: 'update_conflicted',
      conflict: ['src/a.ts'],
      baseAfter: null,
      appliedAt: null,
    });
    render(<RedoHistory requests={[conflicted]} crNumber={5} />);
    expect(screen.queryByTestId('redo-resolve-conflicts')).toBeNull();
  });

  it('a conflicted update merged by hand says so, and that it runs again', () => {
    render(
      <RedoHistory
        requests={[redoRequest({ conflict: ['src/payments/money.ts', 'README.md'] })]}
        crId="cr-5"
        crNumber={5}
      />,
    );
    const text = entries()[0]?.textContent ?? '';
    expect(text).toContain(
      'Updated from main: the conflicts in src/payments/money.ts and README.md were decided by hand and merged; the base is now e2f81c4.',
    );
    expect(text).toContain('Release Planner runs again.');
    expect(screen.queryByRole('note')).toBeNull();
  });

  it('marks the request just made on the page as arriving', () => {
    render(<RedoHistory requests={[redoRequest()]} crNumber={5} freshNumber={1} />);
    expect(entries()[0]?.innerHTML).toContain('animate-');
  });
});
