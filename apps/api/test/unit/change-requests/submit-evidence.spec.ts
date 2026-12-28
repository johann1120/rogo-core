// design-review-convergence 1.4 — `isSubmitCall` is the one definition of "a
// submit call", whatever separator the harness prefixes the tool with: CR-5's
// Codex reviewers recorded `mcp.rogo_design_review.submit_design_review`, read
// as no submit at all, and were nudged to call a tool they had called.

import { describe, expect, it } from 'vitest';

import type { CapturedTurn } from '../../../src/agent-execution/core/domain/agent.js';
import {
  isSubmitCall,
  NO_SUBMITS,
  submitEvidenceOf,
} from '../../../src/change-requests/core/domain/submit-evidence.js';

const SUBMIT = 'submit_design_review';

function turn(calls: { name: string; isError?: boolean; resultSummary?: string }[]): CapturedTurn {
  return {
    index: 1,
    textBytes: 0,
    startedAt: '2026-10-15T00:00:00Z',
    endedAt: '2026-10-15T00:00:00Z',
    toolCalls: calls.map((call, i) => ({ toolUseId: `t${String(i)}`, input: {}, ...call })),
  };
}

describe('isSubmitCall', () => {
  it('matches the bare tool, and a `__` or `.` separator followed by the exact tool', () => {
    expect(isSubmitCall(`repository: ${SUBMIT}`, SUBMIT)).toBe(true);
    expect(isSubmitCall(SUBMIT, SUBMIT)).toBe(true);
    expect(isSubmitCall(`mcp__rogo_design_review__${SUBMIT}`, SUBMIT)).toBe(true);
    expect(isSubmitCall(`mcp.rogo_design_review.${SUBMIT}`, SUBMIT)).toBe(true);
    // A harness that prefixes the wire name again.
    expect(isSubmitCall(`mcp__outer__mcp__rogo_design_review__${SUBMIT}`, SUBMIT)).toBe(true);
  });

  it('matches nothing else', () => {
    expect(isSubmitCall('mcp__rogo_solution_design__resubmit_design', 'submit_design')).toBe(false);
    expect(isSubmitCall('mcp.rogo_solution_design.resubmit_design', 'submit_design')).toBe(false);
    expect(isSubmitCall('resubmit_design', 'submit_design')).toBe(false);
    expect(isSubmitCall(`mcp__rogo_design_review__${SUBMIT}_v2`, SUBMIT)).toBe(false);
    expect(isSubmitCall(`mcp-rogo_design_review-${SUBMIT}`, SUBMIT)).toBe(false);
    expect(isSubmitCall('read_file', SUBMIT)).toBe(false);
  });
});

describe('submitEvidenceOf', () => {
  it('counts a dotted (Codex) submit as a submit', () => {
    const turns = [
      turn([
        { name: 'read_file' },
        {
          name: `mcp.rogo_design_review.${SUBMIT}`,
          isError: true,
          resultSummary: 'rows: expected array',
        },
        { name: `mcp.rogo_design_review.${SUBMIT}` },
      ]),
    ];
    expect(submitEvidenceOf(turns, SUBMIT)).toEqual({
      attempts: 2,
      rejected: 1,
      lastRejection: 'rows: expected array',
    });
  });

  it('counts the `mcp__<server>__<tool>` and bare forms alike', () => {
    const turns = [
      turn([{ name: SUBMIT, isError: true, resultSummary: 'refused by the host' }]),
      turn([{ name: `mcp__rogo_design_review__${SUBMIT}` }]),
    ];
    expect(submitEvidenceOf(turns, SUBMIT)).toEqual({
      attempts: 2,
      rejected: 1,
      lastRejection: 'refused by the host',
    });
  });

  it('does not count `resubmit_*` in any form', () => {
    const turns = [
      turn([
        { name: 'resubmit_design', isError: true },
        { name: 'mcp__rogo_solution_design__resubmit_design', isError: true },
        { name: 'mcp.rogo_solution_design.resubmit_design', isError: true },
      ]),
    ];
    expect(submitEvidenceOf(turns, 'submit_design')).toEqual(NO_SUBMITS);
  });

  it('is nothing without a submit tool', () => {
    expect(submitEvidenceOf([turn([{ name: SUBMIT }])], null)).toEqual(NO_SUBMITS);
    expect(submitEvidenceOf([turn([{ name: SUBMIT }])], '')).toEqual(NO_SUBMITS);
  });
});
