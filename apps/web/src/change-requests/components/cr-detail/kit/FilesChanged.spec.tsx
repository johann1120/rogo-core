// @vitest-environment jsdom

// FilesChanged: every code file a change request (or one phase) changed —
// totals, folder groups, one FileRow each. Pipeline records never appear, and
// "No files changed yet" is shown only when nothing is unknown.

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  FilesChanged,
  type FilesChangedRow,
  type FilesChangedState,
  folderOf,
  groupByFolder,
} from './FilesChanged';

afterEach(cleanup);

const READY: FilesChangedState = { kind: 'ready' };

const noop = (): void => {
  // not exercised in this case
};

function row(path: string, extra: Partial<FilesChangedRow> = {}): FilesChangedRow {
  return { path, phases: ['p1'], ...extra };
}

function groupHeadings(): string[] {
  return screen
    .getAllByTestId('files-group')
    .map((g) => g.querySelector('summary')?.textContent ?? '');
}

function filePaths(container: HTMLElement = document.body): string[] {
  return within(container)
    .queryAllByTestId('file-row')
    .map((b) => b.querySelector('.truncate')?.textContent ?? '');
}

describe('folderOf', () => {
  it('takes the first two segments under apps/ and packages/', () => {
    expect(folderOf('apps/web/src/a.ts')).toBe('apps/web');
    expect(folderOf('apps/web/b.ts')).toBe('apps/web');
    expect(folderOf('packages/api-schemas/x.ts')).toBe('packages/api-schemas');
  });

  it('puts a repository-root file in the root group, apart from a folder named root', () => {
    expect(folderOf('README.md')).toBe('');
    expect(folderOf('root/x.ts')).toBe('root');
    expect(groupByFolder([row('README.md'), row('root/x.ts')]).map((g) => g.folder)).toEqual([
      '',
      'root',
    ]);
  });

  it('takes the first segment in a non-Rogo layout', () => {
    expect(folderOf('src/lib/a.ts')).toBe('src');
    expect(folderOf('src/b.ts')).toBe('src');
  });

  it('keeps a file directly under apps/ in "apps"', () => {
    expect(folderOf('apps/README.md')).toBe('apps');
  });
});

describe('groupByFolder', () => {
  it('orders groups by path with root first, and files by path within a group', () => {
    const groups = groupByFolder([
      row('src/lib/a.ts'),
      row('packages/api-schemas/x.ts'),
      row('apps/web/src/a.ts'),
      row('README.md'),
      row('apps/web/b.ts'),
      row('src/b.ts'),
    ]);
    expect(groups.map((g) => g.folder)).toEqual(['', 'apps/web', 'packages/api-schemas', 'src']);
    expect(groups.map((g) => g.rows.map((r) => r.path))).toEqual([
      ['README.md'],
      ['apps/web/b.ts', 'apps/web/src/a.ts'],
      ['packages/api-schemas/x.ts'],
      ['src/b.ts', 'src/lib/a.ts'],
    ]);
  });

  it('returns no groups for no rows', () => {
    expect(groupByFolder([])).toEqual([]);
  });
});

describe('FilesChanged', () => {
  describe('grouping', () => {
    it('renders the folder groups in path order, root first, with counts', () => {
      render(
        <FilesChanged
          rows={[
            row('packages/api-schemas/x.ts'),
            row('apps/web/src/a.ts'),
            row('README.md'),
            row('apps/web/b.ts'),
          ]}
          state={READY}
          onOpen={noop}
        />,
      );
      expect(groupHeadings()).toEqual(['root (1)', 'apps/web (2)', 'packages/api-schemas (1)']);
      expect(filePaths()).toEqual([
        'README.md',
        'apps/web/b.ts',
        'apps/web/src/a.ts',
        'packages/api-schemas/x.ts',
      ]);
    });

    it('groups a non-Rogo layout under its first segment', () => {
      render(
        <FilesChanged rows={[row('src/lib/a.ts'), row('src/b.ts')]} state={READY} onOpen={noop} />,
      );
      expect(groupHeadings()).toEqual(['src (2)']);
      const [group] = screen.getAllByTestId('files-group');
      expect(filePaths(group)).toEqual(['src/b.ts', 'src/lib/a.ts']);
    });

    it('opens every group by default, and a click on the summary folds it', async () => {
      render(
        <FilesChanged rows={[row('README.md'), row('src/b.ts')]} state={READY} onOpen={noop} />,
      );
      const isOpen = (folder: string): boolean =>
        screen.getByText(folder).closest('details')?.hasAttribute('open') ?? false;
      expect(isOpen('root (1)')).toBe(true);
      expect(isOpen('src (1)')).toBe(true);

      fireEvent.click(screen.getByText('src (1)'));
      await waitFor(() => {
        expect(isOpen('src (1)')).toBe(false);
      });
      expect(isOpen('root (1)')).toBe(true);
    });
  });

  describe('totals', () => {
    it('shows the file count and the summed +/− lines', () => {
      render(
        <FilesChanged
          rows={[
            row('src/a.ts', { additions: 5, deletions: 2 }),
            row('src/b.ts', { additions: 3 }),
            row('src/c.ts'),
          ]}
          state={READY}
          onOpen={noop}
        />,
      );
      const numbers = screen.getByTestId('numbers');
      expect(numbers.textContent).toContain('3files');
      expect(within(numbers).getByText('+8').className).toContain('text-success');
      expect(within(numbers).getByText('−2').className).toContain('text-destructive');
      expect(within(numbers).getByText('lines')).toBeTruthy();
    });

    it('says "file" for one file', () => {
      render(<FilesChanged rows={[row('src/a.ts')]} state={READY} onOpen={noop} />);
      expect(within(screen.getByTestId('numbers')).getByText('file')).toBeTruthy();
    });

    it('has no lines cell when no row has counts', () => {
      render(
        <FilesChanged rows={[row('src/a.ts'), row('src/b.ts')]} state={READY} onOpen={noop} />,
      );
      const numbers = screen.getByTestId('numbers');
      expect(numbers.textContent).toContain('2files');
      expect(within(numbers).queryByText('lines')).toBeNull();
    });

    it('hides the totals line when totals={false}', () => {
      render(
        <FilesChanged
          rows={[row('src/a.ts', { additions: 1, deletions: 1 })]}
          state={READY}
          onOpen={noop}
          totals={false}
        />,
      );
      expect(screen.queryByTestId('numbers')).toBeNull();
      expect(filePaths()).toEqual(['src/a.ts']);
    });
  });

  describe('pipeline records', () => {
    it('neither renders nor counts _rogo/ and _adf/ rows', () => {
      render(
        <FilesChanged
          rows={[
            row('_rogo/plan.md', { additions: 100, deletions: 10 }),
            row('_adf/run/record.json', { additions: 50 }),
            row('src/a.ts', { additions: 2, deletions: 1 }),
          ]}
          state={READY}
          onOpen={noop}
        />,
      );
      expect(filePaths()).toEqual(['src/a.ts']);
      expect(groupHeadings()).toEqual(['src (1)']);
      const numbers = screen.getByTestId('numbers');
      expect(numbers.textContent).toContain('1file');
      expect(within(numbers).getByText('+2')).toBeTruthy();
      expect(within(numbers).getByText('−1')).toBeTruthy();
      expect(screen.queryByText(/_rogo/)).toBeNull();
      expect(screen.queryByText(/_adf/)).toBeNull();
    });

    it('shows "No files changed yet" when only pipeline records changed', () => {
      render(<FilesChanged rows={[row('_rogo/plan.md')]} state={READY} onOpen={noop} />);
      expect(screen.getByTestId('files-empty').textContent).toBe('No files changed yet');
      expect(screen.queryByTestId('numbers')).toBeNull();
    });
  });

  describe('states', () => {
    it('loading: shows the loading line and the rows already known', () => {
      render(<FilesChanged rows={[row('src/a.ts')]} state={{ kind: 'loading' }} onOpen={noop} />);
      expect(screen.getByTestId('files-loading').textContent).toBe('Loading the changed files…');
      expect(filePaths()).toEqual(['src/a.ts']);
      expect(screen.queryByTestId('files-empty')).toBeNull();
    });

    it('loading with no rows: not "No files changed yet"', () => {
      render(<FilesChanged rows={[]} state={{ kind: 'loading' }} onOpen={noop} />);
      expect(screen.getByTestId('files-loading')).toBeTruthy();
      expect(screen.queryByText('No files changed yet')).toBeNull();
    });

    it('error: shows the error message and no file rows', () => {
      render(
        <FilesChanged
          rows={[row('src/a.ts')]}
          state={{ kind: 'error', message: 'phase p2 diff: 500' }}
          onOpen={noop}
        />,
      );
      const error = screen.getByTestId('load-error');
      expect(error.textContent).toContain('phase p2 diff: 500');
      expect(screen.queryAllByTestId('file-row')).toHaveLength(0);
      expect(screen.queryByTestId('files-changed')).toBeNull();
      expect(screen.queryByText('No files changed yet')).toBeNull();
    });

    it('not captured: names the phases, and is not "No files changed yet"', () => {
      render(
        <FilesChanged rows={[]} state={READY} notCaptured={['Phase 1', 'Phase 3']} onOpen={noop} />,
      );
      expect(screen.getByTestId('files-not-captured').textContent).toBe(
        'Phase 1, Phase 3: changes not captured',
      );
      expect(screen.queryByText('No files changed yet')).toBeNull();
      expect(screen.queryByTestId('files-empty')).toBeNull();
    });

    it('not captured beside captured rows: both shown', () => {
      render(
        <FilesChanged
          rows={[row('src/a.ts')]}
          state={READY}
          notCaptured={['Phase 2']}
          onOpen={noop}
        />,
      );
      expect(screen.getByTestId('files-not-captured').textContent).toBe(
        'Phase 2: changes not captured',
      );
      expect(filePaths()).toEqual(['src/a.ts']);
    });

    it('empty: ready, no rows, nothing uncaptured → "No files changed yet"', () => {
      render(<FilesChanged rows={[]} state={READY} onOpen={noop} />);
      expect(screen.getByTestId('files-empty').textContent).toBe('No files changed yet');
      expect(screen.queryByTestId('numbers')).toBeNull();
      expect(screen.queryAllByTestId('files-group')).toHaveLength(0);
      expect(screen.queryByTestId('files-loading')).toBeNull();
    });
  });

  describe('opening a file', () => {
    it('calls onOpen with the path and the last phase that touched it', () => {
      const onOpen = vi.fn();
      render(
        <FilesChanged
          rows={[row('src/a.ts', { phases: ['p1', 'p2'] })]}
          state={READY}
          onOpen={onOpen}
        />,
      );
      fireEvent.click(screen.getByTestId('file-row'));
      expect(onOpen).toHaveBeenCalledTimes(1);
      expect(onOpen).toHaveBeenCalledWith('src/a.ts', 'p2');
    });

    it('calls onOpen with undefined when no phase is known', () => {
      const onOpen = vi.fn();
      render(
        <FilesChanged rows={[row('src/a.ts', { phases: [] })]} state={READY} onOpen={onOpen} />,
      );
      fireEvent.click(screen.getByTestId('file-row'));
      expect(onOpen).toHaveBeenCalledWith('src/a.ts', undefined);
    });
  });

  describe('renderExtra', () => {
    it('renders the extra content under its own row', () => {
      render(
        <FilesChanged
          rows={[row('src/a.ts'), row('src/b.ts')]}
          state={READY}
          onOpen={noop}
          renderExtra={(path) => <p data-testid="extra">{`summary of ${path}`}</p>}
        />,
      );
      const extras = screen.getAllByTestId('extra');
      expect(extras.map((e) => e.textContent)).toEqual([
        'summary of src/a.ts',
        'summary of src/b.ts',
      ]);
      const rows = screen.getAllByTestId('file-row');
      for (const [i, rowButton] of rows.entries()) {
        const extra = extras.at(i);
        expect(extra?.parentElement).toBe(rowButton.parentElement);
        expect(rowButton.nextElementSibling).toBe(extra);
      }
    });
  });
});
