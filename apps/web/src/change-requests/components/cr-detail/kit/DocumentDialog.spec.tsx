// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { DocumentDialog } from './DocumentDialog';

afterEach(cleanup);

const noop = (): void => {
  // not exercised in this case
};

const SHORT_DOC = ['## Scope', 'One section only.'].join('\n');

const LONG_DOC = [
  '## Scope',
  'text',
  '## Changes',
  'text',
  '## Order of work',
  'text',
  '## Tests',
  'text',
].join('\n');

describe('DocumentDialog', () => {
  it('renders the document content via Markdown', () => {
    render(<DocumentDialog open onClose={noop} path="design.md" content={SHORT_DOC} />);
    expect(screen.getByText('One section only.')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Scope' })).toBeTruthy();
  });

  it('shows no heading rail for three or fewer sections', () => {
    render(<DocumentDialog open onClose={noop} path="design.md" content={SHORT_DOC} />);
    expect(screen.queryByTestId('document-dialog-rail')).toBeNull();
  });

  it('shows a heading rail once there are more than three sections', () => {
    render(<DocumentDialog open onClose={noop} path="phase-plan.md" content={LONG_DOC} />);
    const rail = screen.getByTestId('document-dialog-rail');
    expect(rail.textContent).toContain('Scope');
    expect(rail.textContent).toContain('Changes');
    expect(rail.textContent).toContain('Order of work');
    expect(rail.textContent).toContain('Tests');
  });

  it('scrolls to the clicked heading', () => {
    const scrollIntoView = vi.fn();
    HTMLElement.prototype.scrollIntoView = scrollIntoView;
    render(<DocumentDialog open onClose={noop} path="phase-plan.md" content={LONG_DOC} />);
    fireEvent.click(screen.getByRole('button', { name: 'Tests' }));
    expect(scrollIntoView).toHaveBeenCalled();
  });

  it('renders the path as the dialog title', () => {
    render(<DocumentDialog open onClose={noop} path="phase-plan.md" content={SHORT_DOC} />);
    expect(screen.getByText('phase-plan.md')).toBeTruthy();
  });
});
