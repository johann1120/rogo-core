// developer-loop-speed-and-judge-convergence 2.6 — the repository checks' run per round, beside the
// judge's rounds: the developer's `RepoChecksPassCheck`, bound to a run, records each run's seconds,
// whether a kept run answered (skipped) and its outcome in the run's validation record; `cr_timing`
// prints them (`REPO CHECKS`). The contract's own instance records nothing.

import { describe, expect, it } from 'vitest';

import { RepoChecksPassCheck } from '../../../src/change-requests/core/activities/developer/completion-checks.js';
import type { VerificationResult } from '../../../src/change-requests/core/ports/VerificationRunner.port.js';
import {
  type CompletionContext,
  type CompletionWorkspace,
  createValidationRecordStore,
  parseValidationRecord,
} from '../../../src/change-requests/core/structured-contract/index.js';
import {
  repoCheckLines,
  stepRepoChecksOf,
} from '../../../src/change-requests/core/timing/repo-checks.js';

function ctx(): CompletionContext {
  return {
    trigger: 'end_turn',
    activityType: 'developer',
    submitTool: 'submit_file_changes',
    submitted: {},
    rejections: [],
    submits: { attempts: 1, rejected: 0 },
    finalText: '',
    gateContext: {},
    followUpsSent: [],
    run: { stepParameters: {}, priorOutputs: {} },
  };
}

const PASSED: VerificationResult = {
  packageManager: 'pnpm',
  checks: [{ name: 'lint', command: 'pnpm run lint', exitCode: 0, ok: true, outputTail: '' }],
};
const REUSED: VerificationResult = {
  ...PASSED,
  checks: PASSED.checks.map((c) => ({ ...c, reusedFrom: '2026-10-27T22:21:00.000Z' })),
  reused: { key: 'k', at: '2026-10-27T22:21:00.000Z' },
};
const FAILED: VerificationResult = {
  packageManager: 'pnpm',
  checks: [{ name: 'lint', command: 'pnpm run lint', exitCode: 1, ok: false, outputTail: 'no' }],
};

function workspaceOf(...results: (VerificationResult | Error)[]): CompletionWorkspace {
  const queue = [...results];
  return {
    verification: () => {
      const next = queue.shift();
      if (next === undefined) throw new Error('no more results');
      return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
    },
  };
}

describe('the developer’s repository checks, recorded per round (2.6)', () => {
  it('records each run beside the judge’s rounds: seconds, skipped, outcome', async () => {
    const validation = createValidationRecordStore({ activityRecordId: 'r1', state: {} });
    const check = new RepoChecksPassCheck().forRun({ validation });
    const workspace = workspaceOf(FAILED, PASSED, REUSED, new Error('too little time'));

    expect((await check.check(ctx(), workspace))?.checkId).toBe('developer.repo-checks-pass');
    expect(await check.check(ctx(), workspace)).toBeNull();
    expect(await check.check(ctx(), workspace)).toBeNull();
    await expect(check.check(ctx(), workspace)).rejects.toThrow('too little time');

    const record = validation.read();
    expect(
      record.repoChecks?.map((entry) => [entry.judgeRound, entry.skipped, entry.outcome]),
    ).toStrictEqual([
      [1, false, 'failed'],
      [1, false, 'passed'],
      [1, true, 'passed'],
      [1, false, 'unavailable'],
    ]);
    expect(record.repoChecks?.every((entry) => entry.seconds >= 0)).toBe(true);
    // The record still parses whole, as stored on the draft.
    expect(parseValidationRecord(structuredClone(record))?.repoChecks).toHaveLength(4);
  });

  it('the contract’s own instance records nothing', async () => {
    const check = new RepoChecksPassCheck();
    expect(await check.check(ctx(), workspaceOf(PASSED))).toBeNull();
  });
});

describe('cr_timing’s REPO CHECKS block', () => {
  const outputData = {
    validationRecord: {
      judge: {
        rounds: [
          { round: 1, calls: 2 },
          { round: 2, calls: 1 },
          { round: 3, calls: 0 },
        ],
      },
      repoChecks: [
        { judgeRound: 1, at: 'a', seconds: 281.4, skipped: false, outcome: 'passed' },
        { judgeRound: 2, at: 'b', seconds: 0.3, skipped: true, outcome: 'passed' },
      ],
    },
  };

  it('reads a run’s checks and its judge rounds; none for a record without them', () => {
    expect(stepRepoChecksOf(outputData)).toStrictEqual({
      runs: [
        { judgeRound: 1, seconds: 281.4, skipped: false, outcome: 'passed' },
        { judgeRound: 2, seconds: 0.3, skipped: true, outcome: 'passed' },
      ],
      judgeRounds: 2,
    });
    expect(stepRepoChecksOf({ validationRecord: { judge: { rounds: [] } } })).toBeNull();
    expect(stepRepoChecksOf(null)).toBeNull();
  });

  it('prints one line per run that checked, seeded rows left out', () => {
    const repoChecks = stepRepoChecksOf(outputData);
    const lines = repoCheckLines(
      [
        { label: 'developer c2', seeded: false, repoChecks },
        { label: 'developer c1', seeded: true, repoChecks },
        { label: 'code_review', seeded: false, repoChecks: null },
      ],
      (row) => row.label,
    );
    expect(lines).toStrictEqual([
      '',
      'REPO CHECKS (per round: before judge round · seconds · ran|skipped · outcome) — 2 runs, 1 skipped, 281.7s',
      `  ${'developer c2'.padEnd(30)}r1 281.4s ran passed · r2 0.3s skipped passed  (judge rounds 2)`,
    ]);
    expect(repoCheckLines([], () => '')).toStrictEqual([]);
  });
});
