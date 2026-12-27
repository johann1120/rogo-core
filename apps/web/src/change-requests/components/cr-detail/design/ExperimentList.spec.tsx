// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { ExperimentList, experimentsOf } from './ExperimentList';

afterEach(cleanup);

const AT = '2026-12-26T10:00:00.000Z';
const STATES = ['passed', 'failed', 'skipped', 'unavailable', 'tree_changed', 'aborted', 'error'];

function trial(results: { check: string; state: string; output?: string }[]) {
  return {
    path: 'repository/src/a.test.ts',
    content: 'test\n',
    at: AT,
    results: results.map((result) => ({ ...result, at: AT })),
  };
}

describe('ExperimentList', () => {
  it('says every recorded state in words', () => {
    render(
      <ExperimentList
        experiments={[trial(STATES.map((state) => ({ check: 'unit-tests', state })))]}
      />,
    );
    const rows = screen.getAllByTestId('experiment-result').map((row) => row.textContent);
    expect(rows).toHaveLength(7);
    for (const [index, label] of [
      'passed',
      'failed',
      'skipped',
      'unavailable',
      'tree changed',
      'aborted',
      'error',
    ].entries()) {
      expect(rows.at(index)).toContain(label);
      expect(rows.at(index)).toContain('unit-tests');
    }
  });

  it('shows a state it does not know as it was recorded', () => {
    render(<ExperimentList experiments={[trial([{ check: 'screen', state: 'timed_out' }])]} />);
    expect(screen.getByTestId('experiment-result').textContent).toContain('timed_out');
  });

  it('says "not run" for a trial with no result, and offers no output', () => {
    render(<ExperimentList experiments={[trial([])]} />);
    const row = within(screen.getByTestId('experiment'));
    expect(row.getByText('not run')).toBeTruthy();
    expect(row.queryByTestId('experiment-output')).toBeNull();
    expect(row.getByTestId('experiment-code').textContent).toBe('test\n');
    expect(row.queryByTestId('experiment-diff')).toBeNull();
  });

  it('folds the output of a result that printed something, and offers none for one that did not', () => {
    render(
      <ExperimentList
        experiments={[
          trial([
            { check: 'unit-tests', state: 'failed', output: 'boom' },
            { check: 'unit-tests', state: 'passed' },
          ]),
        ]}
      />,
    );
    const outputs = screen.getAllByTestId('experiment-output');
    expect(outputs).toHaveLength(1);
    expect(outputs[0]?.textContent).toBe('boom');
    expect(outputs[0]?.closest('details')?.hasAttribute('open')).toBe(false);
  });

  it('renders nothing for an empty list, and carries the label it is given', () => {
    const { container } = render(<ExperimentList experiments={[]} />);
    expect(container.innerHTML).toBe('');
    cleanup();
    render(<ExperimentList experiments={[trial([])]} label="Everything this intake tried" />);
    expect(screen.getByRole('list', { name: 'Everything this intake tried' })).toBeTruthy();
  });

  it('reads a stored list, and nothing from what is not one', () => {
    expect(experimentsOf([trial([])])).toHaveLength(1);
    expect(experimentsOf(null)).toEqual([]);
    expect(experimentsOf('none')).toEqual([]);
    expect(experimentsOf([{ path: 'a' }])).toEqual([]);
  });
});
