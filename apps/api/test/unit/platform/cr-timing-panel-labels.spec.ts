// `cr:timing` on a review panel (_plans/review-panels.md 5.3): a member's row says `[m1]`, the
// consolidator's `[consolidate]`, each with the agent it ran on, so the panel's runs — one
// activity type, one step, one cycle — read as different rows; and the label columns widen to
// hold them instead of running into the next column.

import { describe, expect, it } from 'vitest';

import type { TimingReport, TimingRow } from '../../../scripts/cr-timing.js';
import {
  activityLabel,
  costTotalsOf,
  panelSeatOf,
  renderTiming,
  timingLabel,
} from '../../../scripts/cr-timing.js';

function row(overrides: Partial<TimingRow> = {}): TimingRow {
  return {
    activityType: 'design_review_l2',
    phase: null,
    cycle: 1,
    status: 'success',
    seeded: false,
    attemptNumber: 1,
    startedAt: new Date('2026-10-10T12:00:00Z'),
    completedAt: new Date('2026-10-10T12:04:00Z'),
    wallMs: 240_000,
    agentMs: 200_000,
    turns: 6,
    submits: 1,
    rejected: 0,
    rejection: null,
    submitAttempts: null,
    followUps: 0,
    upstreamRetries: 0,
    followUpChecks: [],
    errorMessage: null,
    sessionPath: null,
    attempt: {
      contextMs: null,
      agentLoopMs: null,
      deliverMs: null,
      trigger: null,
      attemptOfStep: null,
      deploySha: null,
      captureReady: false,
    },
    toolsPerTurn: 1,
    tokensInput: 50_000,
    tokensOutput: 2000,
    requests: null,
    ...overrides,
  };
}

function report(rows: TimingRow[]): TimingReport {
  return {
    crNumber: 7,
    crId: '11111111-2222-3333-4444-555555555555',
    title: 'Record payments',
    crStatus: 'completed',
    rows,
    totalWallMs: 240_000,
    criticalPathMs: 240_000,
    agentLoopMs: 200_000,
    totalTokensInput: 0,
    totalTokensOutput: 0,
    slowest: null,
    resubmitted: [],
    rejections: {
      total: 0,
      schema: 0,
      whollyCosmetic: 0,
      mixed: 0,
      gate: 0,
      cappedPaths: [],
      unmeasuredActivities: 0,
    },
    prefill: [],
    prefillUserMessageBytes: 0,
    prefillSystemPromptBytes: 0,
    prefillOutputSchemaBytes: 0,
    prefillRuns: 0,
    requests: null,
    plan: null,
    cost: costTotalsOf(rows),
  };
}

const M1 = row({
  panel: { role: 'member', key: 'm1' },
  agentName: 'claude-headless-opus-high',
});
const M2 = row({ panel: { role: 'member', key: 'm2' }, agentName: 'codex-headless-sol-medium' });
const CONSOLIDATOR = row({
  panel: { role: 'consolidator' },
  agentName: 'claude-headless-opus-high',
});

describe('the seat a record names', () => {
  it('reads a member by its key and the consolidator; anything else is no panel', () => {
    expect(panelSeatOf({ panel: { role: 'member', key: 'm2' } })).toEqual({
      role: 'member',
      key: 'm2',
    });
    expect(
      panelSeatOf({ panel: { role: 'consolidator', keys: ['m1', 'm2'], memberRecordIds: [] } }),
    ).toEqual({ role: 'consolidator' });
    expect(panelSeatOf({ panel: { role: 'member' } })).toEqual({ role: 'member', key: '?' });
    expect(panelSeatOf({ stepKey: 'default-cr-3--design_review_l2/cycle-1' })).toBeNull();
    expect(panelSeatOf({ panel: null })).toBeNull();
    expect(panelSeatOf(null)).toBeNull();
    expect(panelSeatOf('member')).toBeNull();
  });
});

describe('a row’s label', () => {
  it('a member: its key and agent; the consolidator: [consolidate] and its agent', () => {
    expect(timingLabel(M1)).toBe('design_review_l2 [m1] claude-headless-opus-high');
    expect(timingLabel(CONSOLIDATOR)).toBe(
      'design_review_l2 [consolidate] claude-headless-opus-high',
    );
  });

  it('a seat whose agent is not known keeps the seat', () => {
    expect(timingLabel(row({ panel: { role: 'member', key: 'm3' }, agentName: null }))).toBe(
      'design_review_l2 [m3]',
    );
  });

  it('a single agent’s row is its activity type, as before', () => {
    expect(timingLabel(row())).toBe('design_review_l2');
    expect(timingLabel(row({ panel: null, agentName: 'ignored-off-a-panel' }))).toBe(
      'design_review_l2',
    );
  });

  it('the block label puts phase and cycle first, the seat and agent after', () => {
    expect(activityLabel({ ...M2, phase: 2, cycle: 3, activityType: 'code_review_l2' })).toBe(
      'code_review_l2 p2 c3 [m2] codex-headless-sol-medium',
    );
    expect(activityLabel(row({ phase: 1, cycle: 1, activityType: 'developer' }))).toBe(
      'developer p1',
    );
  });
});

describe('the activity table over a panel', () => {
  it('widens its label column so every column still lines up', () => {
    const rendered = renderTiming(
      report([M1, M2, CONSOLIDATOR, row({ activityType: 'developer' })]),
    );
    const [header, , ...rest] = rendered.split('\n');
    const body = rest.slice(0, 4);
    const phaseAt = header?.indexOf('phase') ?? -1;
    expect(phaseAt).toBe('design_review_l2 [consolidate] claude-headless-opus-high'.length + 2);
    for (const line of body) expect(line.slice(phaseAt, phaseAt + 1)).toBe('–');
    expect(body[0]?.startsWith('design_review_l2 [m1] claude-headless-opus-high ')).toBe(true);
    expect(body[2]?.startsWith('design_review_l2 [consolidate] ')).toBe(true);
  });

  it('keeps today’s width when no label needs more', () => {
    const [header] = renderTiming(report([row({ activityType: 'developer' })])).split('\n');
    expect(header?.indexOf('phase')).toBe(28);
  });
});
