import { render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';

import { STUB_API_URL, STUB_TOKEN, stubApi } from '../../../../../test/test-kit/stub-api';
import { CrProvider } from '../../CrContext';
import { ReviewPanel } from '../ReviewPanel';
import { codeFixSnapshot, fixingReview, publishedFix } from './__fixtures__/developerReviewAndFix';
import { evidence, reviewAndFixSnapshot, reviewOne } from './__fixtures__/reviewAndFix';
import { CodeReviewPanel } from './CodeReviewPanel';
import { ReviewerRevisionNote } from './ReviewTurnNotes';

const ROUTE = 'GET /api/change-requests/:id/attempts/:recordId/review-evidence';
const UNBROKEN = 'x'.repeat(600);
const LONG = `${UNBROKEN}\n`.repeat(200);

const BODY = {
  deliveryId: 'draft',
  state: 'observed',
  source: null,
  summary: '',
  agentSessionId: 'session-check',
  calls: [
    {
      callId: 'call-1',
      input: {
        specPath: `src/${'deeply-nested-folder/'.repeat(12)}retry.spec.ts`,
        edits: [{ path: 'src/retry.spec.ts', content: LONG }],
      },
      result: { exitCode: 1, output: LONG, truncated: true, timedOut: false },
    },
  ],
};

function record() {
  const base = reviewOne();
  if (base.reviewTurn === undefined) throw new Error('no review turn');
  return {
    ...base,
    reviewTurn: {
      ...base.reviewTurn,
      evidence: evidence('observed', {
        summary: `${UNBROKEN} ${'The check saw this. '.repeat(80)}`,
      }),
    },
  };
}

function panel(): HTMLElement {
  return screen.getByTestId('narrow-panel');
}

function overflowX(element: HTMLElement): number {
  return element.scrollWidth - element.clientWidth;
}

function rem(n: number): number {
  return n * Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
}

async function focusByTab(target: HTMLElement): Promise<boolean> {
  for (let i = 0; i < 60; i += 1) {
    await userEvent.tab();
    if (document.activeElement === target) return true;
  }
  return false;
}

beforeEach(async () => {
  await page.viewport(360, 800);
  stubApi().install().on(ROUTE, BODY);
});
afterEach(() => {
  document.documentElement.classList.remove('dark');
  vi.unstubAllGlobals();
});

function draw() {
  const snap = reviewAndFixSnapshot({ first: record() });
  render(
    <div className="w-80 overflow-y-auto" data-testid="narrow-panel">
      <ReviewPanel
        record={record()}
        snapshot={snap}
        crId="cr-1"
        apiUrl={STUB_API_URL}
        accessToken={STUB_TOKEN}
      />
    </div>,
  );
}

describe('the review-and-fix review panel in a narrow card', () => {
  it('wraps inside the card, and long output scrolls inside its own box', async () => {
    draw();
    expect(overflowX(panel())).toBeLessThanOrEqual(0);
    expect(overflowX(document.documentElement)).toBeLessThanOrEqual(0);
    const summary = screen.getByTestId('check-summary');
    expect(summary.getBoundingClientRect().height).toBeLessThanOrEqual(rem(16) + 1);
    expect(summary.scrollHeight).toBeGreaterThan(summary.clientHeight);

    const fold = screen.getByTestId<HTMLDetailsElement>('check-experiments-fold');
    const toggle = fold.querySelector('summary');
    if (toggle === null) throw new Error('the fold has no summary');
    expect(await focusByTab(toggle)).toBe(true);
    await userEvent.keyboard('{Enter}');
    expect(fold.open).toBe(true);

    const output = await screen.findByTestId('check-experiment-output');
    expect(output.getBoundingClientRect().height).toBeLessThanOrEqual(rem(16) + 1);
    expect(output.scrollHeight).toBeGreaterThan(output.clientHeight);
    expect(output.getBoundingClientRect().right).toBeLessThanOrEqual(
      panel().getBoundingClientRect().right,
    );
    expect(overflowX(panel())).toBeLessThanOrEqual(0);
    expect(overflowX(document.documentElement)).toBeLessThanOrEqual(0);

    const edits = screen.getByTestId<HTMLDetailsElement>('check-experiment-edits');
    const editsToggle = edits.querySelector('summary');
    if (editsToggle === null) throw new Error('the edits fold has no summary');
    editsToggle.focus();
    await userEvent.keyboard('{Enter}');
    await waitFor(() => {
      expect(edits.open).toBe(true);
    });
    expect(overflowX(panel())).toBeLessThanOrEqual(0);
  });

  it('draws from the tokens in dark mode', () => {
    draw();
    const state = screen.getByTestId('check-state');
    const light = {
      background: getComputedStyle(document.documentElement)
        .getPropertyValue('--background')
        .trim(),
      text: getComputedStyle(panel()).color,
    };
    document.documentElement.classList.add('dark');
    expect(
      getComputedStyle(document.documentElement).getPropertyValue('--background').trim(),
    ).not.toBe(light.background);
    expect(getComputedStyle(panel()).color).not.toBe(light.text);
    expect(getComputedStyle(state).color).not.toBe('');
    const classes = [...panel().querySelectorAll('*')].flatMap((el) => [...el.classList]);
    expect(classes.filter((name) => name.split(':').at(0) === 'dark')).toEqual([]);
    expect(overflowX(panel())).toBeLessThanOrEqual(0);
  });
});

describe('a review that fixed the code in a narrow card', () => {
  const files = Array.from({ length: 80 }, (_, i) => ({
    path: `src/${'deeply-nested-folder/'.repeat(6)}part-${String(i)}.ts`,
    op: 'M',
    additions: 12,
    deletions: 3,
    pipeline: false,
  }));

  function drawCode() {
    stubApi()
      .install()
      .on('GET /api/change-requests/:id/changes', { from: 'tree-1', to: 'tree-2', files });
    const snap = codeFixSnapshot({ second: null });
    render(
      <CrProvider crId="cr-1" apiUrl={STUB_API_URL} accessToken={STUB_TOKEN}>
        <div className="w-80 overflow-y-auto" data-testid="narrow-panel">
          <CodeReviewPanel
            record={fixingReview()}
            snapshot={snap}
            crId="cr-1"
            apiUrl={STUB_API_URL}
            accessToken={STUB_TOKEN}
          />
          <ReviewerRevisionNote record={publishedFix()} snapshot={snap} />
        </div>
      </CrProvider>,
    );
  }

  it('scrolls a long file list inside the card, and wraps the checks', async () => {
    drawCode();
    const list = await screen.findByTestId('fix-files-list');
    await waitFor(() => {
      expect(list.scrollHeight).toBeGreaterThan(list.clientHeight);
    });
    expect(list.getBoundingClientRect().height).toBeLessThanOrEqual(rem(24) + 1);
    expect(list.getBoundingClientRect().right).toBeLessThanOrEqual(
      panel().getBoundingClientRect().right,
    );
    list.scrollTop = list.scrollHeight;
    expect(list.scrollTop).toBeGreaterThan(0);
    expect(overflowX(screen.getByTestId('revision-checks'))).toBeLessThanOrEqual(0);
    expect(overflowX(panel())).toBeLessThanOrEqual(0);
    expect(overflowX(document.documentElement)).toBeLessThanOrEqual(0);
  });
});
