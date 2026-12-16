// @vitest-environment jsdom
// The shared open-a-file-diff hook every Phase 4/5 panel uses: it renders
// nothing until `open()` is called, prefers a diff the caller already had,
// and falls back to `loadDiff` when the changes map didn't carry one.

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FileChangeFacts } from '@/change-requests/lib/fileChanges';
import { Button } from '@/shared/components/ui/button';

import { useFileDialog } from './useFileDialog';

afterEach(cleanup);

function Harness({
  changes,
  loadDiff,
}: {
  readonly changes?: ReadonlyMap<string, FileChangeFacts>;
  readonly loadDiff?: (path: string) => Promise<{ diff: string; truncated: boolean }>;
}) {
  const { open, dialog } = useFileDialog(changes, loadDiff);
  return (
    <>
      <Button
        type="button"
        onClick={() => {
          open('a.ts');
        }}
      >
        open a.ts
      </Button>
      <Button
        type="button"
        onClick={() => {
          open('b.ts', 12);
        }}
      >
        open b.ts at line 12
      </Button>
      {dialog}
    </>
  );
}

describe('useFileDialog', () => {
  it('renders nothing until a file is opened', () => {
    const { container } = render(<Harness />);
    expect(container.querySelector('dialog')).toBeNull();
  });

  it('uses the diff already on the changes map, without calling loadDiff', async () => {
    const loadDiff = vi.fn();
    const changes = new Map<string, FileChangeFacts>([
      ['a.ts', { additions: 1, deletions: 0, diff: '@@ -1,0 +1,1 @@\n+line one' }],
    ]);
    render(<Harness changes={changes} loadDiff={loadDiff} />);
    screen.getByRole('button', { name: 'open a.ts' }).click();
    expect(await screen.findByText('+line one')).toBeTruthy();
    expect(loadDiff).not.toHaveBeenCalled();
  });

  it('fetches the diff via loadDiff when the map has none', async () => {
    const loadDiff = vi
      .fn()
      .mockResolvedValue({ diff: '@@ -1,0 +1,1 @@\n+fetched', truncated: false });
    render(<Harness loadDiff={loadDiff} />);
    screen.getByRole('button', { name: 'open a.ts' }).click();
    expect(await screen.findByText('+fetched')).toBeTruthy();
    expect(loadDiff).toHaveBeenCalledWith('a.ts');
  });

  // Close, then a different file at a line: the dialog shows that file's diff, not the one
  // before it, and scrolls to the line (jsdom lays nothing out: `scrollIntoView` is a spy, and
  // the row it was called on is its `this`).
  it('closes, and reopens on a different file at its line', async () => {
    const scrollIntoView = vi.fn<(arg?: boolean | ScrollIntoViewOptions) => void>();
    Element.prototype.scrollIntoView = scrollIntoView;
    const loadDiff = vi
      .fn()
      .mockResolvedValue({ diff: '@@ -1,0 +1,1 @@\n+from a', truncated: false });
    const changes = new Map<string, FileChangeFacts>([
      [
        'b.ts',
        { additions: 1, deletions: 0, diff: '@@ -10,2 +11,3 @@\n context\n+line twelve\n tail' },
      ],
    ]);
    const { container } = render(<Harness changes={changes} loadDiff={loadDiff} />);
    screen.getByRole('button', { name: 'open a.ts' }).click();
    expect(await screen.findByText('+from a')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(container.querySelector('dialog')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'open b.ts at line 12' }));
    expect(await screen.findByText('+line twelve')).toBeTruthy();
    expect(screen.queryByText('+from a')).toBeNull();
    expect(loadDiff).toHaveBeenCalledTimes(1);
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'center' });
    expect((scrollIntoView.mock.contexts.at(-1) as Element).textContent).toContain('+line twelve');
  });
});
