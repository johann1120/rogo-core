// @vitest-environment jsdom

// Effort, edited in place on the Agents roster (llm-provider-design D5): the agent's harness's
// efforts, narrowed for an agent on a model entry to the levels that entry takes (every rung
// when it states none); `none` says it turns reasoning off; an effort the agent already has
// outside that set is shown as what it is.

import type { Agent, HarnessCapabilitiesDto } from '@rogo/api-schemas';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { EffortCell } from './EffortCell';

const { setAgentEffortAction, refresh } = vi.hoisted(() => ({
  setAgentEffortAction: vi.fn(),
  refresh: vi.fn(),
}));
vi.mock('./actions', () => ({ setAgentEffortAction }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));

afterEach(() => {
  cleanup();
  setAgentEffortAction.mockReset();
  refresh.mockClear();
});

const HARNESSES: HarnessCapabilitiesDto[] = [
  {
    id: 'claude_code',
    displayName: 'Claude Code',
    modes: ['headless', 'auto_session', 'user_session'],
    efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    authModes: ['subscription', 'api_key'],
    usdMetered: true,
    fast: false,
    routed: false,
    wires: [],
  },
  {
    id: 'dsh',
    displayName: 'DeepSeek Harness',
    modes: ['headless', 'auto_session', 'user_session'],
    efforts: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
    authModes: ['api_key', 'none'],
    usdMetered: false,
    fast: false,
    routed: true,
    wires: ['chat_completions'],
  },
];

type CellAgent = Pick<Agent, 'id' | 'harness' | 'model' | 'effort'>;

const DSH: CellAgent = {
  id: '00000000-0000-4000-8000-0000000000e1',
  harness: 'dsh',
  model: 'incoai/Qwen3.8-27B-Splash',
  effort: 'medium',
};

function options(): { value: string; text: string | null }[] {
  return [...screen.getByRole<HTMLSelectElement>('combobox').options].map((o) => ({
    value: o.value,
    text: o.textContent,
  }));
}

describe('EffortCell', () => {
  it("offers the harness's efforts the agent's entry takes", () => {
    render(<EffortCell agent={DSH} harnesses={HARNESSES} levels={['none', 'medium', 'high']} />);
    expect(options()).toEqual([
      { value: 'none', text: 'none (reasoning off)' },
      { value: 'medium', text: 'medium' },
      { value: 'high', text: 'high' },
    ]);
    expect(screen.getByRole<HTMLSelectElement>('combobox').value).toBe('medium');
  });

  it("offers every one of the harness's efforts when the entry states none", () => {
    render(<EffortCell agent={DSH} harnesses={HARNESSES} levels={[]} />);
    expect(options().map((o) => o.value)).toEqual([
      'none',
      'minimal',
      'low',
      'medium',
      'high',
      'xhigh',
      'max',
    ]);
  });

  // Claude has no model entry: it keeps its harness's list, never none or minimal.
  it("offers an agent with no entry its harness's list", () => {
    render(
      <EffortCell
        agent={{ ...DSH, harness: 'claude_code', model: 'claude-sonnet-5-5', effort: 'high' }}
        harnesses={HARNESSES}
      />,
    );
    expect(options().map((o) => o.value)).toEqual(['low', 'medium', 'high', 'xhigh', 'max']);
  });

  it('shows an effort the entry does not take as what it is, not as another', () => {
    render(
      <EffortCell
        agent={{ ...DSH, effort: 'max' }}
        harnesses={HARNESSES}
        levels={['low', 'high']}
      />,
    );
    expect(screen.getByRole<HTMLSelectElement>('combobox').value).toBe('max');
    expect(options()[0]).toEqual({ value: 'max', text: 'max (the model does not take it)' });
  });

  it('saves a pick, and says the api’s refusal', async () => {
    setAgentEffortAction.mockResolvedValue({ error: 'An agent with these attributes exists.' });
    render(<EffortCell agent={DSH} harnesses={HARNESSES} levels={['medium', 'high']} />);
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'high' } });
    expect(await screen.findByText('An agent with these attributes exists.')).toBeTruthy();
    expect(setAgentEffortAction).toHaveBeenCalledWith(DSH.id, 'high');
    await waitFor(() => {
      expect(refresh).not.toHaveBeenCalled();
    });
  });

  it('shows a dash for an agent that runs no model', () => {
    render(
      <EffortCell
        agent={{ ...DSH, harness: 'none', model: null, effort: null }}
        harnesses={HARNESSES}
      />,
    );
    expect(screen.getByText('—')).toBeTruthy();
  });
});
