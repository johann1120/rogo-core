// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { DeliverablePreview, deliverablePreview } from './DeliverablePreview';

afterEach(cleanup);

describe('deliverablePreview', () => {
  it('reads path/content pairs off the record and drops malformed entries', () => {
    const record = {
      outputData: {
        deliverablePreview: [
          { path: 'design.md', content: '# Design' },
          { path: 'missing-content' },
          'not an object',
        ],
      },
    } as never;
    expect(deliverablePreview(record)).toEqual([{ path: 'design.md', content: '# Design' }]);
  });

  it('returns an empty array when the record has none', () => {
    expect(deliverablePreview(null)).toEqual([]);
  });
});

describe('DeliverablePreview', () => {
  it('renders nothing for an empty doc list', () => {
    const { container } = render(<DeliverablePreview docs={[]} />);
    expect(container.firstChild).toBeNull();
  });

  it('lists each document as a FileRow, never open on the card', () => {
    render(<DeliverablePreview docs={[{ path: 'design.md', content: '## Scope\ntext' }]} />);
    // The fold is closed by default — open it to reach the row.
    fireEvent.click(screen.getByText(/What this step produced/));
    expect(screen.getByText('design.md')).toBeTruthy();
    expect(screen.queryByText('Scope')).toBeNull();
  });

  it('opens the DocumentDialog with the document’s content on click', () => {
    render(
      <DeliverablePreview docs={[{ path: 'design.md', content: '## Scope\nfull text here' }]} />,
    );
    fireEvent.click(screen.getByText(/What this step produced/));
    fireEvent.click(screen.getByText('design.md'));
    expect(screen.getByText('full text here')).toBeTruthy();
  });
});
