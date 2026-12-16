// @vitest-environment jsdom

import type { Agent } from '@rogo/api-schemas';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AgentSelect } from './AgentSelect';

afterEach(cleanup);

function optionTexts(): string[] {
  return [...document.querySelectorAll<HTMLOptionElement>('option')].map((o) => o.textContent);
}

function agent(overrides: Partial<Agent> = {}): Agent {
  return {
    id: 'agent-id',
    name: 'agent-name',
    description: null,
    type: 'human',
    family: null,
    harness: 'none',
    model: null,
    mode: null,
    effort: null,
    // A person has no turn cap and no setting it comes from.
    maxTurns: null,
    maxTurnsSetting: null,
    maxBudgetUsd: null,
    taskBudgetTokens: null,
    permissionMode: null,
    authMode: null,
    configuration: {},
    isActive: true,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

describe('AgentSelect', () => {
  it('shows the name and nothing else — one flat sorted list, no groups', () => {
    const agents = [
      agent({ id: 'n', name: 'null', type: 'null' }),
      agent({ id: 'h', name: 'human', type: 'human' }),
      agent({
        id: 'm',
        name: 'dsh-headless-qwen3-8-27b-high',
        type: 'model',
        harness: 'claude_code',
        model: 'claude-sonnet-5',
        mode: 'headless',
      }),
    ];
    render(<AgentSelect id="a" agents={agents} value="h" onChange={vi.fn()} />);

    // Sorted by the computed name; no `<optgroup>` re-sorting the same facts
    // into buckets, and no second line of prose beside each option.
    expect(optionTexts()).toEqual(['dsh-headless-qwen3-8-27b-high', 'human', 'null']);
    expect(document.querySelectorAll('optgroup')).toHaveLength(0);
  });

  it('puts the empty option first, ahead of the sorted names', () => {
    const agents = [agent({ id: 'h', name: 'human', type: 'human' })];
    render(
      <AgentSelect
        id="a"
        agents={agents}
        value=""
        onChange={vi.fn()}
        emptyOption={{ value: '', label: 'Inherit' }}
      />,
    );
    expect(optionTexts()).toEqual(['Inherit', 'human']);
  });

  it("hints the selected agent's description, not its name again", () => {
    const agents = [
      agent({ id: 'h', name: 'human', type: 'human', description: 'a person at the keyboard' }),
    ];
    render(<AgentSelect id="a" agents={agents} value="h" onChange={vi.fn()} />);
    expect(screen.getByText('a person at the keyboard')).toBeTruthy();
  });
});
