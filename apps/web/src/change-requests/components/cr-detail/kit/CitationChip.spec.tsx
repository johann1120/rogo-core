// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CitationChip } from './CitationChip';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

// jsdom has no layout engine, so `Element.scrollIntoView` (which
// `FileDialog` calls when `scrollToLine` is set) doesn't exist there.
Element.prototype.scrollIntoView = vi.fn();

function stubFile(content: string | null) {
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string) => {
      expect(url).toContain('/api/change-requests/cr-1/file?path=');
      return Promise.resolve(Response.json({ data: { content } }, { status: 200 }));
    }),
  );
}

describe('CitationChip', () => {
  beforeEach(() => {
    stubFile('export function InvoiceDetailPage() {\n  return null;\n}\n');
  });

  it('renders the path and line as the button label', () => {
    render(
      <CitationChip
        path="src/pages/InvoiceDetailPage.tsx"
        line={17}
        crId="cr-1"
        apiUrl="http://api.test"
        accessToken="t"
      />,
    );
    expect(screen.getByRole('button', { name: 'src/pages/InvoiceDetailPage.tsx:17' })).toBeTruthy();
  });

  it('fetches and shows the real file content when clicked', async () => {
    render(
      <CitationChip
        path="src/pages/InvoiceDetailPage.tsx"
        line={1}
        crId="cr-1"
        apiUrl="http://api.test"
        accessToken="t"
      />,
    );
    fireEvent.click(screen.getByRole('button'));
    expect(await screen.findByText('export function InvoiceDetailPage() {')).toBeTruthy();
  });

  it('says the file is not in the worktree rather than showing nothing', async () => {
    stubFile(null);
    render(
      <CitationChip
        path="src/gone.ts"
        line={undefined}
        crId="cr-1"
        apiUrl="http://api.test"
        accessToken="t"
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'src/gone.ts' }));
    expect(await screen.findByText('Not found in the worktree.')).toBeTruthy();
  });
});
