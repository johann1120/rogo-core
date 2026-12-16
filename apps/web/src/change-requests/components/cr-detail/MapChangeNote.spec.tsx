// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { MapChangeNote } from './MapChangeNote';

afterEach(cleanup);

describe('MapChangeNote', () => {
  it('renders the one-line note for a single area', () => {
    render(<MapChangeNote model={{ areas: ['reporting-exports'] }} />);
    const note = screen.getByTestId('map-change-note');
    expect(note.textContent).toContain('reporting-exports');
    expect(note.textContent).toContain('the area this design proposed');
  });

  it('renders one line per area for a multi-area model', () => {
    render(<MapChangeNote model={{ areas: ['reporting-exports', 'billing-jobs'] }} />);
    const note = screen.getByTestId('map-change-note');
    expect(note.textContent).toContain('reporting-exports');
    expect(note.textContent).toContain('billing-jobs');
    expect(note.querySelectorAll('p')).toHaveLength(2);
  });

  it('renders nothing for an empty model', () => {
    const { container } = render(<MapChangeNote model={{ areas: [] }} />);
    expect(container.textContent).toBe('');
  });
});
