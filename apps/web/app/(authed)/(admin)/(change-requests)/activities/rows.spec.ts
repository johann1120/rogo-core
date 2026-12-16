import type { Activity, Agent, EffectiveAssignmentRow } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import { buildRows, DEFAULT_SORT, filterRows, sortRows } from './rows';

function activity(activityType: string, sortOrder: number): Activity {
  return {
    activityType,
    displayName: activityType.replaceAll('_', ' '),
    description: null,
    mode: 'agent',
    role: 'reviewer',
    outputShape: 'structured',
    stage: null,
    panelCapable: false,
    contextRequirements: [],
    promptTemplatePath: null,
    sortOrder,
    isActive: true,
    createdAt: '2026-01-01T00:00:00.000Z',
  };
}

function row(
  activityType: string,
  stage: EffectiveAssignmentRow['stage'],
  agentId: string | null = 'agent-1',
): EffectiveAssignmentRow {
  return {
    activityType,
    stage,
    effective: { id: `${activityType}-row`, agentId, from: 'global', panelMemberIds: [] },
    levels: [],
    chain: ['global'],
    toldAssuranceLevel: null,
  };
}

function agent(overrides: Partial<Agent> = {}): Agent {
  return {
    id: 'agent-1',
    name: 'dsh-headless-qwen3-8-27b-high',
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

// Two agents that differ on every field the computed name is built from, so
// a test filtering or sorting on one of them cannot accidentally match both.
const AGENTS = [
  agent({ name: 'claude-headless-sonnet-5' }),
  agent({
    id: 'agent-2',
    name: 'dsh-headless-qwen3-8-27b-high',
    harness: 'dsh',
    model: 'incoai/Qwen3.8-27B-Splash',
    modelLabel: 'qwen3-8-27b',
    effort: 'high',
  }),
];

function types(rows: readonly { activityType: string }[]): string[] {
  return rows.map((r) => r.activityType);
}

describe('buildRows', () => {
  it('is flat — one row per activity, no grouping', () => {
    const built = buildRows(
      [row('design_review_l1', 'design'), row('design_review_l2', 'design')],
      [activity('design_review_l1', 3), activity('design_review_l2', 4)],
      AGENTS,
      'global',
    );
    expect(built).toHaveLength(2);
  });

  it('materialises the activity type, run line and source for each row', () => {
    const [built] = buildRows(
      [row('solution_architect', 'design', 'agent-2')],
      [activity('solution_architect', 2)],
      AGENTS,
      'repository',
    );
    expect(built?.activityType).toBe('solution_architect');
    expect(built?.harness).toBe('dsh');
    expect(built?.sessionKind).toBe('headless');
    expect(built?.model).toBe('qwen3-8-27b');
    expect(built?.effort).toBe('high');
    expect(built?.source).toBe('from global');
  });

  it('leaves the run line blank for an unassigned activity', () => {
    const [built] = buildRows(
      [row('developer', 'implementation', null)],
      [activity('developer', 9)],
      AGENTS,
      'global',
    );
    expect(built?.harness).toBeNull();
    expect(built?.model).toBe('');
  });
});

describe('filterRows', () => {
  const built = buildRows(
    [row('design_review_l1', 'design', 'agent-2'), row('request_intake', 'intake', 'agent-1')],
    [activity('design_review_l1', 3), activity('request_intake', 0)],
    AGENTS,
    'global',
  );

  it('matches on the activity type', () => {
    expect(types(filterRows(built, 'design_review'))).toEqual(['design_review_l1']);
  });

  it('matches on the stage and on the run line', () => {
    expect(types(filterRows(built, 'intake'))).toEqual(['request_intake']);
    expect(types(filterRows(built, 'qwen'))).toEqual(['design_review_l1']);
  });

  it('requires every term, so a second word narrows', () => {
    expect(types(filterRows(built, 'design dsh'))).toEqual(['design_review_l1']);
    expect(filterRows(built, 'design claude')).toEqual([]);
  });

  it('returns everything for an empty query', () => {
    expect(filterRows(built, '   ')).toHaveLength(2);
  });
});

describe('sortRows', () => {
  const built = buildRows(
    [
      row('cr_closer', 'close', 'agent-1'),
      row('request_intake', 'intake', 'agent-2'),
      row('developer', 'implementation', null),
    ],
    [activity('cr_closer', 30), activity('request_intake', 0), activity('developer', 15)],
    AGENTS,
    'global',
  );

  it('defaults to pipeline order, not alphabetical', () => {
    expect(types(sortRows(built, DEFAULT_SORT))).toEqual([
      'request_intake',
      'developer',
      'cr_closer',
    ]);
  });

  it('reverses pipeline order on desc', () => {
    expect(types(sortRows(built, { key: 'pipeline', dir: 'desc' }))).toEqual([
      'cr_closer',
      'developer',
      'request_intake',
    ]);
  });

  it('sorts the stage column by pipeline position, never by the alphabet', () => {
    expect(types(sortRows(built, { key: 'stage', dir: 'asc' }))).toEqual([
      'request_intake',
      'developer',
      'cr_closer',
    ]);
  });

  it('sorts a text column alphabetically', () => {
    expect(types(sortRows(built, { key: 'type', dir: 'asc' }))).toEqual([
      'cr_closer',
      'developer',
      'request_intake',
    ]);
  });

  it('sinks blank values to the bottom in both directions', () => {
    expect(types(sortRows(built, { key: 'harness', dir: 'asc' })).at(-1)).toBe('developer');
    expect(types(sortRows(built, { key: 'harness', dir: 'desc' })).at(-1)).toBe('developer');
  });
});

// An assignment keyed on an assurance level runs a different agent depending
// on what the design triage resolved, and one line can only state one of
// them. The API hands over the keyed answers; these are the extra lines.
function levelled(): EffectiveAssignmentRow {
  return {
    ...row('solution_architect', 'design', 'agent-2'),
    levels: [
      {
        level: 3,
        effective: { id: 'architect-l3', agentId: 'agent-1', from: 'global', panelMemberIds: [] },
      },
    ],
  };
}

describe('buildRows — assurance levels', () => {
  it('gives a level-keyed assignment its own line, under the every-level one', () => {
    const built = buildRows([levelled()], [activity('solution_architect', 2)], AGENTS, 'global');
    expect(built.map((r) => r.levelLabel)).toEqual(['every level', 'L3']);
    expect(built.map((r) => r.key)).toEqual(['solution_architect', 'solution_architect@L3']);
  });

  it('derives the level line’s run cells from ITS agent, not the base row’s', () => {
    const built = buildRows([levelled()], [activity('solution_architect', 2)], AGENTS, 'global');
    expect(built[0]?.harness).toBe('dsh');
    expect(built[1]?.harness).toBe('claude');
  });

  it('filtering on the level keeps only the escalated lines', () => {
    const built = buildRows([levelled()], [activity('solution_architect', 2)], AGENTS, 'global');
    expect(filterRows(built, 'l3').map((r) => r.levelLabel)).toEqual(['L3']);
  });

  // At CR scope the triage has already resolved a level, so there is one
  // answer — and the line says which level's answer it is rather than
  // claiming to hold at every level.
  it('reports the told level on the single line at change-request scope', () => {
    const told: EffectiveAssignmentRow = {
      ...row('solution_architect', 'design', 'agent-1'),
      toldAssuranceLevel: 3,
    };
    const built = buildRows([told], [activity('solution_architect', 2)], AGENTS, 'change_request');
    expect(built).toHaveLength(1);
    expect(built[0]?.levelLabel).toBe('L3');
    expect(built[0]?.level).toBe(3);
  });

  it('keeps an activity’s lines together, the every-level one first', () => {
    const built = buildRows(
      [
        {
          ...row('solution_architect', 'design', 'agent-2'),
          levels: [
            {
              level: 1,
              effective: { id: 'l1', agentId: 'agent-1', from: 'global', panelMemberIds: [] },
            },
            {
              level: 3,
              effective: { id: 'l3', agentId: 'agent-1', from: 'global', panelMemberIds: [] },
            },
          ],
        },
      ],
      [activity('solution_architect', 2)],
      AGENTS,
      'global',
    );
    expect(sortRows(built, DEFAULT_SORT).map((r) => r.levelLabel)).toEqual([
      'every level',
      'L1',
      'L3',
    ]);
  });
});

// A row with two or more members is a panel and its agent the consolidator
// (_plans/review-panels.md, 6.1): the line names the members in order, then
// the consolidator, by the agents' own names.
function paneled(memberIds: string[], consolidator: string | null): EffectiveAssignmentRow {
  return {
    ...row('design_review_l2', 'design', consolidator),
    effective: {
      id: 'design_review_l2-row',
      agentId: consolidator,
      from: 'global',
      panelMemberIds: memberIds,
    },
  };
}

describe('buildRows — a panel', () => {
  it('names each seat by model · effort, members in order, then the consolidator', () => {
    const [built] = buildRows(
      [paneled(['agent-2', 'agent-1'], 'agent-1')],
      [{ ...activity('design_review_l2', 4), panelCapable: true }],
      AGENTS,
      'global',
    );
    expect(built?.panel?.members.map((seat) => seat.name)).toEqual([
      'dsh-headless-qwen3-8-27b-high',
      'claude-headless-sonnet-5',
    ]);
    expect(built?.panel?.consolidator.name).toBe('claude-headless-sonnet-5');
    for (const seat of [...(built?.panel?.members ?? []), built?.panel?.consolidator]) {
      expect(seat?.label).not.toBe(seat?.name);
    }
    expect(built?.panelCapable).toBe(true);
    // The run cells are the consolidator's.
    expect(built?.harness).toBe('claude');
  });

  it('has no panel words on a single-agent row', () => {
    const [built] = buildRows(
      [row('design_review_l2', 'design', 'agent-1')],
      [activity('design_review_l2', 4)],
      AGENTS,
      'global',
    );
    expect(built?.panel).toBeNull();
    expect(built?.panelCapable).toBe(false);
  });

  it('names an agent the page no longer has rather than dropping it', () => {
    const [built] = buildRows(
      [paneled(['agent-1', 'gone'], 'agent-1')],
      [activity('design_review_l2', 4)],
      AGENTS,
      'global',
    );
    expect(built?.panel?.members.map((seat) => seat.label)[1]).toBe('unknown agent');
  });

  it('is found by the filter', () => {
    const built = buildRows(
      [paneled(['agent-2', 'agent-1'], 'agent-1'), row('cr_closer', 'close', 'agent-1')],
      [activity('design_review_l2', 4), activity('cr_closer', 30)],
      AGENTS,
      'global',
    );
    expect(types(filterRows(built, 'panel'))).toEqual(['design_review_l2']);
  });
});

// "I wanted those together" — an activity's every-level line and its L3 line
// are ONE thing on screen, the step and the exception to it. A sort that
// moved lines rather than activities put the architect's L3 line rows away
// from the architect, which is what made a level read as an unrelated
// activity in the first place.
describe('sortRows — an activity’s lines travel together', () => {
  const built = buildRows(
    [levelled(), row('cr_closer', 'close', 'agent-1')],
    [activity('solution_architect', 2), activity('cr_closer', 30)],
    AGENTS,
    'global',
  );

  it('keeps the level line under its activity through any sort', () => {
    for (const key of ['activity', 'type', 'stage', 'harness', 'assurance'] as const) {
      for (const dir of ['asc', 'desc'] as const) {
        const keys = sortRows(built, { key, dir }).map((r) => r.key);
        const base = keys.indexOf('solution_architect');
        expect(keys[base + 1]).toBe('solution_architect@L3');
      }
    }
  });

  it('marks the level line as a continuation, so it repeats no activity cells', () => {
    const [base, variant] = sortRows(built, DEFAULT_SORT);
    expect(base?.isVariant).toBe(false);
    expect(variant?.isVariant).toBe(true);
  });
});
