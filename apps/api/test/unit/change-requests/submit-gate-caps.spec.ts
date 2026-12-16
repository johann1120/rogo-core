// The submit-gate caps sit at the stored ceilings (operator, 2026-09-25): a
// tighter gate cost a rejected-submit round trip per overrun — prod-size
// findings of 441 and 465 characters against a 400 cap — and bought nothing the
// card's fold does not already do. Pinned: the gate still names an over-cap
// field, and never refuses what the stored shape accepts.
//
// Since the fields became lists (lists-not-paragraphs-remaining-agents), each
// ENTRY is capped at the ceiling and so is the field's TOTAL: a list never buys
// more room than the string it replaced had.

import {
  SUBMIT_CODE_REVIEW_GATE_CAPS,
  SUBMIT_FILE_CHANGES_GATE_CAPS,
  SUBMIT_REFUTATION_GATE_CAPS,
  SUBMIT_REVIEW_GATE_CAPS,
  submitRefutationGateSchema,
} from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import {
  submitCodeReviewGateSchema,
  submitCodeReviewSchema,
} from '../../../src/change-requests/core/activities/code-review/schema.js';
import {
  submitReviewGateSchema,
  submitReviewSchema,
} from '../../../src/change-requests/core/activities/cr-reviewer/schema.js';
import {
  submitFileChangesGateSchema,
  submitFileChangesSchema,
} from '../../../src/change-requests/core/activities/developer/schema.js';

const over = (n: number): string => 'x'.repeat(n + 1);
// Two entries, each within the cap, whose total is past it.
const split = (n: number): string[] => ['x'.repeat(n / 2), 'x'.repeat(n / 2 + 1)];

describe('cr_review submit gate caps', () => {
  it('accepts a note that fits and rejects one over the cap, naming the field', () => {
    const fits = { decision: 'approved', comments: ['Approved for merge.'], issues: [] };
    expect(submitReviewGateSchema.safeParse(fits).success).toBe(true);

    const long = { ...fits, comments: [over(SUBMIT_REVIEW_GATE_CAPS.comments)] };
    const result = submitReviewGateSchema.safeParse(long);
    expect(result.success).toBe(false);
    expect(result.error?.issues.map((i) => i.path.join('.'))).toContain('comments');
  });

  it('caps an issue description at the stored ceiling, naming the field', () => {
    const payload = {
      decision: 'rejected',
      comments: ['Merge blocked.'],
      issues: [{ severity: 'blocker', description: [over(SUBMIT_REVIEW_GATE_CAPS.description)] }],
    };
    const gate = submitReviewGateSchema.safeParse(payload);
    expect(gate.success).toBe(false);
    expect(gate.error?.issues.map((i) => i.path.join('.'))).toContain('issues.0.description');
    expect(submitReviewSchema.safeParse(payload).success).toBe(false);
  });

  it('caps the total across entries, naming the field', () => {
    const payload = {
      decision: 'rejected',
      comments: split(SUBMIT_REVIEW_GATE_CAPS.comments),
      issues: [{ severity: 'blocker', description: split(SUBMIT_REVIEW_GATE_CAPS.description) }],
    };
    // Every entry fits the per-entry cap…
    expect(submitReviewSchema.safeParse(payload).success).toBe(true);
    // …but the field's total does not.
    const paths = submitReviewGateSchema
      .safeParse(payload)
      .error?.issues.map((i) => i.path.join('.'));
    expect(paths).toEqual(['comments', 'issues.0.description']);
  });
});

describe('code_review submit gate caps', () => {
  const finding = {
    id: 'f1',
    file: 'src/a.ts',
    line: 3,
    quote: 'const x = 1;',
    finding: ['Unused binding.'],
    category: 'correctness',
    severity: 'minor',
  };
  const base = { verdict: 'approve', findings: [finding], summary: ['Approved.'] };

  it('keeps the coherence refinements while adding the caps', () => {
    expect(submitCodeReviewGateSchema.safeParse(base).success).toBe(true);
    // Payload-only coherence stays in the schema; contextual send-back reasons belong to the gate.
    const contradictory = {
      ...base,
      findings: [{ ...finding, severity: 'blocker' }],
    };
    expect(submitCodeReviewGateSchema.safeParse(contradictory).success).toBe(false);
  });

  it('rejects an over-cap summary and finding by path', () => {
    const long = {
      ...base,
      summary: [over(SUBMIT_CODE_REVIEW_GATE_CAPS.summary)],
      findings: [{ ...finding, finding: [over(SUBMIT_CODE_REVIEW_GATE_CAPS.finding)] }],
    };
    const gate = submitCodeReviewGateSchema.safeParse(long);
    expect(gate.success).toBe(false);
    const paths = gate.error?.issues.map((i) => i.path.join('.')) ?? [];
    expect(paths).toContain('summary');
    expect(paths).toContain('findings.0.finding');
  });

  it('accepts a finding the old 400-character gate refused', () => {
    const wordy = { ...base, findings: [{ ...finding, finding: ['x'.repeat(465)] }] };
    expect(submitCodeReviewGateSchema.safeParse(wordy).success).toBe(true);
    expect(submitCodeReviewSchema.safeParse(wordy).success).toBe(true);
  });

  it('caps summary, finding and evidence totals across entries', () => {
    const payload = {
      ...base,
      summary: split(SUBMIT_CODE_REVIEW_GATE_CAPS.summary),
      findings: [
        {
          ...finding,
          finding: split(SUBMIT_CODE_REVIEW_GATE_CAPS.finding),
          evidence: split(SUBMIT_CODE_REVIEW_GATE_CAPS.evidence),
        },
      ],
    };
    expect(submitCodeReviewSchema.safeParse(payload).success).toBe(true);
    const paths = submitCodeReviewGateSchema
      .safeParse(payload)
      .error?.issues.map((i) => i.path.join('.'));
    expect(paths).toEqual(['summary', 'findings.0.finding', 'findings.0.evidence']);
  });
});

describe('developer submit gate caps', () => {
  const change = { filePath: 'src/a.ts', operation: 'modify', isTest: false, summary: ['Adds x.'] };

  it('rejects an over-cap phase summary and per-file summary by path', () => {
    const long = {
      summary: [over(SUBMIT_FILE_CHANGES_GATE_CAPS.summary)],
      fileChanges: [{ ...change, summary: [over(SUBMIT_FILE_CHANGES_GATE_CAPS.fileSummary)] }],
    };
    const gate = submitFileChangesGateSchema.safeParse(long);
    expect(gate.success).toBe(false);
    const paths = gate.error?.issues.map((i) => i.path.join('.')) ?? [];
    expect(paths).toContain('summary');
    expect(paths).toContain('fileChanges.0.summary');
    expect(submitFileChangesSchema.safeParse(long).success).toBe(false);
  });

  it('accepts a submission that fits', () => {
    expect(
      submitFileChangesGateSchema.safeParse({
        summary: ['Wires the endpoint.'],
        fileChanges: [change],
      }).success,
    ).toBe(true);
  });

  it('caps the phase and per-file summary totals across entries', () => {
    const payload = {
      summary: split(SUBMIT_FILE_CHANGES_GATE_CAPS.summary),
      fileChanges: [{ ...change, summary: split(SUBMIT_FILE_CHANGES_GATE_CAPS.fileSummary) }],
    };
    expect(submitFileChangesSchema.safeParse(payload).success).toBe(true);
    const paths = submitFileChangesGateSchema
      .safeParse(payload)
      .error?.issues.map((i) => i.path.join('.'));
    expect(paths).toEqual(['summary', 'fileChanges.0.summary']);
  });
});

describe('refutation submit gate caps', () => {
  it('caps each reason at the old string ceiling, per entry and in total', () => {
    const verdict = { findingId: 'f1', outcome: 'survives' };
    const fits = { verdicts: [{ ...verdict, reason: ['Could not kill it.'] }] };
    expect(submitRefutationGateSchema.safeParse(fits).success).toBe(true);
    const long = { verdicts: [{ ...verdict, reason: split(SUBMIT_REFUTATION_GATE_CAPS.reason) }] };
    const paths = submitRefutationGateSchema
      .safeParse(long)
      .error?.issues.map((i) => i.path.join('.'));
    expect(paths).toEqual(['verdicts.0.reason']);
  });
});
