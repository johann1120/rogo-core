// @vitest-environment jsdom

// FileRow is always a real <button> — a file that cannot be opened should
// never be listed at all, so the "is it actually a button" assertion below is
// the whole point of the component, not incidental.

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { FileRow } from './FileRow';

afterEach(cleanup);

const noop = (): void => {
  // not exercised in this case
};

describe('FileRow', () => {
  it('renders the path and is a real button', () => {
    render(<FileRow path="src/app.ts" onOpen={noop} />);
    expect(screen.getByText('src/app.ts')).toBeTruthy();
    const button = screen.getByRole('button');
    expect(button.tagName).toBe('BUTTON');
  });

  it('calls onOpen on click', () => {
    const onOpen = vi.fn();
    render(<FileRow path="src/app.ts" onOpen={onOpen} />);
    fireEvent.click(screen.getByRole('button'));
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it('renders the op badge character when op is given', () => {
    render(<FileRow path="src/app.ts" op="M" onOpen={noop} />);
    expect(screen.getByText('M')).toBeTruthy();
  });

  it('omits the op badge when op is not given', () => {
    render(<FileRow path="src/app.ts" onOpen={noop} />);
    expect(screen.queryByText('M')).toBeNull();
    expect(screen.queryByText('A')).toBeNull();
    expect(screen.queryByText('D')).toBeNull();
  });

  it('renders "test" only when isTest is true', () => {
    const { rerender } = render(<FileRow path="src/app.spec.ts" isTest onOpen={noop} />);
    expect(screen.getByText('test')).toBeTruthy();
    rerender(<FileRow path="src/app.spec.ts" onOpen={noop} />);
    expect(screen.queryByText('test')).toBeNull();
  });

  it('renders the +N -M pair with success/destructive coloring when given', () => {
    render(<FileRow path="src/app.ts" additions={5} deletions={2} onOpen={noop} />);
    const additions = screen.getByText('+5');
    const deletions = screen.getByText('−2');
    expect(additions.className).toContain('text-success');
    expect(deletions.className).toContain('text-destructive');
  });

  it('omits the diff count pair when both additions and deletions are undefined', () => {
    render(<FileRow path="src/app.ts" onOpen={noop} />);
    expect(screen.queryByText(/^\+/)).toBeNull();
  });
});
