// @vitest-environment jsdom
// The step editor (_plans/review-panels.md, 6.1): on a panel-capable activity "who" is one agent
// or a panel of 2 to 4 members and a consolidator; a single-agent save sends no members, which is
// how a panel comes off a row; the API's refusal is shown under the form and the editor stays open.

import type { Agent, EffectiveAssignment } from '@rogo/api-schemas';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

// The real module is `'use server'` and imports `server-only`, a bare throw under Vitest.
const { setAssignmentAction, clearAssignmentAction } = vi.hoisted(() => ({
  setAssignmentAction: vi.fn(),
  clearAssignmentAction: vi.fn(),
}));
vi.mock('./actions', () => ({ setAssignmentAction, clearAssignmentAction }));

import { StepEditor } from './StepEditor';

afterEach(() => {
  cleanup();
  setAssignmentAction.mockReset();
  clearAssignmentAction.mockReset();
});

const OPUS = '00000000-0000-4000-8000-000000000048';
const SOL = '00000000-0000-4000-8000-000000000049';
const SONNET = '00000000-0000-4000-8000-000000000046';
const PERSON = '00000000-0000-4000-8000-000000000041';

function agent(id: string, name: string, overrides: Partial<Agent> = {}): Agent {
  return {
    id,
    name,
    description: null,
    type: 'model',
    family: 'anthropic',
    harness: 'claude_code',
    model: 'claude-opus-5',
    mode: 'headless',
    effort: 'high',
    // The cap a headless Claude Code agent is held to at global scope, and its setting.
    maxTurns: 1000,
    maxTurnsSetting: 'harnesses.headless.maxTurns',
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

const AGENTS: Agent[] = [
  agent(OPUS, 'claude-headless-opus-5-high'),
  agent(SOL, 'codex-headless-gpt-6-1-sol-medium', { family: 'openai', harness: 'codex' }),
  agent(SONNET, 'claude-headless-sonnet-5-5-high'),
  agent(PERSON, 'claude-session-user-opus-5', { mode: 'user_session' }),
];

const SINGLE: EffectiveAssignment = {
  id: '00000000-0000-4000-8000-0000000000a1',
  agentId: OPUS,
  from: 'global',
  panelMemberIds: [],
};

const PANEL: EffectiveAssignment = { ...SINGLE, panelMemberIds: [SONNET, SOL] };

function renderEditor(props: Partial<Parameters<typeof StepEditor>[0]> = {}) {
  const onClose = vi.fn();
  render(
    <StepEditor
      activityType="design_review_l2"
      panelCapable
      scope="global"
      scopeId={null}
      agents={AGENTS}
      effective={SINGLE}
      level={null}
      onClose={onClose}
      {...props}
    />,
  );
  return { onClose };
}

function select(label: string): HTMLSelectElement {
  return screen.getByLabelText<HTMLSelectElement>(label);
}

function pick(label: string, value: string): void {
  fireEvent.change(select(label), { target: { value } });
}

function button(name: string): HTMLButtonElement {
  return screen.getByRole<HTMLButtonElement>('button', { name });
}

function memberLabels(): string[] {
  return screen.queryAllByText(/^Member \d$/).map((label) => label.textContent);
}

function save(): void {
  fireEvent.click(button('Save changes'));
}

describe('StepEditor — single agent or panel', () => {
  it('offers no choice on an activity that cannot have a panel, and sends no members', async () => {
    setAssignmentAction.mockResolvedValue({ error: null });
    const { onClose } = renderEditor({ panelCapable: false });
    expect(screen.queryByLabelText('Single agent or panel')).toBeNull();
    pick('Who works it', SOL);
    save();
    await waitFor(() => {
      expect(onClose).toHaveBeenCalledTimes(1);
    });
    expect(setAssignmentAction).toHaveBeenCalledWith({
      activityType: 'design_review_l2',
      agentId: SOL,
      scopeLevel: 'global',
      scopeId: null,
      assuranceLevel: null,
      panelMemberIds: [],
    });
  });

  it('opens on the row’s shape: one agent', () => {
    renderEditor();
    expect(select('Single agent or panel').value).toBe('single');
    expect(select('Who works it').value).toBe(OPUS);
    expect(memberLabels()).toEqual([]);
  });

  it('opens on the row’s shape: a panel, members in order and its consolidator', () => {
    renderEditor({ effective: PANEL });
    expect(select('Single agent or panel').value).toBe('panel');
    expect(memberLabels()).toEqual(['Member 1', 'Member 2']);
    expect(select('Member 1').value).toBe(SONNET);
    expect(select('Member 2').value).toBe(SOL);
    expect(select('Consolidator').value).toBe(OPUS);
    expect(screen.queryByLabelText('Who works it')).toBeNull();
  });

  it('switching to a panel shows two empty member slots and a consolidator', () => {
    renderEditor();
    pick('Single agent or panel', 'panel');
    expect(memberLabels()).toEqual(['Member 1', 'Member 2']);
    expect(select('Member 1').value).toBe('');
    expect(select('Consolidator').value).toBe('');
  });

  it('offers no person or session a seat', () => {
    renderEditor();
    pick('Single agent or panel', 'panel');
    const offered = [...select('Member 1').options].map((o) => o.value);
    expect(offered).toEqual(['', OPUS, SONNET, SOL]);
    // A single-agent row may still name one.
    pick('Single agent or panel', 'single');
    expect([...select('Who works it').options].map((o) => o.value)).toContain(PERSON);
  });
});

describe('StepEditor — the members, 2 to 4', () => {
  it('adds members up to four, then no more', () => {
    renderEditor({ effective: PANEL });
    expect(button('Add a member').disabled).toBe(false);
    fireEvent.click(button('Add a member'));
    fireEvent.click(button('Add a member'));
    expect(memberLabels()).toEqual(['Member 1', 'Member 2', 'Member 3', 'Member 4']);
    expect(button('Add a member').disabled).toBe(true);
  });

  it('removes members down to two, then no fewer', () => {
    renderEditor({ effective: PANEL });
    expect(button('Remove member 1').disabled).toBe(true);
    expect(button('Remove member 2').disabled).toBe(true);
    fireEvent.click(button('Add a member'));
    pick('Member 3', OPUS);
    expect(button('Remove member 1').disabled).toBe(false);
    // Removing the first moves the others up, each keeping its pick.
    fireEvent.click(button('Remove member 1'));
    expect(memberLabels()).toEqual(['Member 1', 'Member 2']);
    expect(select('Member 1').value).toBe(SOL);
    expect(select('Member 2').value).toBe(OPUS);
    expect(button('Remove member 1').disabled).toBe(true);
  });
});

describe('StepEditor — what Save sends', () => {
  it('a panel: the members in order, the consolidator as the agent', async () => {
    setAssignmentAction.mockResolvedValue({ error: null });
    const { onClose } = renderEditor();
    pick('Single agent or panel', 'panel');
    pick('Member 1', SOL);
    pick('Member 2', SONNET);
    fireEvent.click(button('Add a member'));
    pick('Member 3', OPUS);
    pick('Consolidator', OPUS);
    save();
    await waitFor(() => {
      expect(onClose).toHaveBeenCalledTimes(1);
    });
    expect(setAssignmentAction).toHaveBeenCalledWith({
      activityType: 'design_review_l2',
      agentId: OPUS,
      scopeLevel: 'global',
      scopeId: null,
      assuranceLevel: null,
      panelMemberIds: [SOL, SONNET, OPUS],
    });
  });

  it('one agent: no members, which takes a panel off the row', async () => {
    setAssignmentAction.mockResolvedValue({ error: null });
    const { onClose } = renderEditor({ effective: PANEL });
    pick('Single agent or panel', 'single');
    pick('Who works it', SOL);
    save();
    await waitFor(() => {
      expect(onClose).toHaveBeenCalledTimes(1);
    });
    expect(setAssignmentAction).toHaveBeenCalledWith(
      expect.objectContaining({ agentId: SOL, panelMemberIds: [] }),
    );
  });

  it('asks for every seat before sending a panel with one empty', () => {
    const { onClose } = renderEditor();
    pick('Single agent or panel', 'panel');
    pick('Member 1', SOL);
    pick('Consolidator', OPUS);
    save();
    expect(screen.getByRole('alert').textContent).toBe(
      'Pick an agent for every member and for the consolidator.',
    );
    expect(setAssignmentAction).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe('StepEditor — the API’s refusal', () => {
  it('shows the family rule’s sentence on a single L3 reviewer and stays open', async () => {
    const refusal =
      "At L3 the reviewer must be of a different model family from the producer: 'claude-headless-opus-5-high' and the producer are both anthropic.";
    setAssignmentAction.mockResolvedValue({ error: refusal });
    const { onClose } = renderEditor({ effective: SINGLE, level: 3 });
    save();
    expect((await screen.findByRole('alert')).textContent).toBe(refusal);
    expect(onClose).not.toHaveBeenCalled();
    expect(button('Save changes').disabled).toBe(false);
  });

  it('shows a panel refusal, and clears nothing when the level was moved', async () => {
    const refusal = 'A panel has at most 4 members; this one has 5.';
    setAssignmentAction.mockResolvedValue({ error: refusal });
    const { onClose } = renderEditor({ effective: PANEL });
    pick('Assurance level', '3');
    save();
    expect((await screen.findByRole('alert')).textContent).toBe(refusal);
    expect(clearAssignmentAction).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('a level move that saves clears the row it came from', async () => {
    setAssignmentAction.mockResolvedValue({ error: null });
    const { onClose } = renderEditor({ effective: PANEL });
    pick('Assurance level', '3');
    save();
    await waitFor(() => {
      expect(onClose).toHaveBeenCalledTimes(1);
    });
    expect(clearAssignmentAction).toHaveBeenCalledWith(PANEL.id);
    expect(setAssignmentAction).toHaveBeenCalledWith(
      expect.objectContaining({ assuranceLevel: 3, agentId: OPUS, panelMemberIds: [SONNET, SOL] }),
    );
  });
});

// "Clear this override" (moved from the web e2e `activities/spine.spec.ts`): offered only on the
// row set at the scope being edited — an inherited row is not this scope's to delete — and it
// clears that row and closes; the row then reads the level it inherits from (`SourceBadge.spec`
// "names the ancestor level in words").
describe('StepEditor — Clear this override', () => {
  const OVERRIDE: EffectiveAssignment = {
    ...SINGLE,
    id: '00000000-0000-4000-8000-0000000000b2',
    from: 'repository',
  };

  it('clears the row set at this scope, and closes', async () => {
    clearAssignmentAction.mockResolvedValue(null);
    const { onClose } = renderEditor({
      scope: 'repository',
      scopeId: 'repo-1',
      effective: OVERRIDE,
    });
    fireEvent.click(button('Clear this override'));
    await waitFor(() => {
      expect(onClose).toHaveBeenCalledTimes(1);
    });
    expect(clearAssignmentAction).toHaveBeenCalledWith(OVERRIDE.id);
    expect(setAssignmentAction).not.toHaveBeenCalled();
  });

  it('offers no Clear on a row inherited from global', () => {
    renderEditor({ scope: 'repository', scopeId: 'repo-1', effective: SINGLE });
    expect(screen.queryByRole('button', { name: 'Clear this override' })).toBeNull();
  });
});
