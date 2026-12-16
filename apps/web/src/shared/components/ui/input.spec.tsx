// @vitest-environment jsdom

// `Input`'s variants. The default is what every existing field renders, so
// it is pinned class for class; `title` and `ghost` are boxless until hovered
// or focused, and still real inputs — labelled, focusable, typed into.

import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, describe, expect, it } from 'vitest';

import { Input } from './input';
import { Label } from './label';

afterEach(cleanup);

const DEFAULT_CLASSES = [
  'w-full',
  'rounded-md',
  'border',
  'bg-card',
  'px-3',
  'py-1.5',
  'text-sm',
  'outline-none',
  'focus-visible:ring-2',
  'aria-invalid:border-destructive',
];

describe('Input', () => {
  it('renders the default exactly as before when no variant is given', () => {
    render(<Input aria-label="plain" />);
    const input = screen.getByRole('textbox', { name: 'plain' });
    for (const cls of DEFAULT_CLASSES) expect(input.classList).toContain(cls);
    expect(input.dataset['variant']).toBe('default');
  });

  it('draws the title variant large and boxless until hovered or focused', () => {
    render(<Input variant="title" aria-label="Title" />);
    const input = screen.getByRole('textbox', { name: 'Title' });
    expect(input.dataset['variant']).toBe('title');
    expect(input.classList).toContain('text-xl');
    expect(input.classList).toContain('font-semibold');
    expect(input.classList).toContain('border-transparent');
    expect(input.classList).toContain('hover:border-border');
    expect(input.classList).toContain('focus-visible:ring-2');
    // One width: the variant's, pulled out by its own padding.
    expect(input.classList).not.toContain('w-full');
    expect(input.classList).not.toContain('bg-card');
  });

  it('draws the ghost variant at a property value’s size', () => {
    render(<Input variant="ghost" aria-label="Found in" />);
    const input = screen.getByRole('textbox', { name: 'Found in' });
    expect(input.classList).toContain('text-[13px]');
    expect(input.classList).toContain('border-transparent');
    expect(input.classList).not.toContain('text-sm');
  });

  it('keeps a title field labelled, reachable by Tab and typed into', async () => {
    const user = userEvent.setup();
    function Title() {
      const [value, setValue] = useState('');
      return (
        <>
          <Label htmlFor="title">Title</Label>
          <Input
            id="title"
            variant="title"
            value={value}
            onChange={(e) => {
              setValue(e.target.value);
            }}
          />
        </>
      );
    }
    render(<Title />);
    const input = screen.getByLabelText<HTMLInputElement>('Title');
    await user.tab();
    expect(document.activeElement).toBe(input);
    await user.keyboard('Facts are lost');
    expect(input.value).toBe('Facts are lost');
  });
});
