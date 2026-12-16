// design-review-convergence 1.5 — `cr:timing`'s `submits` and `rejected`
// columns, and the last refusal's text, count submits with the executor's
// matcher (`isSubmitCall`, via `isAnySubmitCall`) rather than a list of exact
// wire names in SQL. The store aggregates per (activity, tool name); which
// names are submits is decided here.

import { describe, expect, it } from 'vitest';

import {
  callsSubmit,
  isAnySubmitCall,
  lastRejectionsOf,
  type RejectedCallText,
  SUBMIT_TOOL_WIRE_NAMES,
  toolStatsOf,
} from '../../../src/change-requests/core/timing/timing-report.js';

describe('isAnySubmitCall', () => {
  it('matches every registered submit by its wire name, dotted form, and bare name', () => {
    for (const wire of SUBMIT_TOOL_WIRE_NAMES) {
      const [, server, tool] = /^mcp__(.+)__([^_].*)$/.exec(wire) ?? [];
      expect(tool, wire).toBeDefined();
      expect(isAnySubmitCall(wire), wire).toBe(true);
      expect(isAnySubmitCall(`mcp.${String(server)}.${String(tool)}`), wire).toBe(true);
      expect(isAnySubmitCall(String(tool)), wire).toBe(true);
    }
  });

  it('matches no other tool', () => {
    expect(isAnySubmitCall('mcp.rogo_solution_design.resubmit_design')).toBe(false);
    expect(isAnySubmitCall('mcp__rogo_x__submit_finding')).toBe(false);
    expect(isAnySubmitCall('read_file')).toBe(false);
    expect(isAnySubmitCall(null)).toBe(false);
  });

  it('is what callsSubmit asks', () => {
    expect(callsSubmit(['read_file', 'mcp.rogo_design_review.submit_design_review'])).toBe(true);
    expect(callsSubmit(['mcp.rogo_x.resubmit_design'])).toBe(false);
  });
});

describe('toolStatsOf', () => {
  it('counts dotted (Codex) submit names in submits and rejected', () => {
    const stats = toolStatsOf([
      { activityRecordId: 'rec-codex', name: 'read_file', calls: 12, rejected: 1 },
      {
        activityRecordId: 'rec-codex',
        name: 'mcp.rogo_design_review.submit_design_review',
        calls: 6,
        rejected: 5,
      },
      { activityRecordId: 'rec-claude', name: 'Read', calls: 3, rejected: 0 },
      {
        activityRecordId: 'rec-claude',
        name: 'mcp__rogo_design_review__submit_design_review',
        calls: 2,
        rejected: 1,
      },
      // The bare name, as CR-3's triages first called it.
      { activityRecordId: 'rec-dsh', name: 'submit_design_triage', calls: 1, rejected: 1 },
      { activityRecordId: 'rec-dsh', name: null, calls: 1, rejected: 0 },
    ]);
    expect(stats.get('rec-codex')).toEqual({ calls: 18, submits: 6, rejected: 5 });
    expect(stats.get('rec-claude')).toEqual({ calls: 5, submits: 2, rejected: 1 });
    expect(stats.get('rec-dsh')).toEqual({ calls: 2, submits: 1, rejected: 1 });
  });

  it('does not count a tool whose name merely ends in a submit tool', () => {
    const stats = toolStatsOf([
      {
        activityRecordId: 'rec-1',
        name: 'mcp.rogo_solution_design.resubmit_design',
        calls: 3,
        rejected: 3,
      },
    ]);
    expect(stats.get('rec-1')).toEqual({ calls: 3, submits: 0, rejected: 0 });
  });
});

const row = (overrides: Partial<RejectedCallText>): RejectedCallText => ({
  activityRecordId: 'rec-1',
  name: 'mcp.rogo_design_review.submit_design_review',
  turnIndex: 1,
  callIndex: 1,
  resultSummary: 'refused',
  ...overrides,
});

describe('lastRejectionsOf', () => {
  it('keeps the last refused submit by turn, then call position, dotted names included', () => {
    const last = lastRejectionsOf([
      row({ turnIndex: 2, callIndex: 1, resultSummary: 'second turn, first call' }),
      row({ turnIndex: 2, callIndex: 3, resultSummary: 'second turn, third call' }),
      row({
        name: 'mcp__rogo_design_review__submit_design_review',
        turnIndex: 1,
        callIndex: 9,
        resultSummary: 'first turn',
      }),
      // A later refusal of a tool that is not a submit is not the answer.
      row({ name: 'read_file', turnIndex: 5, resultSummary: 'ENOENT' }),
      row({ activityRecordId: 'rec-2', name: 'submit_design', resultSummary: 'bare' }),
    ]);
    expect(last).toEqual(
      new Map([
        ['rec-1', 'second turn, third call'],
        ['rec-2', 'bare'],
      ]),
    );
  });

  it('has no entry for an activity whose only refusals are other tools', () => {
    expect(lastRejectionsOf([row({ name: 'mcp.rogo_x.resubmit_design' })]).size).toBe(0);
  });
});
