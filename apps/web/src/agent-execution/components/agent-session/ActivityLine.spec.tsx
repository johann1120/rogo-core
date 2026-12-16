// @vitest-environment jsdom

// What the model is doing, in words, with its time and cost; the feed one
// click away; and a parked session said plainly — "it goes on when you write"
// when it waits on the person, Resume when it stopped on its own turn.

import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ActivityLine } from './ActivityLine';

afterEach(cleanup);

const FEED = [
  { id: 't1', label: 'Read rogo-mvp › infrastructure/temporal/workflows/cr-workflow.ts' },
  { id: 't2', label: 'Searched for cancel in features/change-requests' },
];

describe('ActivityLine', () => {
  it('says what it is doing, with its time, cost and tokens', () => {
    render(
      <ActivityLine
        state="working"
        label="Reading cr-workflow.ts"
        elapsedMs={4 * 60_000 + 10_000}
        usage={{
          inputTokens: 412_000,
          outputTokens: 38_000,
          cachedInputTokens: 300_000,
          costUsd: 0.183,
          costEstimatedUsd: 0,
        }}
      />,
    );
    expect(screen.getByTestId('activity-line-label').textContent).toBe('Reading cr-workflow.ts');
    expect(screen.getByTestId('activity-line-time').textContent).toBe('4 min');
    const cost = screen.getByTestId('activity-line-cost');
    expect(cost.textContent).toBe('$0.18 so far · 450k tokens (38k out)');
    expect(cost.getAttribute('title')).toContain('412,000 in (300,000 cached) · 38,000 out');
    expect(screen.queryByTestId('activity-line-paused')).toBeNull();
  });

  // tokens-and-cost-everywhere 5.2: a live amount on a plan is an estimate, marked ~.
  it('a live amount on a plan reads ~, the split in its tooltip', () => {
    render(
      <ActivityLine
        state="done"
        label="Finished"
        usage={{ inputTokens: 1000, outputTokens: 100, costUsd: 0.8, costEstimatedUsd: 0.8 }}
      />,
    );
    const cost = screen.getByTestId('activity-line-cost');
    expect(cost.textContent).toBe('~$0.80 · 1.1k tokens (100 out)');
    expect(cost.getAttribute('title')).toContain('estimated ~$0.80 (API-equivalent, list price)');
    expect(cost.getAttribute('title')).toContain('cache unknown');
  });

  it('a tick from before the estimate travelled reads tokens not recorded, no ~', () => {
    render(
      <ActivityLine
        state="done"
        label="Finished"
        usage={{ inputTokens: 1000, outputTokens: 100, costUsd: 0.8 }}
      />,
    );
    expect(screen.getByTestId('activity-line-cost').textContent).toBe(
      '$0.80 · tokens not recorded',
    );
  });

  it('an unpriced cost says not priced, never $0; no cost and no clock are left out', () => {
    const { unmount } = render(
      <ActivityLine
        state="working"
        label="Thinking"
        usage={{ inputTokens: 10, outputTokens: 2, costUsd: null }}
      />,
    );
    expect(screen.getByTestId('activity-line-cost').textContent).toBe(
      'not priced so far · 12 tokens (2 out)',
    );
    unmount();
    render(
      <ActivityLine state="working" label="Thinking" usage={{ inputTokens: 1, outputTokens: 1 }} />,
    );
    expect(screen.queryByTestId('activity-line-cost')).toBeNull();
    expect(screen.queryByTestId('activity-line-time')).toBeNull();
  });

  it('Show activity toggles the feed', async () => {
    render(<ActivityLine state="working" label="Thinking" activity={FEED} />);
    const toggle = screen.getByRole('button', { name: 'Show activity' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByTestId('activity-line-feed')).toBeNull();

    await userEvent.click(toggle);
    const feed = screen.getByTestId('activity-line-feed');
    expect(feed.textContent).toContain('cr-workflow.ts');
    expect(feed.textContent).toContain('Searched for cancel');
    expect(screen.getByRole('button', { name: 'Hide activity' })).toBeTruthy();

    await userEvent.click(screen.getByRole('button', { name: 'Hide activity' }));
    expect(screen.queryByTestId('activity-line-feed')).toBeNull();
  });

  it('offers no feed when the host has none', () => {
    render(<ActivityLine state="done" label="Finished" />);
    expect(screen.queryByRole('button', { name: 'Show activity' })).toBeNull();
  });

  it('parked while it waits on the person: it goes on when they write, nothing to press', () => {
    const onResume = vi.fn();
    render(<ActivityLine state="paused" label="Waiting for your answers" onResume={onResume} />);
    expect(screen.getByTestId('activity-line-paused').textContent).toBe(
      'Paused, it goes on when you write',
    );
    expect(screen.queryByRole('button', { name: 'Resume' })).toBeNull();
  });

  it('parked on its own turn: Resume', async () => {
    const onResume = vi.fn();
    render(
      <ActivityLine
        state="your_turn_paused"
        label="Stopped before it finished"
        onResume={onResume}
      />,
    );
    expect(screen.getByTestId('activity-line-paused').textContent).toBe('Paused');
    await userEvent.click(screen.getByRole('button', { name: 'Resume' }));
    expect(onResume).toHaveBeenCalledTimes(1);
  });

  it('formats a long run in hours', () => {
    render(<ActivityLine state="done" label="Finished" elapsedMs={65 * 60_000} />);
    expect(screen.getByTestId('activity-line-time').textContent).toBe('1 h 5 min');
  });
});
