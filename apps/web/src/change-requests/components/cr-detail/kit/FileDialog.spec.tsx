// @vitest-environment jsdom

// FileDialog's two content modes (diff / plain content) are mutually
// exclusive — a caller passes exactly one. The diff-mode fixture below is a
// realistic `git diff` output, preamble included, so the "the preamble never
// renders" assertion actually exercises the discard-before-first-@@ rule
// rather than a fixture that never had a preamble to drop.

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { FileDialog } from './FileDialog';

afterEach(cleanup);

const noop = (): void => {
  // not exercised in this case
};

const SAMPLE_DIFF = [
  'diff --git a/x b/x',
  'index 0000000..1111111 100644',
  '--- a/x',
  '+++ b/x',
  '@@ -1,2 +1,3 @@',
  ' line one',
  ' line two',
  '+line three',
].join('\n');

function row(line: number): Element {
  const el = document.querySelector(`[data-line="${String(line)}"]`);
  if (el === null) throw new Error(`no row for line ${String(line)}`);
  return el;
}

describe('FileDialog diff mode', () => {
  it('numbers an added line on the new side only', () => {
    render(<FileDialog open path="x" diff={SAMPLE_DIFF} onClose={noop} />);
    const added = row(3);
    expect(added.textContent).toContain('+line three');
    const numbers = added.querySelectorAll('span');
    expect(numbers[0]?.textContent).toBe(''); // blank old-side column
    expect(numbers[1]?.textContent).toBe('3');
  });

  it('numbers a context line on both sides', () => {
    render(<FileDialog open path="x" diff={SAMPLE_DIFF} onClose={noop} />);
    const context = row(1);
    expect(context.textContent).toContain('line one');
    const numbers = context.querySelectorAll('span');
    expect(numbers[0]?.textContent).toBe('1');
    expect(numbers[1]?.textContent).toBe('1');
  });

  it('never renders the diff --git/index/---/+++ preamble', () => {
    render(<FileDialog open path="x" diff={SAMPLE_DIFF} onClose={noop} />);
    expect(screen.queryByText(/diff --git/)).toBeNull();
    expect(screen.queryByText(/^index /)).toBeNull();
  });
});

describe('FileDialog content mode', () => {
  it('renders each line with a single line number, in document order', () => {
    render(<FileDialog open path="notes.md" content={'first\nsecond\nthird'} onClose={noop} />);
    expect(row(1).textContent).toContain('first');
    expect(row(2).textContent).toContain('second');
    expect(row(3).textContent).toContain('third');
    // one number column + the text span, never the two of diff mode
    expect(row(1).querySelectorAll('span').length).toBe(2);
  });
});

describe('FileDialog never both', () => {
  it('renders the diff, not the content, when given both', () => {
    render(<FileDialog open path="x" diff={SAMPLE_DIFF} content="plain text" onClose={noop} />);
    expect(screen.getByText('+line three')).toBeTruthy();
    expect(screen.queryByText('plain text')).toBeNull();
  });

  it('falls back to the content when the diff is empty', () => {
    render(<FileDialog open path="x" diff="" content="plain text" onClose={noop} />);
    expect(screen.getByText('plain text')).toBeTruthy();
    expect(row(1).querySelectorAll('span').length).toBe(2);
  });
});

// Line navigation: `scrollToLine` scrolls that row into view, centered, on
// open — the only way to a line FileDialog offers (no highlight, no
// in-dialog control). jsdom has no layout engine, so `scrollIntoView` is a
// spy, and the row it was called on is read from its `this`.
describe('FileDialog line navigation', () => {
  const scrollIntoView = vi.fn<(arg?: boolean | ScrollIntoViewOptions) => void>();
  beforeEach(() => {
    scrollIntoView.mockClear();
    Element.prototype.scrollIntoView = scrollIntoView;
  });

  function scrolledTo(): Element[] {
    return scrollIntoView.mock.contexts as Element[];
  }

  // Citation mode, as CitationChip calls it: the cited file's plain content
  // and the cited line.
  it('scrolls a cited line of plain content into view, centered', () => {
    const content = Array.from({ length: 40 }, (_, i) => `line ${String(i + 1)}`).join('\n');
    render(<FileDialog open path="src/a.ts" content={content} scrollToLine={17} onClose={noop} />);
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'center' });
    expect(scrolledTo()[0]).toBe(row(17));
    expect(row(17).textContent).toContain('line 17');
  });

  it('scrolls to the NEW-side line number in diff mode', () => {
    const diff = ['@@ -10,3 +20,3 @@', ' context', '-removed', '+added', ' tail'].join('\n');
    render(<FileDialog open path="x" diff={diff} scrollToLine={21} onClose={noop} />);
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    expect(scrolledTo()[0]?.textContent).toContain('+added');
  });

  it('scrolls nowhere without a line, or with a line the file does not have', () => {
    render(<FileDialog open path="notes.md" content={'a\nb'} onClose={noop} />);
    cleanup();
    render(<FileDialog open path="notes.md" content={'a\nb'} scrollToLine={99} onClose={noop} />);
    expect(scrollIntoView).not.toHaveBeenCalled();
  });

  it('scrolls nowhere while closed', () => {
    render(
      <FileDialog open={false} path="notes.md" content={'a\nb'} scrollToLine={2} onClose={noop} />,
    );
    expect(scrollIntoView).not.toHaveBeenCalled();
  });
});

describe('FileDialog with neither diff nor content', () => {
  it('renders the no-changes line', () => {
    render(<FileDialog open path="x" onClose={noop} />);
    expect(screen.getByText('No changes captured for this file.')).toBeTruthy();
  });
});

describe('FileDialog truncated', () => {
  it('renders the truncation note when true', () => {
    render(<FileDialog open path="x" diff={SAMPLE_DIFF} truncated onClose={noop} />);
    expect(screen.getByText(/Diff cut at 20,000 lines/)).toBeTruthy();
  });

  it('omits the truncation note when false or undefined', () => {
    render(<FileDialog open path="x" diff={SAMPLE_DIFF} onClose={noop} />);
    expect(screen.queryByText(/Diff cut at 20,000 lines/)).toBeNull();
  });
});

describe('FileDialog header', () => {
  it('renders the path always', () => {
    render(<FileDialog open path="README.md" onClose={noop} />);
    expect(screen.getByText('README.md')).toBeTruthy();
  });

  it('renders the op label and the +N -M pair when given', () => {
    render(<FileDialog open path="README.md" op="M" additions={5} deletions={0} onClose={noop} />);
    expect(screen.getByText('modified')).toBeTruthy();
    expect(screen.getByText('+5')).toBeTruthy();
    expect(screen.getByText('−0')).toBeTruthy();
  });
});
