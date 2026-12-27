import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { page, userEvent } from 'vitest/browser';

import { ExperimentList } from './ExperimentList';

const UNBROKEN = 'x'.repeat(600);
const LONG = `${UNBROKEN}\n`.repeat(200);
const AT = '2026-12-26T10:00:00.000Z';

const TRIED = [
  {
    path: `src/${'deeply-nested-folder/'.repeat(12)}retry.spec.ts`,
    content: LONG,
    diff: LONG,
    at: AT,
    results: [
      { check: `unit-tests-${UNBROKEN}`, state: 'failed', output: LONG, at: AT },
      { check: 'unit-tests', state: 'tree_changed', at: AT },
    ],
  },
];

function panel(): HTMLElement {
  return screen.getByTestId('narrow-panel');
}

function overflowX(element: HTMLElement): number {
  return element.scrollWidth - element.clientWidth;
}

function rem(n: number): number {
  return n * Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
}

async function open(box: HTMLElement): Promise<void> {
  const fold = box.closest('details');
  const toggle = fold?.querySelector('summary');
  if (fold === null || toggle === null || toggle === undefined) throw new Error('no fold');
  toggle.focus();
  await userEvent.keyboard('{Enter}');
  expect(fold.open).toBe(true);
}

beforeEach(async () => {
  await page.viewport(360, 800);
});

describe('the trial list in a narrow card', () => {
  it('wraps a long path, and long code and output scroll inside their own boxes', async () => {
    render(
      <div className="w-80 overflow-y-auto" data-testid="narrow-panel">
        <ExperimentList experiments={TRIED} />
      </div>,
    );
    expect(overflowX(panel())).toBeLessThanOrEqual(0);
    expect(overflowX(document.documentElement)).toBeLessThanOrEqual(0);

    for (const id of ['experiment-output', 'experiment-code', 'experiment-diff']) {
      const box = screen.getByTestId(id);
      await open(box);
      expect(box.getBoundingClientRect().height).toBeLessThanOrEqual(rem(16) + 1);
      expect(box.scrollHeight).toBeGreaterThan(box.clientHeight);
      expect(box.getBoundingClientRect().right).toBeLessThanOrEqual(
        panel().getBoundingClientRect().right,
      );
      expect(overflowX(panel())).toBeLessThanOrEqual(0);
      expect(overflowX(document.documentElement)).toBeLessThanOrEqual(0);
    }
  });
});
