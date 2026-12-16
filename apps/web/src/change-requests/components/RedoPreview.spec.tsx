// @vitest-environment jsdom
// What a redo replaces (_plans/initiatives-and-epics/detailed-design-stage4.md, 9a): each section
// folded but for its count — the steps that run again, the documents rewritten, the verdicts and
// tickets cleared, the phases superseded, the branch and what was spent — and the branch's
// section says where it returns, what it drops and whether main merges cleanly; for a redo from the
// first step, that it starts over on the latest main (_plans/conversation-windows-and-detail-level.md
// 6.4).

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { LEGACY_USAGE_TOOLTIP } from '@/shared/lib/formatUsage';

import { redoPreview } from './__fixtures__/redo';
import { RedoPreview } from './RedoPreview';

afterEach(cleanup);

function section(title: string): HTMLElement {
  const summary = screen.getByText(title).closest('summary, div');
  if (summary === null) throw new Error(`no section ${title}`);
  return summary as HTMLElement;
}

// A restart: the branch starts over on main's head, and nothing is merged.
function startOver(): ReturnType<typeof redoPreview> {
  return redoPreview({
    target: { scope: 'cr', stepIndex: 1, phaseId: null, label: 'Design Triage' },
    branch: {
      ...redoPreview().branch,
      startsOver: true,
      resetTo: 'e2f81c4aa',
      base: { branch: 'main', sha: 'e2f81c4aa', ahead: 4, clean: true, conflicts: [] },
    },
  });
}

describe('RedoPreview', () => {
  it('folds every section to its count', () => {
    render(<RedoPreview preview={redoPreview()} updateBase={false} keptRef={null} />);
    expect(within(section('Runs again')).getByText('3 steps')).toBeTruthy();
    expect(within(section('Documents rewritten')).getByText('2')).toBeTruthy();
    expect(
      within(section('Verdicts cleared, tickets cancelled')).getByText('1 verdict, 1 ticket'),
    ).toBeTruthy();
    expect(within(section('Phases superseded')).getByText('2 phases, 3 files')).toBeTruthy();
    expect(
      within(section('The branch')).getByText('returns to 4b2d8e1, drops 2 commits'),
    ).toBeTruthy();
    expect(
      within(section('Spent on what it replaces')).getByText('$1.25 · 44.2k tokens (3.2k out)'),
    ).toBeTruthy();
    for (const details of document.querySelectorAll('details')) {
      expect(details.open).toBe(false);
    }
  });

  it('opens a section to its rows', () => {
    render(<RedoPreview preview={redoPreview()} updateBase={false} keptRef={null} />);
    const documents = screen.getByText('Documents rewritten').closest('details');
    if (documents === null) throw new Error('no documents section');
    fireEvent.click(within(documents).getByText('Documents rewritten'));
    documents.open = true;
    expect(within(documents).getByText('release-plan.md')).toBeTruthy();
    expect(
      within(documents).getByText('Their earlier versions stay in git, under the kept head.'),
    ).toBeTruthy();
  });

  it('the branch: where it returns, the commits dropped under the kept ref, and main', () => {
    render(<RedoPreview preview={redoPreview()} updateBase keptRef="refs/rogo/redo/cr-5/2" />);
    const branch = screen.getByText('The branch').closest('details');
    if (branch === null) throw new Error('no branch section');
    expect(
      within(branch).getByText('returns to 4b2d8e1, drops 2 commits, then merges main'),
    ).toBeTruthy();
    expect(branch.textContent).toContain('kept under refs/rogo/redo/cr-5/2');
    expect(branch.textContent).toContain('Code review, phase 2: instructions.md');
    expect(branch.textContent).toContain(
      'main is 4 commits ahead of its base: they merge cleanly.',
    );
  });

  // CR-21 (_plans/next-actions.md 4.7): a merge the redo drops settled the conflicts on the branch.
  it('says the branch as it is merges cleanly when only the redo meets the conflicts', () => {
    const base = {
      branch: 'main',
      sha: 'e2',
      ahead: 4,
      clean: false,
      conflicts: ['src/picker.ts'],
      headClean: true,
    };
    const preview = redoPreview({ branch: { ...redoPreview().branch, base } });
    render(<RedoPreview preview={preview} updateBase keptRef={null} />);
    expect(screen.getByText('The branch').closest('details')?.textContent).toContain(
      'the branch as it is merges cleanly, but from where the redo starts they conflict in src/picker.ts',
    );
  });

  it('a conflict with main marks the branch when the person updates from main', () => {
    const base = { branch: 'main', sha: 'e2', ahead: 4, clean: false, conflicts: ['src/money.ts'] };
    const preview = redoPreview({ branch: { ...redoPreview().branch, base } });
    const { rerender } = render(<RedoPreview preview={preview} updateBase keptRef={null} />);
    const count = screen.getByText(/^returns to 4b2d8e1/);
    expect(count.className).toContain('text-destructive');
    expect(screen.getByText('The branch').closest('details')?.textContent).toContain(
      'they conflict in src/money.ts',
    );
    rerender(<RedoPreview preview={preview} updateBase={false} keptRef={null} />);
    expect(screen.getByText(/^returns to 4b2d8e1/).className).not.toContain('text-destructive');
  });

  it('says the branch is not reset when its steps predate the recorded heads', () => {
    const preview = redoPreview({
      branch: {
        ...redoPreview().branch,
        resetTo: null,
        notReset: 'no_head_at_start',
        dropped: { count: 0, commits: [] },
      },
    });
    render(<RedoPreview preview={preview} updateBase={false} keptRef={null} />);
    const branch = screen.getByText('The branch').closest('details');
    expect(within(branch as HTMLElement).getByText('not reset')).toBeTruthy();
    expect(branch?.textContent).toContain('the step runs on top of it, as before');
  });

  it('from the first step: starts over on the latest main, its intake carried, nothing merged', () => {
    render(<RedoPreview preview={startOver()} updateBase keptRef="refs/rogo/redo/cr-5/2" />);
    const branch = screen.getByText('The branch').closest('details');
    if (branch === null) throw new Error('no branch section');
    expect(
      within(branch).getByText('starts over on main at e2f81c4, drops 2 commits'),
    ).toBeTruthy();
    expect(branch.textContent).toContain('Starts over at, the latest main’s head');
    expect(branch.textContent).toContain('kept under refs/rogo/redo/cr-5/2');
    expect(branch.textContent).toContain(
      'main is 4 commits ahead of where its run started: the new run starts on them, its brief and intake documents carried over.',
    );
    expect(branch.textContent).not.toContain('merges');
    expect(branch.textContent).not.toContain('Returns to');
  });

  it('from the first step with no main on origin: not reset, and says the redo stops', () => {
    const preview = startOver();
    render(
      <RedoPreview
        preview={{
          ...preview,
          branch: {
            ...preview.branch,
            resetTo: null,
            notReset: 'no_base',
            dropped: { count: 0, commits: [] },
            base: { branch: 'main', sha: null, ahead: 0, clean: null, conflicts: [] },
          },
        }}
        updateBase={false}
        keptRef={null}
      />,
    );
    const branch = screen.getByText('The branch').closest('details');
    expect(within(branch as HTMLElement).getByText('not reset')).toBeTruthy();
    expect(branch?.textContent).toContain('Origin has no main to start over on');
  });

  it('says what is not there: no documents, a phase’s own redo, nothing priced', () => {
    const preview = redoPreview({
      target: { scope: 'phase', stepIndex: 1, phaseId: 'p2', label: 'Phase 2: Developer' },
      documents: [],
      verdicts: [],
      phases: [],
      spentUsd: null,
      usage: {
        chargedUsd: 0,
        estimatedUsd: 0,
        records: 1,
        unpricedRecords: 1,
        lowerBound: { usd: 0, estimatedUsd: 0 },
        running: false,
        tokens: { in: 1000, cached: null, out: 100 },
        unknownCachedSessions: 1,
      },
    });
    render(<RedoPreview preview={preview} updateBase={false} keptRef={null} />);
    expect(within(section('Documents rewritten')).getByText('none')).toBeTruthy();
    expect(
      within(section('Verdicts cleared, tickets cancelled')).getByText('no verdict, 1 ticket'),
    ).toBeTruthy();
    expect(within(section('Phases superseded')).getByText('none')).toBeTruthy();
    expect(screen.getByText('A phase’s own redo supersedes nothing.')).toBeTruthy();
    expect(
      within(section('Spent on what it replaces')).getByText('not priced · 1.1k tokens (100 out)'),
    ).toBeTruthy();
  });

  it('marks a spend on a plan ~ and says the split in its tooltip', () => {
    const preview = redoPreview({
      usage: {
        chargedUsd: 0,
        estimatedUsd: 1.25,
        records: 2,
        unpricedRecords: 0,
        lowerBound: null,
        running: false,
        tokens: { in: 41_000, cached: 30_000, out: 3200 },
        unknownCachedSessions: 0,
      },
    });
    render(<RedoPreview preview={preview} updateBase={false} keptRef={null} />);
    const spent = screen.getByTestId('redo-spent');
    expect(spent.textContent).toBe('~$1.25 · 44.2k tokens (3.2k out)');
    expect(spent.getAttribute('title')).toContain('estimated ~$1.25 (API-equivalent, list price)');
  });

  it('a request filed before usage was carried reads tokens not recorded, no ~', () => {
    // The fixture carries usage; a request filed before it had none.
    const { usage, ...legacy } = redoPreview();
    expect(usage).toBeDefined();
    render(<RedoPreview preview={legacy} updateBase={false} keptRef={null} />);
    const spent = screen.getByTestId('redo-spent');
    expect(spent.textContent).toBe('$1.25 · tokens not recorded');
    expect(spent.getAttribute('title')).toBe(LEGACY_USAGE_TOOLTIP);
  });
});
