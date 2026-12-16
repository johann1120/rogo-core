// What a base fact does to the change request, and what its park says
// (_plans/base-verification-runs-the-developer-gate-checks.md 2.2, 2.6, 3.2): red on the current
// base with today's checks → `base_red`, each failing command and the tests it names, then "fix the
// target, restart"; unavailable → `base_unavailable`, the reason, then Resume; anything else → none.
// A red check recorded before `failingTests` still reads: its output stands in.
import { type CrViewBaseVerification, crViewBaseVerificationSchema } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import {
  baseParkOf,
  unavailableBasePark,
} from '../../../src/change-requests/core/verification/base-park.js';
import {
  checkResultsOf,
  failingTestsOf,
} from '../../../src/change-requests/core/verification/check-failures.js';

const KEY = 'developer-checks@1:k';
const CR = { baseSha: 'a1b2c3d4e5f6a7b8', targetBranch: 'develop' };

const red: CrViewBaseVerification = {
  baseSha: CR.baseSha,
  outcome: 'red',
  red: [
    {
      name: 'test',
      command: 'npm run test',
      exitCode: 1,
      output: '…tail',
      failingTests: ['src/a.spec.ts > adds', 'src/b.spec.ts > subtracts'],
    },
    {
      name: 'lint',
      command: 'npm run lint',
      exitCode: 1,
      output: 'src/c.ts:1 no-unused-vars',
    },
  ],
  reason: null,
  ran: ['install', 'lint', 'typecheck', 'test'],
  durationMs: 10,
  at: new Date(0).toISOString(),
  checksKey: KEY,
  runId: 'record-9:1',
};

describe('baseParkOf', () => {
  it('red: each failing command with its tests (or its output), then fix the target and restart', () => {
    expect(baseParkOf(red, CR, KEY)).toEqual({
      reason: 'base_red',
      recordId: 'record-9',
      message: [
        'The base `a1b2c3d4e5f6` fails `npm run test`:\n- src/a.spec.ts > adds\n- src/b.spec.ts > subtracts',
        'The base `a1b2c3d4e5f6` fails `npm run lint`:\n```\nsrc/c.ts:1 no-unused-vars\n```',
        'Fix this on `develop`, then restart this change request.',
      ].join('\n\n'),
    });
  });

  it('red beside checks it could not judge says so too', () => {
    const message =
      baseParkOf({ ...red, reason: 'npm run typecheck reached its execution limit' }, CR, KEY)
        ?.message ?? '';
    expect(message).toContain(
      'Besides, it could not judge every check: npm run typecheck reached its execution limit',
    );
    expect(message.endsWith('then restart this change request.')).toBe(true);
  });

  it('unavailable: the recorded reason, then Resume', () => {
    const fact = { ...red, outcome: 'unavailable' as const, red: [], reason: 'install broke' };
    expect(baseParkOf(fact, CR, KEY)).toEqual({
      reason: 'base_unavailable',
      recordId: 'record-9',
      message: 'install broke\n\nResume to run the base checks again.',
    });
    expect(unavailableBasePark('the worker died')).toEqual({
      reason: 'base_unavailable',
      recordId: null,
      message: 'the worker died\n\nResume to run the base checks again.',
    });
  });

  it('none for a pass, a running run, another base, a red from other checks, or no fact', () => {
    expect(baseParkOf({ ...red, outcome: 'passed', red: [] }, CR, KEY)).toBeNull();
    expect(baseParkOf({ ...red, outcome: 'running', red: [] }, CR, KEY)).toBeNull();
    expect(baseParkOf(red, { ...CR, baseSha: 'other' }, KEY)).toBeNull();
    expect(baseParkOf(red, CR, 'developer-checks@1:other')).toBeNull();
    const legacy: CrViewBaseVerification = { ...red, checksKey: undefined };
    expect(baseParkOf(legacy, CR, KEY)).toBeNull();
    expect(baseParkOf(undefined, CR, KEY)).toBeNull();
  });

  it('a run outside a record names no source record', () => {
    expect(baseParkOf({ ...red, runId: 'b3b0c4f0' }, CR, KEY)?.recordId).toBeNull();
    const unnamed: CrViewBaseVerification = { ...red, runId: undefined };
    expect(baseParkOf(unnamed, CR, KEY)?.recordId).toBeNull();
  });
});

describe('a fact or check recorded before failingTests still reads', () => {
  it('the schema takes a red check without failingTests, and bounds the list', () => {
    expect(crViewBaseVerificationSchema.safeParse({ ...red, red: [red.red[1]] }).success).toBe(
      true,
    );
    const many = Array.from({ length: 51 }, (_, i) => `t${String(i)}`);
    expect(
      crViewBaseVerificationSchema.safeParse({
        ...red,
        red: [{ ...red.red[0], failingTests: many }],
      }).success,
    ).toBe(false);
  });

  it('checkResultsOf reads the runner’s failingTests, and falls back to the tail without them', () => {
    const failed = {
      name: 'test',
      command: 'pnpm run test',
      exitCode: 1,
      ok: false,
      outputTail: ' FAIL  src/tail.spec.ts > in the tail\n',
    };
    expect(
      checkResultsOf({
        packageManager: 'pnpm',
        checks: [{ ...failed, failingTests: ['src/early.spec.ts > early'] }],
      }).commands[0]?.failingTests,
    ).toEqual(['src/early.spec.ts > early']);
    expect(
      checkResultsOf({ packageManager: 'pnpm', checks: [failed] }).commands[0]?.failingTests,
    ).toEqual(['src/tail.spec.ts > in the tail']);
  });
});

describe('failingTestsOf — a test vitest names twice is listed once (CR-3 on local)', () => {
  it('drops the duration and keeps the full name over the short one', () => {
    const output = [
      "   × the exit stamp is the only caller of the port's collect 65ms",
      '   × uses noChartNarrationPrompt when visualization is null 9ms',
      ' FAIL  testing/unit/display/twopass-ragllm.test.ts > RAGLLMStage — two-pass mode (SQL approach) > uses noChartNarrationPrompt when visualization is null',
      " FAIL  testing/unit/response-commands/contract.test.ts > collection has one seat > the exit stamp is the only caller of the port's collect",
      '   × only named while running 1.5s',
    ].join('\n');
    expect(failingTestsOf(output)).toEqual([
      'testing/unit/display/twopass-ragllm.test.ts > RAGLLMStage — two-pass mode (SQL approach) > uses noChartNarrationPrompt when visualization is null',
      "testing/unit/response-commands/contract.test.ts > collection has one seat > the exit stamp is the only caller of the port's collect",
      'only named while running',
    ]);
  });
});
