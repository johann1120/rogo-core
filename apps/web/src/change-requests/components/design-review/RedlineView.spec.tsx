// @vitest-environment jsdom

// The redline renderer's job is to render exactly what the server computed —
// so what is worth testing is that an insertion is an `<ins>` and a deletion a
// `<del>` (screen readers announce those; a coloured background says nothing),
// that atomic blocks show whole behind a banner instead of being word-diffed,
// and that a markdown table becomes a real table.

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { parseMarkdownTable, RedlineView } from './RedlineView';

// Mermaid draws through `MermaidView` (high-level-design 7.5); jsdom has no
// layout, so the real package is swapped for one that draws a marker SVG.
const mermaidRender = vi.hoisted(() => vi.fn());
vi.mock('mermaid', () => ({
  default: { initialize: vi.fn(), render: mermaidRender },
}));

afterEach(cleanup);

describe('RedlineView prose', () => {
  it('renders the server spans as semantic ins/del elements', () => {
    const { container } = render(
      <RedlineView
        blocks={[
          {
            kind: 'prose',
            spans: [
              { op: 'equal', text: 'Poll ' },
              { op: 'delete', text: 'hourly' },
              { op: 'insert', text: 'every minute' },
            ],
          },
        ]}
      />,
    );
    expect(container.querySelector('ins')?.textContent).toBe('every minute');
    expect(container.querySelector('del')?.textContent).toBe('hourly');
    expect(container.textContent).toContain('Poll ');
  });

  it('renders a revision-1 all-equal payload as plain prose', () => {
    const { container } = render(
      <RedlineView blocks={[{ kind: 'prose', spans: [{ op: 'equal', text: 'The design.' }] }]} />,
    );
    expect(container.querySelector('ins')).toBeNull();
    expect(container.querySelector('del')).toBeNull();
    expect(screen.getByText('The design.')).toBeDefined();
  });
});

describe('RedlineView atomic blocks', () => {
  it('banners a changed code block and keeps the previous text one disclosure away', () => {
    render(
      <RedlineView
        blocks={[
          {
            kind: 'code',
            lang: 'ts',
            text: 'const a = 2;',
            prevText: 'const a = 1;',
            changed: true,
          },
        ]}
      />,
    );
    expect(screen.getByText('ts changed')).toBeDefined();
    expect(screen.getByText('Previous version')).toBeDefined();
    expect(screen.getByText('const a = 1;')).toBeDefined();
  });

  it('leaves an unchanged code block bare', () => {
    render(
      <RedlineView
        blocks={[
          { kind: 'code', lang: 'ts', text: 'const a = 1;', prevText: null, changed: false },
        ]}
      />,
    );
    expect(screen.queryByText('ts changed')).toBeNull();
  });

  it('draws a mermaid block whole behind its banner, never as spans', async () => {
    mermaidRender.mockResolvedValueOnce({ svg: '<svg data-testid="drawn"></svg>' });
    render(
      <RedlineView
        blocks={[{ kind: 'mermaid', text: 'graph TD; A-->B;', prevText: null, changed: true }]}
      />,
    );
    expect(screen.getByText('Diagram changed')).toBeDefined();
    expect(await screen.findByTestId('drawn')).toBeDefined();
    expect(mermaidRender).toHaveBeenCalledWith(expect.any(String), 'graph TD; A-->B;');
    // The source stays one click away.
    expect(screen.getByText('graph TD; A-->B;')).toBeDefined();
  });

  it("shows a mermaid block's source when it cannot be drawn", async () => {
    mermaidRender.mockRejectedValueOnce(new Error('Parse error on line 1'));
    render(
      <RedlineView
        blocks={[{ kind: 'mermaid', text: 'graph TD; A-->', prevText: null, changed: false }]}
      />,
    );
    expect(await screen.findByTestId('mermaid-fallback')).toBeDefined();
    expect(screen.getByText('graph TD; A-->')).toBeDefined();
  });

  it('renders a markdown table as a real table inside a scroll container', () => {
    const { container } = render(
      <RedlineView
        blocks={[
          {
            kind: 'table',
            text: '| Req | Component |\n| --- | --- |\n| R1 | Scheduler |',
            changed: false,
          },
        ]}
      />,
    );
    expect(container.querySelectorAll('th')).toHaveLength(2);
    expect(container.querySelectorAll('tbody tr')).toHaveLength(1);
    expect(screen.getByText('Scheduler')).toBeDefined();
    expect(container.querySelector('.overflow-x-auto')).not.toBeNull();
  });
});

describe('parseMarkdownTable', () => {
  it('drops the divider row and trims the cells', () => {
    expect(parseMarkdownTable('| a | b |\n|---|:---:|\n| 1 | 2 |')).toEqual([
      ['a', 'b'],
      ['1', '2'],
    ]);
  });

  it('is empty for text that is not a table', () => {
    expect(parseMarkdownTable('just prose')).toEqual([]);
  });
});
