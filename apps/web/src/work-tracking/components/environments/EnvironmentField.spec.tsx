// @vitest-environment jsdom

// A Bug's environment: free text in the shape a later picker will fill in,
// with the environments seen before offered, never required.

import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, describe, expect, it } from 'vitest';

import { Label } from '@/shared/components/ui/label';

import { EnvironmentField } from './EnvironmentField';

afterEach(cleanup);

function Harness({ suggestions }: { readonly suggestions?: string[] }) {
  const [value, setValue] = useState('');
  return (
    <div>
      <Label htmlFor="f-environment">Environment</Label>
      <EnvironmentField
        id="f-environment"
        value={value}
        onChange={setValue}
        {...(suggestions === undefined ? {} : { suggestions })}
      />
    </div>
  );
}

// By its label: with suggestions the input has a `list`, which makes its
// role combobox rather than textbox.
function field(): HTMLInputElement {
  const el = screen.getByLabelText('Environment');
  if (!(el instanceof HTMLInputElement)) throw new Error('not an input');
  return el;
}

describe('EnvironmentField', () => {
  it('shows the shape it wants and takes whatever is typed', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    expect(field().getAttribute('placeholder')).toBe('production, v1.4.2 (abc123)');
    await user.click(screen.getByText('Environment'));
    await user.keyboard('production, v0.9.4 (8d3dbc7)');
    expect(field().value).toBe('production, v0.9.4 (8d3dbc7)');
  });

  it('offers the environments it is given', () => {
    render(<Harness suggestions={['production', 'development']} />);
    const list = document.querySelector(`[id="${field().getAttribute('list') ?? ''}"]`);
    expect([...(list?.querySelectorAll('option') ?? [])].map((o) => o.value)).toEqual([
      'production',
      'development',
    ]);
  });
});
