// @vitest-environment jsdom

// A reporter is free text with suggestions, never a closed list; `Person`
// shows one, an email as its local part with the address on hover.

import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { Label } from '@/shared/components/ui/label';

import { Person, PersonInput } from './PersonInput';

afterEach(cleanup);

function Harness({
  initial = '',
  suggestions,
  onChange,
}: {
  readonly initial?: string;
  readonly suggestions?: string[];
  readonly onChange?: (value: string) => void;
}) {
  const [value, setValue] = useState(initial);
  return (
    <div>
      <Label htmlFor="f-reporter">Reporter</Label>
      <PersonInput
        id="f-reporter"
        value={value}
        {...(suggestions === undefined ? {} : { suggestions })}
        onChange={(next) => {
          onChange?.(next);
          setValue(next);
        }}
      />
    </div>
  );
}

// By its label: with suggestions the input has a `list`, which makes its
// role combobox rather than textbox.
function field(): HTMLInputElement {
  const el = screen.getByLabelText('Reporter');
  if (!(el instanceof HTMLInputElement)) throw new Error('not an input');
  return el;
}

describe('PersonInput', () => {
  it('is a text field named by its label, saying what it takes', () => {
    render(<Harness />);
    expect(field().getAttribute('placeholder')).toBe('A person, or a system such as a postmortem');
    expect(field().dataset['variant']).toBe('ghost');
  });

  it('takes whatever is typed', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    await user.click(screen.getByText('Reporter'));
    expect(document.activeElement).toBe(field());
    await user.keyboard('Postmortem, Sep 24');
    expect(field().value).toBe('Postmortem, Sep 24');
    expect(onChange).toHaveBeenLastCalledWith('Postmortem, Sep 24');
  });

  it('offers its suggestions through a datalist, each once', () => {
    render(<Harness suggestions={['operator@shyfox', 'Postmortem', 'operator@shyfox']} />);
    const listId = field().getAttribute('list');
    expect(listId).toBeTruthy();
    const list = document.querySelector(`[id="${listId ?? ''}"]`);
    expect(list?.tagName).toBe('DATALIST');
    expect([...(list?.querySelectorAll('option') ?? [])].map((o) => o.value)).toEqual([
      'operator@shyfox',
      'Postmortem',
    ]);
  });

  it('has no datalist without suggestions', () => {
    render(<Harness />);
    expect(field().getAttribute('list')).toBeNull();
    expect(document.querySelector('datalist')).toBeNull();
  });

  it('can be cleared', async () => {
    const user = userEvent.setup();
    render(<Harness initial="operator@shyfox" />);
    await user.clear(field());
    expect(field().value).toBe('');
  });
});

describe('Person', () => {
  it('shows an email as its local part, the full address on hover', () => {
    const { container } = render(<Person value="operator@shyfox.ai" />);
    expect(container.textContent).toBe('operator');
    expect(screen.getByTitle('operator@shyfox.ai').textContent).toBe('operator');
  });

  it('shows a name or a system as written', () => {
    const { container } = render(<Person value="Postmortem, Sep 24" />);
    expect(container.textContent).toBe('Postmortem, Sep 24');
    expect(container.querySelector('[title]')).toBeNull();
  });

  it('renders nothing for no one', () => {
    const { container } = render(
      <>
        <Person value={null} />
        <Person value={undefined} />
        <Person value="  " />
      </>,
    );
    expect(container.innerHTML).toBe('');
  });
});
