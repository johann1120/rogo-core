// @vitest-environment jsdom

import type { Agent } from '@rogo/api-schemas';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { RunLine } from './RunLine';

afterEach(cleanup);

function agent(
  overrides: Partial<Agent> = {},
): Pick<Agent, 'harness' | 'model' | 'modelLabel' | 'mode' | 'effort'> {
  return {
    harness: 'claude_code',
    model: 'claude-sonnet-5',
    mode: 'headless',
    effort: null,
    ...overrides,
  };
}

function renderLine(fields: Pick<Agent, 'harness' | 'model' | 'modelLabel' | 'mode' | 'effort'>) {
  render(
    <table>
      <tbody>
        <tr>
          <RunLine agent={fields} />
        </tr>
      </tbody>
    </table>,
  );
}

describe('RunLine', () => {
  // The computed name's own parts, in the name's order and its spelling — so
  // reading the row across spells the agent's name.
  it('renders harness / session kind / model / effort as cells, not a joined string', () => {
    renderLine(
      agent({
        harness: 'dsh',
        mode: 'auto_session',
        model: 'incoai/Qwen3.8-27B-Splash',
        modelLabel: 'incoai-qwen3-8-27b-splash',
        effort: null,
      }),
    );
    const cells = screen.getAllByRole('cell');
    expect(cells).toHaveLength(4);
    expect(cells[0]?.textContent).toContain('dsh');
    expect(cells[1]?.textContent).toContain('session-system');
    // The api's word for the model, as given.
    expect(cells[2]?.textContent).toBe('incoai-qwen3-8-27b-splash');
    expect(cells[3]?.textContent).toBe('');
  });
});
