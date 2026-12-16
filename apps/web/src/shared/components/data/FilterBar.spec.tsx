// @vitest-environment jsdom

// A list's toolbar: `/` reaches the search from anywhere, Enter hands the text
// to the page, Reset shows only while something differs from the defaults, and
// the tally sits on the right.

import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { Button } from '@/shared/components/ui/button';

import { FilterBar } from './FilterBar';

afterEach(cleanup);

function Harness({
  onQueryChange,
  onSubmitSearch,
  canReset = false,
  onReset,
}: {
  readonly onQueryChange?: (query: string) => void;
  readonly onSubmitSearch?: (query: string) => void;
  readonly canReset?: boolean;
  readonly onReset?: () => void;
}) {
  const [query, setQuery] = useState('');
  return (
    <>
      <Button type="button">Elsewhere</Button>
      <FilterBar
        query={query}
        onQueryChange={(next) => {
          onQueryChange?.(next);
          setQuery(next);
        }}
        {...(onSubmitSearch === undefined ? {} : { onSubmitSearch })}
        canReset={canReset}
        onReset={() => {
          onReset?.();
        }}
        count="19 of 26 work items"
        searchLabel="Search work items"
      >
        <Button type="button" variant="outline">
          Status
        </Button>
      </FilterBar>
    </>
  );
}

function search(): HTMLInputElement {
  const el = screen.getByRole('searchbox', { name: 'Search work items' });
  if (!(el instanceof HTMLInputElement)) throw new Error('not an input');
  return el;
}

describe('FilterBar', () => {
  it('draws the search with its hint, the menus, and the tally', () => {
    render(<Harness />);
    expect(search().placeholder).toBe('Search titles, or type a number');
    expect(search().getAttribute('aria-keyshortcuts')).toBe('/');
    expect(screen.getByText('/').tagName).toBe('KBD');
    expect(screen.getByRole('button', { name: 'Status' })).toBeTruthy();
    expect(screen.getByRole('status').textContent).toBe('19 of 26 work items');
  });

  it('/ focuses the search from anywhere, and is typed once it is there', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(screen.getByRole('button', { name: 'Elsewhere' }));

    await user.keyboard('/');
    expect(document.activeElement).toBe(search());
    expect(search().value).toBe('');

    await user.keyboard('/');
    expect(search().value).toBe('/');
  });

  it("types into the page's query, and the key hint makes way for the text", async () => {
    const user = userEvent.setup();
    const onQueryChange = vi.fn();
    render(<Harness onQueryChange={onQueryChange} />);

    await user.type(search(), 'bug');
    expect(onQueryChange).toHaveBeenLastCalledWith('bug');
    expect(search().value).toBe('bug');
    expect(screen.queryByText('/')).toBeNull();
  });

  it('Enter submits the text', async () => {
    const user = userEvent.setup();
    const onSubmitSearch = vi.fn();
    render(<Harness onSubmitSearch={onSubmitSearch} />);

    await user.type(search(), 'B-17{Enter}');
    expect(onSubmitSearch).toHaveBeenCalledExactlyOnceWith('B-17');
  });

  it('shows Reset only when asked, and it resets', async () => {
    const user = userEvent.setup();
    const onReset = vi.fn();
    const { rerender } = render(<Harness onReset={onReset} />);
    expect(screen.queryByRole('button', { name: 'Reset' })).toBeNull();

    rerender(<Harness canReset onReset={onReset} />);
    await user.click(screen.getByRole('button', { name: 'Reset' }));
    expect(onReset).toHaveBeenCalledOnce();
  });
});
