// @vitest-environment jsdom

// "Done when", one line per item. The keys are the contract — Enter starts
// the next line and puts the caret there, Backspace on an empty line takes it
// away and goes back, the arrows cross lines at their ends — and so is the
// value: one string of lines, never a blank one, and a value from outside
// (Discard) replaces what is on screen.

import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, describe, expect, it } from 'vitest';

import { Button } from './button';
import { Label } from './label';
import { ListEditor } from './list-editor';

afterEach(cleanup);

function Harness({ initial = '' }: { readonly initial?: string }) {
  const [value, setValue] = useState(initial);
  return (
    <>
      <Label id="done-label" htmlFor="done">
        Done when
      </Label>
      <ListEditor
        id="done"
        aria-labelledby="done-label"
        value={value}
        onChange={setValue}
        itemLabel="Criterion"
        placeholder="What must be true"
      />
      <output data-testid="value">{JSON.stringify(value)}</output>
      <Button
        onClick={() => {
          setValue('From outside\nSecond');
        }}
      >
        Replace
      </Button>
    </>
  );
}

function value(): unknown {
  return JSON.parse(screen.getByTestId('value').textContent);
}

function lines(): HTMLTextAreaElement[] {
  return screen.getAllByRole<HTMLTextAreaElement>('textbox');
}

function line(i: number): HTMLTextAreaElement {
  const el = lines().at(i);
  if (el === undefined) throw new Error(`no line ${String(i)}`);
  return el;
}

function texts(): string[] {
  return lines().map((l) => l.value);
}

// Focus a line with the caret at `at` (default: its end).
function caretIn(line: HTMLTextAreaElement, at = line.value.length): void {
  line.focus();
  line.setSelectionRange(at, at);
}

describe('ListEditor', () => {
  it('starts as one empty line with the prompt, named by its label', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    expect(texts()).toEqual(['']);
    expect(line(0).placeholder).toBe('What must be true');
    expect(screen.getByRole('group', { name: 'Done when' })).toBeTruthy();

    await user.click(screen.getByText('Done when'));
    expect(document.activeElement).toBe(lines()[0]);
    expect(line(0).labels[0]?.textContent).toBe('Done when');
  });

  it('keeps an "Add another" line under what was typed', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(line(0));
    await user.keyboard('The report loads');
    expect(value()).toBe('The report loads');
    expect(texts()).toEqual(['The report loads', '']);
    expect(line(1).placeholder).toBe('Add another');
    expect(screen.getByRole('textbox', { name: 'Criterion 2' })).toBe(lines()[1]);
  });

  it('Enter starts a new line after the current one and puts the caret there', async () => {
    const user = userEvent.setup();
    render(<Harness initial={'One\nThree'} />);
    caretIn(line(0));
    await user.keyboard('{Enter}');
    expect(texts()).toEqual(['One', '', 'Three', '']);
    expect(document.activeElement).toBe(lines()[1]);

    await user.keyboard('Two');
    expect(value()).toBe('One\nTwo\nThree');
  });

  it('Enter in the middle of a line splits it at the caret', async () => {
    const user = userEvent.setup();
    render(<Harness initial="OneTwo" />);
    caretIn(line(0), 3);
    await user.keyboard('{Enter}');
    expect(texts()).toEqual(['One', 'Two', '']);
    expect(document.activeElement).toBe(lines()[1]);
    expect(line(1).selectionStart).toBe(0);
    expect(value()).toBe('One\nTwo');
  });

  it('Enter at the end of the last item moves to the "Add another" line', async () => {
    const user = userEvent.setup();
    render(<Harness initial="One" />);
    caretIn(line(0));
    await user.keyboard('{Enter}');
    expect(texts()).toEqual(['One', '']);
    expect(document.activeElement).toBe(lines()[1]);
  });

  it('Enter on an empty line adds nothing', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    caretIn(line(0));
    await user.keyboard('{Enter}');
    expect(texts()).toEqual(['']);
    expect(value()).toBe('');
  });

  it('Backspace on an empty line removes it and goes back to the end of the one above', async () => {
    const user = userEvent.setup();
    render(<Harness initial={'One\nTwo'} />);
    caretIn(line(1));
    await user.keyboard('{Backspace}{Backspace}{Backspace}');
    expect(texts()).toEqual(['One', '', '']);
    expect(value()).toBe('One');

    await user.keyboard('{Backspace}');
    expect(texts()).toEqual(['One', '']);
    const first = lines()[0];
    expect(document.activeElement).toBe(first);
    expect(first?.selectionStart).toBe(3);
  });

  it('Backspace on the "Add another" line steps back without removing it', async () => {
    const user = userEvent.setup();
    render(<Harness initial="One" />);
    caretIn(line(1));
    await user.keyboard('{Backspace}');
    expect(texts()).toEqual(['One', '']);
    expect(document.activeElement).toBe(lines()[0]);
  });

  it('crosses lines with the arrows at the ends of a line', async () => {
    const user = userEvent.setup();
    render(<Harness initial={'One\nTwo'} />);
    caretIn(line(0));
    await user.keyboard('{ArrowDown}');
    expect(document.activeElement).toBe(lines()[1]);
    caretIn(line(1), 0);
    await user.keyboard('{ArrowUp}');
    expect(document.activeElement).toBe(lines()[0]);
  });

  it('turns a pasted block of lines into that many items', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(line(0));
    await user.paste('Loads\n\nSaves\r\nExports');
    expect(value()).toBe('Loads\nSaves\nExports');
    expect(texts()).toEqual(['Loads', '', 'Saves', 'Exports', '']);
    expect(document.activeElement).toBe(lines()[3]);
  });

  it('never puts a blank line or stray spaces in the value', async () => {
    const user = userEvent.setup();
    render(<Harness initial="One" />);
    await user.click(line(1));
    await user.keyboard('   ');
    expect(value()).toBe('One');
    await user.keyboard('Two  ');
    expect(value()).toBe('One\nTwo');
  });

  it('tidies away an empty line left behind', async () => {
    const user = userEvent.setup();
    render(<Harness initial={'One\nTwo'} />);
    caretIn(line(0));
    await user.keyboard('{Enter}');
    expect(texts()).toEqual(['One', '', 'Two', '']);
    await user.click(screen.getByRole('button', { name: 'Replace' }));
    // The click moved focus off the blank line first, which removed it; the
    // value it replaced was the same either way.
    expect(texts()).toEqual(['From outside', 'Second', '']);
  });

  it('takes a value from outside in place of what is on screen', async () => {
    const user = userEvent.setup();
    render(<Harness initial="Mine" />);
    await user.click(screen.getByRole('button', { name: 'Replace' }));
    expect(texts()).toEqual(['From outside', 'Second', '']);
    expect(value()).toBe('From outside\nSecond');
  });
});
