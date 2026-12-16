// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ScopeSwitcher } from './ScopeSwitcher';

// `vi.mock`'s factory only READS `push`/`params` once the mocked module is
// actually used (inside `render`, well after this file's top-level code has
// run) — so a plain `let`, reassigned per test, is enough.
const push = vi.fn();
let params = new URLSearchParams();

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push }),
  useSearchParams: () => params,
}));

afterEach(() => {
  cleanup();
  push.mockClear();
  params = new URLSearchParams();
});

describe('ScopeSwitcher', () => {
  it('defaults to global when the URL carries no scope', () => {
    render(<ScopeSwitcher entities={{}} />);
    expect(screen.getByRole('button', { name: 'Global' }).getAttribute('aria-pressed')).toBe(
      'true',
    );
  });

  it('reads the current scope from the URL, aria-pressed on the matching button', () => {
    params = new URLSearchParams({ scope: 'repository', id: 'repo-1' });
    render(<ScopeSwitcher entities={{ repository: [{ id: 'repo-1', label: 'sample-repo' }] }} />);
    expect(screen.getByRole('button', { name: 'Repository' }).getAttribute('aria-pressed')).toBe(
      'true',
    );
    expect(document.querySelector<HTMLSelectElement>('select')?.value).toBe('repo-1');
  });

  it('no entity picker at global scope', () => {
    render(<ScopeSwitcher entities={{}} />);
    expect(screen.queryByRole('combobox')).toBeNull();
  });

  it('clicking a level writes ?scope= (and ?id= for the first entity) to the URL', async () => {
    const user = userEvent.setup();
    render(<ScopeSwitcher entities={{ client: [{ id: 'client-1', label: 'Acme' }] }} />);
    await user.click(screen.getByRole('button', { name: 'Client' }));
    expect(push).toHaveBeenCalledWith('?scope=client&id=client-1');
  });

  it('a disabled level cannot be pressed', () => {
    render(<ScopeSwitcher entities={{}} disabledLevels={['change_request']} />);
    expect(screen.getByRole('button', { name: 'Change request' }).getAttribute('disabled')).toBe(
      '',
    );
  });
});
