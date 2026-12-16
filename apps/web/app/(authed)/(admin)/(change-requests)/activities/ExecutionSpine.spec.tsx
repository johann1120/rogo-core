// @vitest-environment jsdom
// One flat table of activities — no stage bands and no review families. The
// activity type is its own column, every header sorts, and one filter box
// narrows the list. An activity with a level-keyed assignment is one BLOCK of
// two lines, and the two travel together through every sort.

import type {
  Activity,
  Agent,
  EffectiveAssignment,
  EffectiveAssignmentRow,
} from '@rogo/api-schemas';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

// StepEditor pulls in the `'use server'` actions module (imports
// `server-only`), which throws under Vitest's module graph even though
// Next's bundler handles it fine — same reasoning as StepRow.spec.tsx.
vi.mock('./StepEditor', () => ({
  StepEditor: () => <div data-testid="step-editor" />,
}));

// "Apply the default policy" (the page header's `ApplyDefaults`) reaches the
// actions module too — same `server-only` problem, same treatment.
const applyGlobalDefaults = vi.fn(() => Promise.resolve({ created: [] as string[] }));
vi.mock('./actions', () => ({
  applyGlobalDefaultsAction: () => applyGlobalDefaults(),
}));

import { ApplyDefaults } from './ApplyDefaults';
import { ExecutionSpine } from './ExecutionSpine';

afterEach(cleanup);

function activity(activityType: string, sortOrder: number, stage: Activity['stage']): Activity {
  return {
    activityType,
    displayName: activityType.replaceAll('_', ' '),
    description: null,
    mode: 'agent',
    role: 'reviewer',
    outputShape: 'structured',
    stage,
    panelCapable: false,
    contextRequirements: [],
    promptTemplatePath: null,
    sortOrder,
    isActive: true,
    createdAt: '2026-01-01T00:00:00.000Z',
  };
}

function effective(agentId: string | null): EffectiveAssignment {
  return { id: 'row-1', agentId, from: 'global', panelMemberIds: [] };
}

function row(
  activityType: string,
  stage: EffectiveAssignmentRow['stage'],
  agentId: string | null,
): EffectiveAssignmentRow {
  return {
    activityType,
    stage,
    effective: effective(agentId),
    levels: [],
    chain: ['global'],
    toldAssuranceLevel: null,
  };
}

function agent(id: string, name: string): Agent {
  return {
    id,
    name,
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
  };
}

const ACTIVITIES = [
  activity('request_intake', 0, 'intake'),
  activity('design_review_l1', 3, 'design'),
  activity('developer', 9, 'implementation'),
];

const ROWS = [
  row('developer', 'implementation', 'agent-2'),
  row('request_intake', 'intake', 'agent-1'),
  row('design_review_l1', 'design', 'agent-1'),
];

function renderSpine() {
  render(
    <ExecutionSpine
      rows={ROWS}
      activities={ACTIVITIES}
      agents={[agent('agent-1', 'claude'), agent('agent-2', 'dsh')]}
      scope="global"
      scopeId={null}
    />,
  );
}

// The activity named by each body row, in render order.
function renderedOrder(): string[] {
  return screen
    .getAllByRole('row')
    .slice(1)
    .map((tr) => within(tr).getAllByRole('cell')[0]?.textContent ?? '');
}

describe('ExecutionSpine — flat table', () => {
  it('renders one table, with every activity as a row of its own', () => {
    renderSpine();
    expect(screen.getAllByRole('table')).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: 'Change' })).toHaveLength(3);
    expect(screen.getByText('design_review_l1')).toBeTruthy();
  });

  it('starts in pipeline order regardless of the order the rows arrived in', () => {
    renderSpine();
    expect(renderedOrder()).toEqual(['request intake', 'design review l1', 'developer']);
  });

  it('sorts by a column on click and flips direction on a second click', () => {
    renderSpine();
    const header = screen.getByRole('button', { name: /^Type/ });
    fireEvent.click(header);
    expect(renderedOrder()).toEqual(['design review l1', 'developer', 'request intake']);
    fireEvent.click(header);
    expect(renderedOrder()).toEqual(['request intake', 'developer', 'design review l1']);
  });

  it('offers a way back to pipeline order once a column is sorted', () => {
    renderSpine();
    expect(screen.queryByRole('button', { name: 'Pipeline order' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^Type/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Pipeline order' }));
    expect(renderedOrder()).toEqual(['request intake', 'design review l1', 'developer']);
  });

  it('opens at most one editor at a time', () => {
    renderSpine();
    const [first, second] = screen.getAllByRole('button', { name: 'Change' });
    // Narrowed by a real check, not an assertion: the fixture is meant to
    // render at least two lines, and a fixture that stopped doing so should
    // fail here by name rather than crash on an undefined click target.
    if (!first || !second) throw new Error('expected at least two Change buttons');
    fireEvent.click(first);
    expect(screen.getAllByTestId('step-editor')).toHaveLength(1);
    fireEvent.click(second);
    expect(screen.getAllByTestId('step-editor')).toHaveLength(1);
  });
});

describe('ExecutionSpine — filtering', () => {
  it('narrows to matching rows and says how many are left', () => {
    renderSpine();
    fireEvent.change(screen.getByLabelText('Filter activities'), {
      target: { value: 'design' },
    });
    expect(renderedOrder()).toEqual(['design review l1']);
    expect(screen.getByText('1 of 3 activities')).toBeTruthy();
  });

  it('says so when nothing matches', () => {
    renderSpine();
    fireEvent.change(screen.getByLabelText('Filter activities'), {
      target: { value: 'nothing-here' },
    });
    expect(screen.getByText(/Nothing matches/)).toBeTruthy();
  });
});

// system-processing-status Phase 2 — an activity with no global row is what
// makes the system `down`, and one click has to be able to fix all of them.
describe('ExecutionSpine — unassigned activities at global scope', () => {
  const UNASSIGNED: EffectiveAssignmentRow[] = [
    { ...row('request_intake', 'intake', null), effective: null },
    { ...row('design_review_l1', 'design', null), effective: null },
    row('developer', 'implementation', 'agent-2'),
  ];

  function renderUnassigned(scope: 'global' | 'repository') {
    render(
      <ExecutionSpine
        rows={UNASSIGNED}
        activities={ACTIVITIES}
        agents={[agent('agent-1', 'claude'), agent('agent-2', 'dsh')]}
        scope={scope}
        scopeId={scope === 'global' ? null : 'repo-1'}
      />,
    );
  }

  // The action that fills them all is the page header's (`ApplyDefaults`,
  // _plans/ui-consistency-pass.md); the table only says why it is there.
  it('counts them and points at the action that fills them all', () => {
    renderUnassigned('global');
    expect(screen.getByRole('status').textContent).toMatch(
      /2 activities have no global assignment.*Apply the default policy, top right/,
    );
  });

  it('says it is applying while the header call runs, and says a refusal', async () => {
    let refuse: ((error: Error) => void) | undefined;
    applyGlobalDefaults.mockImplementationOnce(
      () =>
        new Promise<{ created: string[] }>((_resolve, reject) => {
          refuse = reject;
        }),
    );
    render(<ApplyDefaults />);
    fireEvent.click(screen.getByRole('button', { name: 'Apply the default policy' }));
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Applying…' }).disabled).toBe(
      true,
    );
    await act(async () => {
      refuse?.(new Error('no default agent for review'));
      await Promise.resolve();
    });
    expect((await screen.findByRole('alert')).textContent).toBe('no default agent for review');
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: 'Apply the default policy' }).disabled,
    ).toBe(false);
  });

  it('says nothing when every activity has one', () => {
    render(
      <ExecutionSpine
        rows={ROWS}
        activities={ACTIVITIES}
        agents={[agent('agent-1', 'claude'), agent('agent-2', 'dsh')]}
        scope="global"
        scopeId={null}
      />,
    );
    expect(screen.queryByText(/no global assignment/)).toBeNull();
  });

  // Below global an empty cell means "inherited from nowhere yet", not "the
  // system cannot work" — and the default policy only ever writes global rows.
  it('stays out of the way at a narrower scope', () => {
    renderUnassigned('repository');
    expect(screen.queryByText(/no global assignment/)).toBeNull();
  });
});
