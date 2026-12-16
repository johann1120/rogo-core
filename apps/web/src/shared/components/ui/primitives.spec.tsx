// @vitest-environment jsdom

// The shared form primitives. These exist so a control's border, radius and
// focus ring are decided once — so what the specs pin is the contract that
// makes them shared: the caller's className is MERGED, never replaced, and
// every one keeps its data-slot so the design-system lint can find it.

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { Field, FieldHint } from './field';
import { Input } from './input';
import { Label } from './label';
import { Pill } from './pill';
import { Select } from './select';
import { Textarea } from './textarea';

afterEach(cleanup);

function slot(name: string): HTMLElement {
  const el = document.querySelector(`[data-slot="${name}"]`);
  if (el === null) throw new Error(`no [data-slot="${name}"]`);
  return el as HTMLElement;
}

describe('every primitive', () => {
  it('merges the caller className instead of dropping its own', () => {
    render(
      <>
        <Input className="w-24" />
        <Textarea className="h-40" />
        <Select className="w-32">
          <option>a</option>
        </Select>
        <Pill className="bg-success/15" />
        <Field className="mt-4" />
        <FieldHint className="mt-2">hint</FieldHint>
      </>,
    );
    expect(slot('input').className).toContain('w-24');
    expect(slot('input').className).toContain('rounded-md');
    expect(slot('textarea').className).toContain('h-40');
    expect(slot('textarea').className).toContain('resize-y');
    expect(slot('select').className).toContain('w-32');
    expect(slot('pill').className).toContain('bg-success/15');
    expect(slot('pill').className).toContain('rounded');
    expect(slot('field').className).toContain('mt-4');
    expect(slot('field-hint').className).toContain('mt-2');
  });

  it('forwards native props', () => {
    render(<Input placeholder="Search…" disabled />);
    const input = screen.getByPlaceholderText<HTMLInputElement>('Search…');
    expect(input.disabled).toBe(true);
  });
});

describe('Label', () => {
  it('associates with its control and renders its text', () => {
    render(
      <Field>
        <Label htmlFor="title">Title</Label>
        <Input id="title" />
      </Field>,
    );
    // Both halves of the a11y rule: a `for`, and text a screen reader can read.
    expect(screen.getByLabelText('Title')).toBeTruthy();
    expect(slot('label').getAttribute('for')).toBe('title');
  });
});

describe('FieldHint', () => {
  it('colours an error apart from a hint', () => {
    render(<FieldHint tone="error">Required</FieldHint>);
    expect(slot('field-hint').className).toContain('text-destructive');
    cleanup();
    render(<FieldHint>Optional</FieldHint>);
    expect(slot('field-hint').className).toContain('text-muted-foreground');
  });
});
