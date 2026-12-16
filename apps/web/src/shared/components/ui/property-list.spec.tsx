// @vitest-environment jsdom

// Label beside value. A value that is a control is named by a real label, so
// clicking the words focuses it; a read-only value gets the words as text,
// and a group can name itself by the label's id.

import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';

import { Input } from './input';
import { PropertyList, PropertyRow } from './property-list';

afterEach(cleanup);

describe('PropertyList', () => {
  it('pairs each label with its value in a description list', () => {
    render(
      <PropertyList>
        <PropertyRow label="Updated">2 h ago</PropertyRow>
      </PropertyList>,
    );
    const term = screen.getByRole('term');
    const value = screen.getByRole('definition');
    expect(term.textContent).toBe('Updated');
    expect(value.textContent).toBe('2 h ago');
    expect(term.closest('dl')).toBe(value.closest('dl'));
  });

  it('names a control with a real label that focuses it on click', async () => {
    const user = userEvent.setup();
    render(
      <PropertyList>
        <PropertyRow label="Found in" htmlFor="found">
          <Input id="found" variant="ghost" />
        </PropertyRow>
      </PropertyList>,
    );
    const input = screen.getByRole('textbox', { name: 'Found in' });
    expect(screen.getByText('Found in').tagName).toBe('LABEL');
    await user.click(screen.getByText('Found in'));
    expect(document.activeElement).toBe(input);
  });

  it('gives a read-only value plain words, which a group can be named by', () => {
    render(
      <PropertyList>
        <PropertyRow label="Type" labelId="type-label">
          <div role="radiogroup" aria-labelledby="type-label" />
        </PropertyRow>
      </PropertyList>,
    );
    expect(screen.getByText('Type').tagName).toBe('SPAN');
    expect(screen.getByRole('radiogroup', { name: 'Type' })).toBeTruthy();
  });
});
