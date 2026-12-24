// @vitest-environment jsdom
// `developer@1` — what the developer actually did to the worktree. The
// verdict sentence classifies the change before the reader looks at a row;
// `Numbers` carries the counts; each file is a real button.

import { submitFileChangesSchema } from '@rogo/api-schemas';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ActivityRecordRow } from '@/change-requests/lib/snapshotTypes';
import { deriveStepState } from '@/change-requests/lib/stepState';

import { expectFolded } from '../../../../shared/lib/__fixtures__/brief';
import { record } from '../../../../shared/lib/__fixtures__/snapshot';

import { DeveloperPanel } from './DeveloperPanel';

const BASE_PAYLOAD = submitFileChangesSchema.parse({
  summary: ['Added the billing export endpoint and its test.'],
  fileChanges: [
    {
      filePath: 'apps/api/src/features/billing/export.ts',
      operation: 'create',
      isTest: false,
      summary: ['New export handler.'],
    },
    {
      filePath: 'apps/api/src/features/billing/export.spec.ts',
      operation: 'create',
      isTest: true,
      summary: ['Covers the happy path and the empty-ledger case.'],
    },
    {
      filePath: '_rogo/change-requests/CR-1/steps/s/output.md',
      operation: 'create',
      isTest: false,
      summary: ['trace'],
    },
  ],
});

function panel(
  over: {
    readonly payload?: unknown;
    readonly touchedAreas?: string[];
    readonly changes?: ReadonlyMap<string, { op?: string; additions: number; deletions: number }>;
  } = {},
) {
  const outputData: Record<string, unknown> = {
    payload: over.payload ?? BASE_PAYLOAD,
    touchedAreas: over.touchedAreas ?? ['billing'],
  };
  return (
    <DeveloperPanel
      record={record({ activityType: 'developer', outputData })}
      changes={over.changes}
    />
  );
}

afterEach(cleanup);

describe('DeveloperPanel', () => {
  // in-session-doer-validation 11.4: the run's checks before it delivered, beside its ledger.
  it('shows the checks before it delivered, and no such section for a run with none', () => {
    render(
      <DeveloperPanel
        record={record({
          activityType: 'developer',
          outputData: { payload: BASE_PAYLOAD },
          submitRejections: [{ kind: 'gate', issues: [], codes: ['file_changes_missing'] }],
        })}
      />,
    );
    expect(screen.getByTestId('validation-timeline').textContent).toContain('Submit 1 refused');
    cleanup();
    render(panel());
    expect(screen.queryByTestId('validation-timeline')).toBeNull();
  });

  it('states the verdict, then the numbers', () => {
    render(panel());
    const root = screen.getByTestId('developer-panel');
    expect(root.textContent).toContain('Changed 3 files');
    expect(root.textContent).toContain('1 of them');
    expect(screen.getByTestId('numbers').textContent).toContain('3');
    expect(screen.getByTestId('numbers').textContent).toContain('files');
    expect(screen.getByTestId('numbers').textContent).toContain('1');
    expect(screen.getByTestId('numbers').textContent).toContain('test file');
  });

  it('lists only the code files, each a real button, and folds pipeline records', () => {
    render(panel());
    const files = screen.getByTestId('developer-files');
    expect(screen.getByRole('button', { name: /export\.ts/ })).toBeTruthy();
    expect(files.textContent).toContain('New export handler.');
    expect(screen.getByText('1 pipeline records')).toBeTruthy();
    expect(files.textContent).not.toContain('output.md');
  });

  it('opens the file dialog on click', () => {
    render(panel());
    fireEvent.click(screen.getByRole('button', { name: /export\.spec\.ts/ }));
    expect(screen.getByText('No changes captured for this file.')).toBeTruthy();
  });

  it('merges +N −M in from the changes map', () => {
    const changes = new Map([
      ['apps/api/src/features/billing/export.ts', { additions: 12, deletions: 1 }],
    ]);
    render(panel({ changes }));
    expect(screen.getByTestId('numbers').textContent).toContain('+12');
    expect(screen.getByTestId('numbers').textContent).toContain('−1');
  });

  it('warns when no file is a test, instead of a silent zero', () => {
    const payload = submitFileChangesSchema.parse({
      summary: ['x'],
      fileChanges: [{ filePath: 'a.ts', operation: 'create', isTest: false, summary: ['a'] }],
    });
    render(panel({ payload }));
    const verdict = screen.getByTestId('verdict');
    expect(verdict.textContent).toContain('wrote no tests');
    expect(verdict.querySelector('span')?.className).toContain('text-warning');
  });

  it('says the diff is not captured instead of a fabricated +0 −0', () => {
    render(panel());
    const text = screen.getByTestId('numbers').textContent;
    expect(text).toContain('not captured');
    expect(text).not.toContain('+0');
  });

  // `changes` present but holding no row for any code file reads the same as
  // absent: the "diff / not captured" cell, and no +0 −0 anywhere — neither
  // in the numbers nor on a file row.
  it('says the diff is not captured when the changes map is empty', () => {
    render(panel({ changes: new Map() }));
    const numbers = screen.getByTestId('numbers');
    expect(numbers.textContent).toContain('diff');
    expect(numbers.textContent).toContain('not captured');
    expect(numbers.textContent).not.toContain('lines');
    const rows = screen.getAllByTestId('file-row');
    expect(rows).toHaveLength(2);
    for (const el of [numbers, ...rows]) {
      expect(el.textContent).not.toContain('+0');
      expect(el.textContent).not.toContain('−0');
    }
  });

  it('keeps every _rogo/ path out of the file rows, counted in the pipeline fold', () => {
    const payload = submitFileChangesSchema.parse({
      summary: ['x'],
      fileChanges: [
        { filePath: 'src/a.ts', operation: 'modify', isTest: false, summary: ['a'] },
        {
          filePath: '_rogo/change-requests/CR-1/steps/s/output.md',
          operation: 'create',
          isTest: false,
          summary: ['trace'],
        },
        {
          filePath: '_rogo/change-requests/CR-1/steps/s/result.json',
          operation: 'create',
          isTest: false,
          summary: ['result'],
        },
      ],
    });
    render(panel({ payload }));
    expect(screen.getByText('2 pipeline records')).toBeTruthy();
    const rows = screen.getAllByTestId('file-row');
    expect(rows).toHaveLength(1);
    expect(rows[0]?.textContent).toContain('src/a.ts');
    for (const row of rows) expect(row.textContent).not.toContain('_rogo/');
    // The verdict still counts them: "Changed 3 files".
    expect(screen.getByTestId('verdict').textContent).toContain('Changed 3 files');
  });

  it('shows real +N −M once at least one code file has captured facts', () => {
    const changes = new Map([
      ['apps/api/src/features/billing/export.ts', { additions: 12, deletions: 1 }],
    ]);
    render(panel({ changes }));
    expect(screen.getByTestId('numbers').textContent).not.toContain('not captured');
  });

  it('shows the touched areas as a numbers cell', () => {
    render(panel({ touchedAreas: ['billing', 'unclaimed'] }));
    expect(screen.getByTestId('numbers').textContent).toContain('billing, unclaimed');
  });

  it('shows the summary as an agent note, one fact as a line', () => {
    render(panel());
    const note = screen.getByTestId('agent-note');
    expect(note.textContent).toContain("Agent's note");
    expect(note.textContent).toContain('Added the billing export endpoint and its test.');
    expect(note.querySelector('li')).toBeNull();
  });

  it('draws two or more summary facts as the summary with the rest folded, on the note and on a file', () => {
    const payload = {
      summary: ['Adds the export endpoint.', 'Streams rows instead of buffering them.'],
      fileChanges: [
        {
          filePath: 'a.ts',
          operation: 'create',
          isTest: false,
          summary: ['New handler.', 'Registers the route.'],
        },
      ],
    };
    render(panel({ payload }));
    expectFolded(
      'Adds the export endpoint.',
      ['Streams rows instead of buffering them.'],
      screen.getByTestId('agent-note'),
    );
    const file = expectFolded(
      'New handler.',
      ['Registers the route.'],
      screen.getByTestId('developer-files'),
    );
    expect(file.className).toContain('text-muted-foreground');
  });

  // A record written before the summaries became lists holds strings. Read
  // through the stored schema, each is one fact — never a blank card.
  it('renders a record stored with string summaries', () => {
    const payload = {
      summary: 'Added the billing export endpoint.',
      fileChanges: [
        { filePath: 'a.ts', operation: 'create', isTest: false, summary: 'New handler.' },
      ],
    };
    render(panel({ payload }));
    expect(screen.getByTestId('agent-note').textContent).toContain(
      'Added the billing export endpoint.',
    );
    expect(screen.getByTestId('developer-files').textContent).toContain('New handler.');
  });

  it('renders nothing for a record with no output', () => {
    const { container } = render(<DeveloperPanel record={record({ outputData: {} })} />);
    expect(container.textContent).toBe('');
  });

  it('renders nothing for a null record', () => {
    const { container } = render(<DeveloperPanel record={null} />);
    expect(container.textContent).toBe('');
  });

  it('renders nothing for a payload that fails schema validation', () => {
    const { container } = render(
      <DeveloperPanel
        record={record({ outputData: { payload: { summary: 'x', fileChanges: 'none' } } })}
      />,
    );
    expect(container.textContent).toBe('');
  });
});

// Phase 4 (cr-panel-tabs-files-changed-and-design): once the step is done,
// the files read through `FilesChanged` — the payload still the source, the
// phase's `/changes` rows joined in by path. `stepDone` is derived here the
// way `ActivityDetailPanel` derives it (`deriveStepState`, no open ticket).
const DONE_PAYLOAD = submitFileChangesSchema.parse({
  summary: ['Added the billing export.'],
  fileChanges: [
    {
      filePath: 'apps/api/src/billing/export.ts',
      operation: 'create',
      isTest: false,
      summary: ['New export handler.'],
    },
    {
      filePath: 'apps/api/src/billing/export.spec.ts',
      operation: 'create',
      isTest: true,
      summary: ['Covers the empty ledger.'],
    },
    {
      filePath: 'packages/api-schemas/src/billing.ts',
      operation: 'modify',
      isTest: false,
      summary: ['Export schema.'],
    },
    {
      filePath: '_rogo/change-requests/CR-1/steps/s/output.md',
      operation: 'create',
      isTest: false,
      summary: ['trace'],
    },
  ],
});

function finishedPanel(
  over: {
    readonly record?: Partial<ActivityRecordRow>;
    readonly changes?: ReadonlyMap<string, { op?: string; additions: number; deletions: number }>;
    readonly loadDiff?: (path: string) => Promise<{ diff: string; truncated: boolean }>;
    readonly pastCycle?: boolean;
  } = {},
) {
  const rec = record({
    activityType: 'developer',
    phaseId: 'phase-1',
    outputData: { payload: DONE_PAYLOAD, touchedAreas: ['billing'] },
    ...over.record,
  });
  return (
    <DeveloperPanel
      record={rec}
      changes={over.changes}
      loadDiff={over.loadDiff}
      stepDone={deriveStepState(rec, false).kind === 'done'}
      pastCycle={over.pastCycle}
    />
  );
}

function groupHeadings(): string[] {
  return screen
    .getAllByTestId('files-group')
    .map((g) => g.querySelector('summary')?.textContent ?? '');
}

function rowFor(path: string): HTMLElement {
  const row = screen
    .getAllByTestId('file-row')
    .find((r) => r.textContent.includes(path) && !r.textContent.includes(`${path}.`));
  if (row === undefined) throw new Error(`no file row for ${path}`);
  return row;
}

describe('DeveloperPanel — a finished step through FilesChanged', () => {
  it('renders the done step through FilesChanged: folders, summaries, test count, pipeline fold', () => {
    const loadDiff = vi.fn(() => Promise.resolve({ diff: '', truncated: false }));
    const changes = new Map([
      ['apps/api/src/billing/export.ts', { op: 'A', additions: 40, deletions: 0 }],
      ['packages/api-schemas/src/billing.ts', { op: 'M', additions: 3, deletions: 1 }],
    ]);
    render(finishedPanel({ changes, loadDiff }));

    const files = screen.getByTestId('developer-files');
    expect(within(files).getByTestId('files-changed')).toBeTruthy();
    expect(groupHeadings()).toEqual(['apps/api (2)', 'packages/api-schemas (1)']);
    // Each file's summary sits under its own row.
    expect(rowFor('apps/api/src/billing/export.ts').parentElement?.textContent).toContain(
      'New export handler.',
    );
    expect(rowFor('apps/api/src/billing/export.spec.ts').parentElement?.textContent).toContain(
      'Covers the empty ledger.',
    );
    // Git's op and counts where it has them, nothing fabricated where it has none.
    expect(rowFor('packages/api-schemas/src/billing.ts').textContent).toContain('+3');
    expect(rowFor('apps/api/src/billing/export.spec.ts').textContent).not.toContain('+0');
    // The panel's own numbers line: one, with the test count; FilesChanged's totals are off.
    expect(screen.getAllByTestId('numbers')).toHaveLength(1);
    expect(screen.getByTestId('numbers').textContent).toContain('test file');
    expect(screen.getByTestId('numbers').textContent).toContain('+43');
    // Pipeline records stay out of the list, folded beside it.
    expect(files.textContent).not.toContain('_rogo/');
    expect(screen.getByText('1 pipeline records')).toBeTruthy();
    expect(screen.getByTestId('verdict').textContent).toContain('Changed 4 files');
    expect(screen.getByTestId('agent-note').textContent).toContain('Added the billing export.');
    // A row opens the existing diff popup for that file.
    fireEvent.click(screen.getByRole('button', { name: /export\.spec\.ts/ }));
    expect(loadDiff).toHaveBeenCalledWith('apps/api/src/billing/export.spec.ts');
    expect(screen.getByText('No changes captured for this file.')).toBeTruthy();
  });

  it('says the diff is not captured, never +0 −0, when the done step has no git rows', () => {
    render(finishedPanel({ changes: new Map() }));
    expect(screen.getByTestId('files-changed')).toBeTruthy();
    const numbers = screen.getByTestId('numbers');
    expect(numbers.textContent).toContain('not captured');
    for (const el of [numbers, ...screen.getAllByTestId('file-row')]) {
      expect(el.textContent).not.toContain('+0');
      expect(el.textContent).not.toContain('−0');
    }
  });

  it('treats a legacy completed record as done', () => {
    render(finishedPanel({ record: { status: 'completed' } }));
    expect(screen.getByTestId('files-changed')).toBeTruthy();
    expect(groupHeadings()).toEqual(['apps/api (2)', 'packages/api-schemas (1)']);
  });

  it('keeps the payload list for a delivered-invalid step', () => {
    render(
      finishedPanel({
        record: {
          outputData: {
            payload: DONE_PAYLOAD,
            touchedAreas: ['billing'],
            deliverable: { state: 'invalid', reasons: ['missing test'] },
          },
        },
      }),
    );
    expect(screen.queryByTestId('files-changed')).toBeNull();
    expect(screen.queryByTestId('files-group')).toBeNull();
    expect(screen.getAllByTestId('file-row')).toHaveLength(3);
    expect(screen.getByTestId('developer-files').textContent).toContain('New export handler.');
  });

  it('keeps the payload list while the step is still running', () => {
    render(finishedPanel({ record: { status: 'running', completedAt: null } }));
    expect(screen.queryByTestId('files-changed')).toBeNull();
    expect(screen.getAllByTestId('file-row')).toHaveLength(3);
  });

  it('keeps the payload list for a past redo cycle, even one that finished', () => {
    render(finishedPanel({ pastCycle: true }));
    expect(screen.queryByTestId('files-changed')).toBeNull();
    // The agent's order, not the folder order.
    expect(
      screen.getAllByTestId('file-row').map((r) => r.querySelector('.truncate')?.textContent),
    ).toEqual([
      'apps/api/src/billing/export.ts',
      'apps/api/src/billing/export.spec.ts',
      'packages/api-schemas/src/billing.ts',
    ]);
    expect(screen.getByText('1 pipeline records')).toBeTruthy();
  });
});
