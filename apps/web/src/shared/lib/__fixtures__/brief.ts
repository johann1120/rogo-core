// How a `Brief` (components/ui/brief.tsx) reads in a spec: its line is `line`,
// and the facts behind it sit folded under a closed `Details (N)` — so a panel
// spec states the summary and the rest rather than walking the DOM
// (_plans/reason-lists-headline-first.md).

import { within } from '@testing-library/react';
import { expect } from 'vitest';

// The entries a `Facts` element draws, in order.
function entriesOf(facts: Element | null | undefined): string[] {
  if (facts === null || facts === undefined) return [];
  if (facts.tagName !== 'UL') return [facts.textContent];
  return [...facts.querySelectorAll('li > span:not([aria-hidden])')].map((s) => s.textContent);
}

// A folded `Brief` whose line is `line`, with `rest` closed under its Details.
// Returns the brief, for a caller that wants to look further (where it sits).
export function expectFolded(
  line: string,
  rest: readonly string[],
  container: HTMLElement = document.body,
): HTMLElement {
  const lineEl = within(container).getByText(line);
  expect(lineEl.dataset['slot']).toBe('brief-line');
  const brief = lineEl.closest<HTMLElement>('[data-slot="brief"]');
  if (brief === null) throw new Error(`no Brief holds the line "${line}"`);
  const details = brief.querySelector('details');
  expect(details?.hasAttribute('open')).toBe(false);
  expect(details?.querySelector('summary')?.textContent).toBe(`Details (${String(rest.length)})`);
  expect(entriesOf(details?.querySelector('[data-slot="facts"]'))).toEqual(rest);
  return brief;
}
