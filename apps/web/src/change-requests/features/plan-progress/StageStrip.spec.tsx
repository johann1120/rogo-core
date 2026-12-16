// @vitest-environment jsdom
// cr-focus-view-declutter 4.5 — the strip's two marks: the current stage wears
// its state's chip and says its state to a screen reader; the shown stage is
// `aria-current="step"` under the accent underline. A click reports the
// stage's node and activity.

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { NODE_STATE } from '@/shared/lib/status';

import { StageStrip } from './StageStrip';
import type { CurrentStage, Stage } from './types';

const STAGES: Stage[] = [
  { id: 'a', title: 'Design', state: 'success', nodeId: 'a', activityType: 'solution_architect' },
  { id: 'b', title: 'Plan', state: 'active', nodeId: 'b', activityType: 'release_planner' },
  { id: 'c', title: 'phases', state: 'pending', nodeId: 'c', activityType: null },
];

function strip(currentStage: CurrentStage | null, shownStageId: string | null, onSelect = vi.fn()) {
  render(
    <StageStrip
      stages={STAGES}
      currentStage={currentStage}
      shownStageId={shownStageId}
      onSelect={onSelect}
    />,
  );
  return onSelect;
}

function stageButton(name: string | RegExp): HTMLButtonElement {
  return screen.getByRole<HTMLButtonElement>('button', { name });
}

// The wrapper the chip sits on — the Button is never re-styled.
function toneOf(button: HTMLElement): string {
  return button.closest('[data-testid="stage-tone"]')?.className ?? '';
}

function underlineOf(button: HTMLElement): string {
  return button.closest('[data-testid="stage-shown-mark"]')?.className ?? '';
}

describe('StageStrip', () => {
  afterEach(() => {
    cleanup();
  });

  it('the current stage has its chip and its hidden state text; the others neither', () => {
    strip({ id: 'b', state: 'active', why: 'running' }, null);
    const plan = stageButton('Plan (running)');
    for (const cls of [...NODE_STATE.active.chip.split(' '), 'border', 'font-medium']) {
      expect(toneOf(plan)).toContain(cls);
    }
    expect(plan.querySelector('.sr-only')?.textContent).toBe('(running)');
    const design = stageButton('Design');
    expect(toneOf(design)).not.toContain('border');
    expect(toneOf(design)).toContain('text-foreground');
    expect(design.textContent).toContain('✓');
    expect(toneOf(stageButton('phases'))).toContain('text-muted-foreground');
  });

  it('a stopped stage wears the failed chip and says so', () => {
    strip({ id: 'a', state: 'failed', why: 'stopped' }, null);
    const design = stageButton('Design (stopped)');
    expect(toneOf(design)).toContain(NODE_STATE.failed.chip);
    expect(design.textContent).toContain(NODE_STATE.failed.icon);
  });

  it('a waiting stage says waiting; a completed request’s closer says nothing extra', () => {
    strip({ id: 'b', state: 'waiting', why: 'waiting' }, null);
    expect(stageButton('Plan (waiting)')).toBeTruthy();
    cleanup();
    strip({ id: 'b', state: 'success', why: 'closer' }, null);
    expect(stageButton('Plan')).toBeTruthy();
  });

  it('the shown stage alone is aria-current="step", under the accent underline', () => {
    strip(null, 'c');
    const phases = stageButton('phases');
    expect(phases.getAttribute('aria-current')).toBe('step');
    expect(underlineOf(phases)).toContain('border-accent');
    for (const name of ['Design', 'Plan']) {
      expect(stageButton(name).getAttribute('aria-current')).toBeNull();
      expect(underlineOf(stageButton(name))).toContain('border-transparent');
    }
  });

  it('a click calls onSelect with the stage’s node and activity', () => {
    const onSelect = strip(null, null);
    fireEvent.click(stageButton('Plan'));
    expect(onSelect).toHaveBeenCalledWith('b', 'release_planner');
    fireEvent.click(stageButton('phases'));
    expect(onSelect).toHaveBeenLastCalledWith('c', null);
  });

  // A narrow pane wraps the stages onto a second line rather than cutting them off.
  it('wraps its stages on a narrow pane', () => {
    strip(null, null);
    const list = screen.getByRole('list', { name: 'Stages' });
    expect(list.className.split(' ')).toContain('flex-wrap');
  });
});
