// The `code_review@1` gate rules (review-levels Phase 1).
//
// One test per rule, because each rule is a promise a LEVEL later rests on:
// the nit cap and its suppression are what keep cycle 2 about must-fixes, and
// the two evidence rules are the admissible-evidence axis the L2/L3 tiers
// escalate along. There is no size rule: the review window, its two batch
// rules (C4, C5) and the `split_required` verdict went in
// cr-throughput-review-and-verification Phase 1 — a reviewer reviews what it
// is given, however large.

import type { CodeReviewFinding, SubmitCodeReviewInput } from '@rogo/api-schemas';
import {
  admissibleFindings,
  storedCodeReviewSchema,
  submitCodeReviewSchema,
} from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { CodeReviewGateContext } from '../../../src/change-requests/core/activities/code-review/gate.js';
import { codeReviewGateReason } from '../../../src/change-requests/core/activities/code-review/gate.js';
import { blockedReviewCompletionReasons } from '../../_helpers/completion-handoff.js';

const KNOWN = new Set(['src/a.ts', 'src/b.ts']);

function ctx(overrides: Partial<CodeReviewGateContext> = {}): CodeReviewGateContext {
  return {
    cycle: 1,
    // L1 unless a test says otherwise — the level the gate would tell a review
    // running outside a level-selecting gate.
    assuranceLevel: 1,
    pathExists: (rel) => KNOWN.has(rel),
    documents: { profile: null, pathExists: null, acceptedDecisionIds: [] },
    attestation: { producers: [], pathExists: null },
    ...overrides,
  };
}

function finding(overrides: Partial<CodeReviewFinding> = {}): CodeReviewFinding {
  return {
    id: 'f1',
    file: 'src/a.ts',
    line: 12,
    quote: 'const x = maybeNull.value;',
    finding: ['maybeNull can be null here.'],
    category: 'correctness',
    severity: 'major',
    verification: 'static_confirmed',
    ...overrides,
  };
}

function payload(overrides: Partial<SubmitCodeReviewInput> = {}): SubmitCodeReviewInput {
  return submitCodeReviewSchema.parse({
    verdict: 'approve',
    findings: [],
    suppressedNitCount: 0,
    summary: ['Looks right.'],
    documentConformance: [],
    ...overrides,
  });
}

describe('codeReviewGateReason', () => {
  it('allows a clean approval', () => {
    expect(codeReviewGateReason(payload(), ctx())).toBeNull();
  });

  it('rejects duplicate finding ids', () => {
    const reason = codeReviewGateReason(
      payload({ verdict: 'revise', findings: [finding(), finding()] }),
      ctx(),
    );
    expect(reason).toMatch(/Duplicate finding id/);
  });

  it('caps nits at five and asks for the remainder as a count', () => {
    const nits = Array.from({ length: 6 }, (_, i) =>
      finding({ id: `n${String(i)}`, severity: 'nit' }),
    );
    expect(codeReviewGateReason(payload({ verdict: 'revise', findings: nits }), ctx())).toMatch(
      /cap is 5/,
    );
  });

  it('allows exactly five nits', () => {
    const nits = Array.from({ length: 5 }, (_, i) =>
      finding({ id: `n${String(i)}`, severity: 'nit' }),
    );
    expect(codeReviewGateReason(payload({ verdict: 'revise', findings: nits }), ctx())).toBeNull();
  });

  it('suppresses nits entirely from cycle 2', () => {
    const one = [finding({ severity: 'nit' })];
    expect(
      codeReviewGateReason(payload({ verdict: 'revise', findings: one }), ctx({ cycle: 2 })),
    ).toMatch(/suppressed/);
  });

  // There is no review window (cr-throughput-review-and-verification Phase 1): the gate reads
  // nothing about the batch's size, so an approval of a 10,000-line diff stands — as submitted,
  // and as a record that still carries the reviewer's own count.
  it('allows an approve on a 10,000-line diff', () => {
    const submitted = payload({
      summary: ['Reviewed all 10,000 changed lines; nothing blocks.'],
      findings: [finding({ severity: 'minor' })],
    });
    expect(codeReviewGateReason(submitted, ctx())).toBeNull();
    expect(codeReviewGateReason(submitted, ctx({ assuranceLevel: 3 }))).toBeNull();
    const stored = storedCodeReviewSchema.parse({
      verdict: 'approve',
      changedLoc: 10_000,
      findings: [finding({ severity: 'minor' })],
      summary: ['Reviewed all 10,000 changed lines; nothing blocks.'],
    });
    expect(codeReviewGateReason(stored, ctx())).toBeNull();
  });

  // A review stored before Phase 1 and finalized after it is judged by the same gate: its
  // `split_required` is not refused, whatever its count.
  it('does not refuse a stored split_required, whatever its line count', () => {
    for (const changedLoc of [40, 6100]) {
      const stored = storedCodeReviewSchema.parse({
        verdict: 'split_required',
        changedLoc,
        findings: [],
        summary: ['Past the review window.'],
      });
      expect(codeReviewGateReason(stored, ctx())).toBeNull();
    }
  });

  it('refuses an unverified blocking finding', () => {
    const blocking = [finding({ severity: 'blocking', verification: 'unverified' })];
    expect(codeReviewGateReason(payload({ verdict: 'revise', findings: blocking }), ctx())).toMatch(
      /needs proof/,
    );
  });

  it('demands evidence when the reviewer claims it ran something', () => {
    const ran = [finding({ verification: 'test_fails' })];
    expect(codeReviewGateReason(payload({ verdict: 'revise', findings: ran }), ctx())).toMatch(
      /name no evidence/,
    );
  });

  it('accepts a run claim that names its evidence', () => {
    const ran = [finding({ verification: 'test_fails', evidence: ['a.spec.ts > null case'] })];
    expect(codeReviewGateReason(payload({ verdict: 'revise', findings: ran }), ctx())).toBeNull();
  });

  it('refuses a revise whose every finding cites a file that is not there', () => {
    const ghosts = [finding({ file: 'src/ghost.ts' })];
    expect(codeReviewGateReason(payload({ verdict: 'revise', findings: ghosts }), ctx())).toMatch(
      /not in the worktree/,
    );
  });

  it('allows a revise where at least one finding survives the drop', () => {
    const mixed = [finding(), finding({ id: 'f2', file: 'src/ghost.ts' })];
    expect(codeReviewGateReason(payload({ verdict: 'revise', findings: mixed }), ctx())).toBeNull();
  });
});

describe('the schema itself', () => {
  it('requires a domain finding or prepared completion reason for revise at the gate', () => {
    const empty = submitCodeReviewSchema.parse({
      verdict: 'revise',
      summary: ['The prepared completion condition remains unresolved.'],
    });
    expect(codeReviewGateReason(empty, ctx())).toContain('at least one cited finding');
    expect(
      codeReviewGateReason(empty, ctx({ completionReasons: blockedReviewCompletionReasons() })),
    ).toBeNull();
    expect(storedCodeReviewSchema.parse(empty)).toEqual(empty);
  });

  // Phase 1: the review window's verdict and the reviewer's line count are gone from the submit.
  it('will not take split_required', () => {
    expect(
      submitCodeReviewSchema.safeParse({ verdict: 'split_required', summary: ['too big'] }).success,
    ).toBe(false);
  });

  it('keeps no changedLoc', () => {
    const parsed = submitCodeReviewSchema.parse({
      verdict: 'approve',
      changedLoc: 10_000,
      summary: ['ok'],
    });
    expect(parsed).not.toHaveProperty('changedLoc');
  });

  it('does not advertise split_required or changedLoc', () => {
    const shape = JSON.stringify(z.toJSONSchema(submitCodeReviewSchema, { io: 'input' }));
    expect(shape).not.toContain('split_required');
    expect(shape).not.toContain('changedLoc');
  });

  it('will not take an approve carrying a blocking finding', () => {
    const parsed = submitCodeReviewSchema.safeParse({
      verdict: 'approve',
      summary: ['ok'],
      findings: [finding({ severity: 'blocking', verification: 'static_confirmed' })],
    });
    expect(parsed.success).toBe(false);
  });

  it('will not take a finding without a citation', () => {
    const uncited: Record<string, unknown> = { ...finding() };
    delete uncited['quote'];
    const parsed = submitCodeReviewSchema.safeParse({
      verdict: 'revise',
      summary: ['no'],
      findings: [uncited],
    });
    expect(parsed.success).toBe(false);
  });
});

describe('admissibleFindings', () => {
  it('drops findings whose file the worktree does not have', () => {
    const { kept, dropped } = admissibleFindings(
      [finding(), finding({ id: 'f2', file: 'src/ghost.ts' })],
      (rel) => KNOWN.has(rel),
    );
    expect(kept.map((f) => f.id)).toEqual(['f1']);
    expect(dropped.map((f) => f.id)).toEqual(['f2']);
  });

  it('drops nothing when the snapshot could not be taken', () => {
    const { kept, dropped } = admissibleFindings([finding({ file: 'src/ghost.ts' })], null);
    expect(kept).toHaveLength(1);
    expect(dropped).toHaveLength(0);
  });

  // _plans/one-citation-reader-and-shared-helpers.md, 4.7: the file is asked about as a repo
  // path; the finding is kept as written.
  it('asks about the file as a repo path, and drops one outside the repository', () => {
    const asked: string[] = [];
    const { kept, dropped } = admissibleFindings(
      [
        finding({ id: 'f1', file: './src/a.ts' }),
        finding({ id: 'f2', file: String.raw`src\a.ts` }),
        finding({ id: 'f3', file: 'src//a.ts/' }),
        finding({ id: 'f4', file: '/src/a.ts' }),
        finding({ id: 'f5', file: '../src/a.ts' }),
      ],
      (rel) => {
        asked.push(rel);
        return KNOWN.has(rel);
      },
    );
    expect(kept.map((f) => [f.id, f.file])).toEqual([
      ['f1', './src/a.ts'],
      ['f2', String.raw`src\a.ts`],
      ['f3', 'src//a.ts/'],
    ]);
    expect(dropped.map((f) => f.id)).toEqual(['f4', 'f5']);
    expect(asked).toEqual(['src/a.ts', 'src/a.ts', 'src/a.ts']);
  });
});
