// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { GateSummaryModel } from './deriveGateSummary';
import { GateCycleLinkContext } from './GateCycleView';
import { GateSummary } from './GateSummary';

describe('GateSummary', () => {
  afterEach(cleanup);

  it('shows the attempt without inventing an unrecorded budget', () => {
    render(
      <GateSummary
        model={{ cycle: 2, maxCycles: 3, budget: null, validators: [], override: null }}
      />,
    );
    expect(screen.getByText('attempt 2')).toBeTruthy();
  });

  it('renders one button per validator, not a dot-joined string', () => {
    const model: GateSummaryModel = {
      cycle: 1,
      maxCycles: 3,
      budget: null,
      override: null,
      validators: [
        {
          activityType: 'design_review_l2',
          label: 'L2',
          verdictLabel: 'revision requested',
          tone: 'text-warning',
          severity: 'blocking',
          nodeId: 'node-l2',
        },
        {
          activityType: 'design_review_security',
          label: 'Security',
          verdictLabel: 'approved',
          tone: 'text-success',
          severity: 'pass',
          nodeId: 'node-security',
        },
      ],
    };
    render(<GateSummary model={model} />);
    // Two separate buttons, not one string joined by a separator.
    const buttons = screen.getAllByRole('button');
    expect(buttons).toHaveLength(2);
    expect(buttons[0]?.textContent).toContain('L2');
    expect(buttons[0]?.textContent).toContain('revision requested');
    expect(screen.getByText('revision requested').className).toContain('text-warning');
    expect(buttons[1]?.textContent).toContain('Security');
    expect(screen.getByText('approved').className).toContain('text-success');
  });

  it('renders the blocking verdict bold so it outweighs a passing sibling', () => {
    const model: GateSummaryModel = {
      cycle: 1,
      maxCycles: 3,
      budget: null,
      override: null,
      validators: [
        {
          activityType: 'code_review_l3',
          label: 'L3',
          verdictLabel: 'revision requested',
          tone: 'text-warning',
          severity: 'blocking',
          nodeId: 'node-l3',
        },
        {
          activityType: 'local_verification',
          label: 'Local Verification',
          verdictLabel: 'approved',
          tone: 'text-success',
          severity: 'pass',
          nodeId: 'node-verification',
        },
      ],
    };
    render(<GateSummary model={model} />);
    const buttons = screen.getAllByRole('button');
    expect(buttons[0]?.className).toContain('font-semibold');
    expect(buttons[1]?.className).toContain('font-normal');
  });

  it('says who overrode the gate, and why', () => {
    render(
      <GateSummary
        model={{
          cycle: 1,
          maxCycles: 1,
          budget: null,
          validators: [],
          override: {
            phaseId: null,
            stepIndex: 8,
            producer: 'cr_reviewer',
            by: 'u-1',
            reason: 'counted _rogo/ records',
            blockedReason: null,
            occurredAt: '2026-09-26T02:40:00.000Z',
          },
        }}
      />,
    );
    expect(screen.getByTestId('gate-override').textContent).toBe(
      'Overridden by u-1: counted _rogo/ records',
    );
  });

  it('renders no reviewer buttons when no validator has weighed in yet', () => {
    render(
      <GateSummary
        model={{ cycle: 2, maxCycles: 3, budget: null, validators: [], override: null }}
      />,
    );
    expect(screen.queryAllByRole('button')).toHaveLength(0);
  });

  it('selects the validator’s step when its button is clicked', () => {
    const onSelect = vi.fn();
    const model: GateSummaryModel = {
      cycle: 1,
      maxCycles: 2,
      budget: null,
      override: null,
      validators: [
        {
          activityType: 'design_review_cost',
          label: 'Cost',
          verdictLabel: 'approved',
          tone: 'text-success',
          severity: 'pass',
          nodeId: 'node-1',
        },
      ],
    };
    render(<GateSummary model={model} onSelect={onSelect} />);
    fireEvent.click(screen.getByRole('button'));
    expect(onSelect).toHaveBeenCalledWith('node-1', 'design_review_cost');
  });
  it('offers "Show cycle N" where the page has the cycle in its gate cycles tab', () => {
    const show = vi.fn();
    const model: GateSummaryModel = {
      cycle: 2,
      maxCycles: 3,
      budget: null,
      validators: [],
      override: null,
    };
    render(
      <GateCycleLinkContext.Provider value={{ canShow: (c) => c <= 2, show }}>
        <GateSummary model={model} />
      </GateCycleLinkContext.Provider>,
    );
    fireEvent.click(screen.getByTestId('gate-summary-show-cycle'));
    expect(screen.getByTestId('gate-summary-show-cycle').textContent).toBe('Show cycle 2');
    expect(show).toHaveBeenCalledWith(2);
  });

  it('offers no "Show cycle N" without the tab, or for a cycle it does not hold', () => {
    const model: GateSummaryModel = {
      cycle: 3,
      maxCycles: 3,
      budget: null,
      validators: [],
      override: null,
    };
    render(<GateSummary model={model} />);
    expect(screen.queryByTestId('gate-summary-show-cycle')).toBeNull();
    cleanup();
    render(
      <GateCycleLinkContext.Provider value={{ canShow: (c) => c <= 2, show: vi.fn() }}>
        <GateSummary model={model} />
      </GateCycleLinkContext.Provider>,
    );
    expect(screen.queryByTestId('gate-summary-show-cycle')).toBeNull();
  });
});
