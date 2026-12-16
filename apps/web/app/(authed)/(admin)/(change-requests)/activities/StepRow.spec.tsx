// @vitest-environment jsdom
// Phase 5 — a CR-level step with a completed record on this CR renders
// locked (no Change button, no editor row, "ran"/"completed" in place of the
// source badge); everything else stays the normal editable row.

import type { Agent, EffectiveAssignmentRow } from '@rogo/api-schemas';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

// StepEditor pulls in the `'use server'` actions module, which imports
// `server-only` — fine under Next's bundler, but a bare throw under Vitest.
// The editor's own behaviour is covered elsewhere; here only its presence
// (open, editable) vs. absence (locked, or closed) matters.
vi.mock('./StepEditor', () => ({
  StepEditor: () => <div data-testid="step-editor" />,
}));

import type { ActivityRow } from './rows';
import { type LockedRun, StepRow } from './StepRow';

afterEach(cleanup);

function agent(overrides: Partial<Agent> = {}): Agent {
  return {
    id: 'agent-1',
    name: 'Solution Architect',
    description: null,
    type: 'model',
    family: 'anthropic',
    harness: 'claude_code',
    model: 'claude-sonnet-5',
    mode: 'headless',
    effort: null,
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

function row(overrides: Partial<EffectiveAssignmentRow> = {}): EffectiveAssignmentRow {
  return {
    activityType: 'solution_architect',
    stage: 'design',
    effective: { id: 'row-1', agentId: 'agent-1', from: 'global', panelMemberIds: [] },
    levels: [],
    chain: ['global'],
    toldAssuranceLevel: null,
    ...overrides,
  };
}

// One `ActivityRow` — the shape `buildRows` hands the table, with the who
// word and the run line's cells already derived (rows.ts), so the row renders
// exactly what the grid does.
function item(overrides: Partial<ActivityRow> = {}): ActivityRow {
  return {
    key: 'solution_architect',
    activityType: 'solution_architect',
    displayName: 'Solution architect',
    stage: 'design',
    sortOrder: 0,
    row: row(),
    effective: row().effective,
    level: null,
    levelLabel: 'every level',
    isVariant: false,
    panelCapable: false,
    agent: agent(),
    panel: null,
    harness: 'claude',
    sessionKind: 'headless',
    model: 'sonnet-5',
    effort: null,
    source: 'Global default',
    haystack: 'solution architect claude headless sonnet-5',
    ...overrides,
  };
}

function renderRow(props: Partial<Parameters<typeof StepRow>[0]> = {}) {
  const onToggle = vi.fn();
  render(
    <table>
      <tbody>
        <StepRow
          item={item()}
          agents={[agent()]}
          scope="global"
          scopeId={null}
          isOpen={false}
          onToggle={onToggle}
          {...props}
        />
      </tbody>
    </table>,
  );
  return { onToggle };
}

describe('StepRow — editable (no locked run)', () => {
  it('shows a Change button and no run-summary cells', () => {
    renderRow();
    expect(screen.getByRole('button', { name: 'Change' })).toBeTruthy();
  });

  it('renders the activity type and stage as their own cells', () => {
    renderRow();
    expect(screen.getByText('solution_architect')).toBeTruthy();
    expect(screen.getByText('Design')).toBeTruthy();
  });

  it('opens the editor row on Change and flips the button to Cancel', () => {
    const { onToggle } = renderRow({ isOpen: true });
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeTruthy();
    expect(screen.getByTestId('step-editor')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onToggle).toHaveBeenCalledTimes(1);
  });
});

describe('StepRow — locked (completed record on this CR)', () => {
  const locked: LockedRun = {
    agentName: 'Solution Architect',
    completedAt: '2026-09-08T14:30:00.000Z',
    harness: null,
    model: null,
    effort: null,
  };

  it('renders the agent name and "completed <time>" instead of the source badge', () => {
    renderRow({ locked });
    expect(screen.getByText('Solution Architect')).toBeTruthy();
    expect(screen.getByText(/^completed /)).toBeTruthy();
  });

  it('lines the recorded run up with the harness/model/effort columns when it has one', () => {
    renderRow({ locked: { ...locked, harness: 'dsh', model: 'qwen3-8-27b', effort: 'high' } });
    expect(screen.getByText('dsh')).toBeTruthy();
    expect(screen.getByText('qwen3-8-27b')).toBeTruthy();
    expect(screen.getByText('high')).toBeTruthy();
    expect(screen.queryByText('Solution Architect')).toBeNull();
  });

  it('renders "ran" when the completion time is unknown', () => {
    renderRow({ locked: { ...locked, completedAt: null } });
    expect(screen.getByText('ran')).toBeTruthy();
  });

  it('has no Change button', () => {
    renderRow({ locked });
    expect(screen.queryByRole('button', { name: 'Change' })).toBeNull();
  });

  it('never opens the editor row, even when isOpen is true', () => {
    renderRow({ locked, isOpen: true });
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
    expect(screen.queryByTestId('step-editor')).toBeNull();
  });
});

// A panel row (_plans/review-panels.md, 6.1): the run cells describe the
// consolidator, and the line under them names the members and who merges them.
describe('StepRow — a panel', () => {
  const claude = { label: 'claude-opus-5-5 · medium', name: 'claude-headless-opus-5-5-medium' };
  const gpt = { label: 'gpt-6.1-sol · medium', name: 'codex-headless-gpt-6-1-sol-medium' };
  const panel = { members: [claude, gpt], consolidator: claude };

  it('names the members and the consolidator under the run cells', () => {
    renderRow({ item: item({ panel }) });
    expect(screen.getByText('Panel')).toBeTruthy();
    expect(screen.getAllByText('claude-opus-5-5 · medium')).toHaveLength(2);
    expect(screen.getByText('gpt-6.1-sol · medium').getAttribute('title')).toBe(gpt.name);
    expect(screen.getByText('consolidated by')).toBeTruthy();
    // The run cells stay, and are the consolidator's.
    expect(screen.getByText('claude-sonnet-5')).toBeTruthy();
  });

  it('says nothing of a panel on a single-agent row', () => {
    renderRow();
    expect(screen.queryByText('consolidated by')).toBeNull();
  });

  it('leaves the panel line off a locked row, which shows what ran instead', () => {
    renderRow({
      item: item({ panel }),
      locked: {
        agentName: 'Solution Architect',
        completedAt: null,
        harness: null,
        model: null,
        effort: null,
      },
    });
    expect(screen.queryByText('consolidated by')).toBeNull();
  });
});

describe('StepRow — the assurance-level cell', () => {
  it('says `every level` quietly when the assignment holds whatever the triage resolves', () => {
    renderRow({ item: item() });
    expect(screen.getByText('every level')).toBeTruthy();
  });

  // The keyed line is the exception the operator came to see. A chip reading
  // `L3` with no reason attached is the bug that started this: the page said
  // dsh and the request opened a Claude session, and nothing closed the gap.
  it('chips the level AND says what makes it apply', () => {
    renderRow({ item: item({ level: 3, levelLabel: 'L3', key: 'solution_architect@L3' }) });
    expect(screen.getByText('L3')).toBeTruthy();
    expect(
      screen.getByText(
        'when the change opens a one-way door, migrates data, or lands in an area that demands full rigor',
      ),
    ).toBeTruthy();
  });
});
