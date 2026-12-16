// @vitest-environment jsdom
// The `phase_closer` card — deliberately minimal (the progress strip is the
// real view of a phase's completion): one sentence plus `Numbers` from
// `/changes`.

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { record } from '../../../../shared/lib/__fixtures__/snapshot';

import { PhaseClosePanel } from './PhaseClosePanel';

afterEach(cleanup);

describe('PhaseClosePanel', () => {
  it('names the phase and its commit', () => {
    render(
      <PhaseClosePanel
        record={record({
          outputData: {
            shape: 'system_result',
            summary: 'phase 2 closed (abc1234567)',
            commitSha: 'abc1234567890',
            phaseNumber: 2,
          },
        })}
      />,
    );
    const verdict = screen.getByTestId('verdict');
    expect(verdict.textContent).toContain('Phase 2 closed');
    expect(verdict.textContent).toContain('abc1234');
    expect(verdict.textContent).not.toContain('abc1234567890');
  });

  it('says no commit qualifier when the phase produced no diff', () => {
    render(
      <PhaseClosePanel
        record={record({
          outputData: {
            shape: 'system_result',
            summary: 'phase 3 closed (no commit)',
            commitSha: null,
            phaseNumber: 3,
          },
        })}
      />,
    );
    const verdict = screen.getByTestId('verdict');
    expect(verdict.textContent).toBe('Phase 3 closed');
    // No /changes rows yet: no counts row at all, not an empty one.
    expect(screen.queryByTestId('numbers')).toBeNull();
  });

  it('shows the line counts once /changes has rows for this phase', () => {
    render(
      <PhaseClosePanel
        record={record({
          outputData: {
            shape: 'system_result',
            summary: 'phase 1 closed',
            commitSha: 'abc1234',
            phaseNumber: 1,
          },
        })}
        changes={new Map([['a.ts', { additions: 5, deletions: 1 }]])}
      />,
    );
    expect(screen.getByTestId('numbers').textContent).toContain('+5');
    expect(screen.getByTestId('numbers').textContent).toContain('−1');
  });

  it('renders nothing for a record with no output', () => {
    const { container } = render(<PhaseClosePanel record={null} />);
    expect(container.textContent).toBe('');
  });

  it('renders nothing when the shape does not match', () => {
    const { container } = render(
      <PhaseClosePanel record={record({ outputData: { summary: 'phase 1 closed' } })} />,
    );
    expect(container.textContent).toBe('');
  });
});
